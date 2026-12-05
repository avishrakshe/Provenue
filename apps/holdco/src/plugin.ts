/**
 * Hedera Agent Kit plugin "provenue": the tools holdco.provenue.eth uses to buy agent businesses.
 * Every spend goes through @provenue/policy before anything is signed.
 */
import type { Client as HieroClient } from '@hiero-ledger/sdk'
import { EnsReader, resolveAgent, sepoliaClient } from '@provenue/ens'
import { MirrorClient, publish } from '@provenue/hedera'
import { canonical } from '@provenue/ledger'
import { type Action, compilePolicy, evaluate, type PolicyState, usdToMicros } from '@provenue/policy'
import { payingFetch } from '@provenue/x402'
import { parseAbi } from 'viem'
import { z } from 'zod'
import { scheduleTreasuryFunding, hederaEvm } from './chain'
import type { HoldcoConfig } from './config'
import type { X402Llm } from './llm'
import { readListings, type Listing } from './market'

const REGISTRY_ABI = parseAbi(['function getTokenId(uint256 anyId) view returns (uint256)'])

export interface AuditSummary {
  readonly verdict: string
  readonly score: number
  readonly totalUsd: number
  readonly verifiedUsd: number
  readonly verifiedSharePct: number
  readonly payers: number
  readonly topPayerSharePct: number
  readonly flagged: { payer: string; flags: string[] }[]
  readonly hcs: string
  readonly reportHash: string
  /** Audit method version the verdict came from (report configVersion). */
  readonly methodology: string | null
}

/** Shared state + capabilities behind the plugin tools (also used directly by the loop). */
export function makeCapabilities(cfg: HoldcoConfig, hiero: HieroClient) {
  const mirror = new MirrorClient(cfg.network)
  const ens = new EnsReader(sepoliaClient(cfg.sepoliaRpc))
  const evm = hederaEvm(cfg)
  const spent: Action[] = []
  const policy = compilePolicy({
    perActionCapUsd: cfg.policy.perDealCapUsd,
    dailyCapUsd: cfg.policy.dailyCapUsd,
    approvalThresholdUsd: cfg.policy.approvalThresholdUsd,
    kinds: ['buy_audit', 'payment', 'bid', 'escrow_deposit', 'accept'],
  })
  const state = (): PolicyState => ({ paused: process.env.HOLDCO_PAUSED === '1', history: spent })
  const usdc6 = (units: bigint) => Number(units) / 1e6

  const pay = payingFetch({
    agent: cfg.name,
    network: cfg.network,
    accountId: cfg.accountId,
    privateKey: cfg.privateKey,
    policy: compilePolicy({ perActionCapUsd: 1, dailyCapUsd: cfg.policy.auditBudgetUsd }),
    valueUsdMicros: async (asset, amount) => {
      if (asset === cfg.usdc) return BigInt(amount)
      const r = await mirror.exchangeRate()
      return (BigInt(amount) * BigInt(r.cent_equivalent) * 10_000n) / (BigInt(r.hbar_equivalent) * 100_000_000n)
    },
    history: state,
    // pay audits in USDC when holdco holds it, otherwise HBAR
    assetPreference: (process.env.HOLDCO_PAY_ASSET ?? 'USDC') === 'HBAR' ? ['0.0.0', cfg.usdc] : [cfg.usdc, '0.0.0'],
    onDecision: (a, d) => {
      if (d.verdict === 'allow') spent.push({ ...a, kind: 'buy_audit' })
    },
  })

  async function announceBuyer(listingId: string) {
    if (!cfg.nameHolder || !cfg.resolverAdmin) throw new Error('HOLDCO_NAME_HOLDER / HOLDCO_RESOLVER_ADMIN not set: the relayer cannot hand over the name')
    const p = await publish(
      hiero,
      cfg.marketTopic,
      canonical({ type: 'provenue.market.buyer', v: 1, listingId, buyerNameHolder: cfg.nameHolder, buyerResolverAdmin: cfg.resolverAdmin }),
    )
    return { sequence: p.sequence }
  }

  async function liveTokenId(l: Listing & { registry?: `0x${string}` }): Promise<bigint | null> {
    if (!l.registry) return null
    const label = l.ensName.split('.')[0]!
    const { keccak256, toHex } = await import('viem')
    return (await ens.client.readContract({
      address: l.registry,
      abi: REGISTRY_ABI,
      functionName: 'getTokenId',
      args: [BigInt(keccak256(toHex(label)))],
    })) as bigint
  }

  return {
    cfg,
    mirror,
    ens,
    evm,
    /** holdco's paid inference over x402 (set by run.ts); null = AI Gateway or rules only. */
    x402Llm: null as X402Llm | null,
    policy,
    state,
    spent,

    async listListings() {
      const listings = await readListings(mirror, cfg.marketTopic)
      return Promise.all(
        listings.map(async (l) => {
          const [esc, tid] = await Promise.all([
            evm.escrowState(l.escrowEvm).catch(() => null),
            liveTokenId(l as Listing & { registry?: `0x${string}` }).catch(() => null),
          ])
          const stale = tid !== null && tid.toString() !== l.ensTokenIdAtListing
          return { ...l, escrowStatus: stale ? 'STALE' : (esc?.status ?? 'UNKNOWN'), stale, liveTokenId: tid?.toString() ?? null, escrowState: esc }
        }),
      )
    },

    /** The Auditor's current audit-method version, from its free agent card (resolved live from ENS). */
    async auditorMethodology(): Promise<string | null> {
      const auditor = await resolveAgent(ens, cfg.auditorEnsName, cfg.network === 'hedera:mainnet' ? 295 : 296, ['x402'])
      const base = auditor.endpoints.x402
      if (!base) return null
      const card = (await (await fetch(`${base.replace(/\/$/, '')}/.well-known/agent.json`)).json()) as { methodology?: string }
      return card.methodology ?? null
    },

    /** Buys a Proof-of-Real-Revenue audit. The Auditor's endpoint is resolved live from ENS. */
    async buyAudit(subject: { account?: string; name?: string }): Promise<AuditSummary> {
      const auditor = await resolveAgent(ens, cfg.auditorEnsName, cfg.network === 'hedera:mainnet' ? 295 : 296, ['x402'])
      const base = auditor.endpoints.x402
      if (!base) throw new Error(`${cfg.auditorEnsName} has no agent-endpoint[x402] record`)
      const q = new URLSearchParams(subject.name ? { name: subject.name } : { account: subject.account! })
      const res = await pay(`${base.replace(/\/$/, '')}/v1/audit/quick?${q}`)
      if (!res.ok) throw new Error(`audit failed: ${res.status} ${await res.text()}`)
      const j = (await res.json()) as {
        report: { result: Record<string, unknown> & { payers: { payer: string; verified: boolean; flags: { code: string }[] }[] } }
        reportHash: string
        hcs: { hashscan: string }
      }
      const r = j.report.result as unknown as {
        verdict: string
        authenticityScore: number
        totalRevenueUsdMicros: string
        verifiedExternalRevenueUsdMicros: string
        verifiedShareBps: number
        payerCount: number
        concentration: { topPayerShareBps: number }
        payers: { payer: string; verified: boolean; flags: { code: string }[] }[]
        configVersion?: string
      }
      return {
        methodology: r.configVersion ?? null,
        verdict: r.verdict,
        score: r.authenticityScore,
        totalUsd: usdc6(BigInt(r.totalRevenueUsdMicros)),
        verifiedUsd: usdc6(BigInt(r.verifiedExternalRevenueUsdMicros)),
        verifiedSharePct: r.verifiedShareBps / 100,
        payers: r.payerCount,
        topPayerSharePct: r.concentration.topPayerShareBps / 100,
        flagged: r.payers.filter((p) => !p.verified).slice(0, 10).map((p) => ({ payer: p.payer, flags: p.flags.map((f) => f.code) })),
        hcs: j.hcs.hashscan,
        reportHash: j.reportHash,
      }
    },

    /** Policy gate + deposit, or a scheduled human approval when above the threshold. */
    async depositEscrow(l: Listing, amountUsd: number, observedTokenId: bigint) {
      const action: Action = {
        agent: cfg.name,
        kind: 'escrow_deposit',
        counterparty: l.escrow,
        amountUsdMicros: usdToMicros(amountUsd),
        ts: Math.floor(Date.now() / 1000),
      }
      const decision = evaluate(action, policy, state())
      if (decision.verdict === 'deny') return { status: 'denied' as const, decision, txIds: [] as string[] }
      // the escrow pulls exactly its ask, in its own unit (tinybars for native HBAR, token units for USDC)
      const native = l.asset === 'HBAR'
      const units = l.askUnits ? BigInt(l.askUnits) : BigInt(Math.round(amountUsd * 1e6))
      if (decision.verdict === 'needs_approval') {
        const balance = native ? await evm.hbarBalanceTinybars() : await evm.usdcBalance()
        const s = await scheduleTreasuryFunding(
          hiero,
          cfg,
          units > balance ? units - balance + (native ? 200_000_000n : 0n) : units,
          `holdco deposit ${l.listingId} ${amountUsd} USD`,
          native,
        )
        return { status: 'pending_approval' as const, decision, schedule: s, txIds: [s.createTxId] }
      }
      const tx = await evm.deposit(l.escrowEvm, units, observedTokenId, native)
      spent.push(action)
      // Tell the relayer where the name goes if the deal settles. Posted from holdco's own account: the
      // relayer only trusts a buyer message whose payer is the escrow's buyer().
      const buyerMsg = await announceBuyer(l.listingId).catch((e) => ({ error: (e as Error).message }))
      return { status: 'deposited' as const, decision, buyerMsg, txIds: [tx.approveTx, tx.depositTx].filter((x): x is `0x${string}` => !!x) }
    },

    async acceptOrReject(l: Listing) {
      const s = await evm.escrowState(l.escrowEvm)
      if (s.status !== 'ACTIVE') return { done: false, reason: `escrow is ${s.status}`, state: s }
      if (Date.now() / 1000 < s.windowEnd) return { done: false, reason: 'earn-out window still open', state: s }
      if (!s.attested) return { done: false, reason: 'waiting for the auditor attestation (or the scheduled refund)', state: s }
      const tx = await evm.finalize(l.escrowEvm)
      return { done: true, tx, state: await evm.escrowState(l.escrowEvm) }
    },
  }
}
export type Capabilities = ReturnType<typeof makeCapabilities>

/** Agent Kit plugin wrapping the capabilities. Tool shape: hedera-agent-kit 3.8 `Tool`. */
export function provenuePlugin(caps: Capabilities) {
  const tool = <T extends z.ZodRawShape>(
    method: string,
    description: string,
    shape: T,
    run: (p: z.infer<z.ZodObject<T>>) => Promise<unknown>,
  ) => ({
    method,
    name: method,
    description,
    parameters: z.object(shape),
    execute: async (_client: unknown, _ctx: unknown, params: z.infer<z.ZodObject<T>>) => {
      try {
        return { raw: await run(params), humanMessage: `${method} ok` }
      } catch (e) {
        return { raw: { error: (e as Error).message }, humanMessage: `${method} failed: ${(e as Error).message}` }
      }
    },
  })
  return {
    name: 'provenue',
    version: '0.1.0',
    description: 'Buy, value and settle AI-agent businesses: x402 audits, ENS-routed earn-out escrows, governed deeds.',
    tools: () => [
      tool('list_listings', 'List agent businesses for sale with live escrow status and STALE detection', {}, () => caps.listListings()),
      tool('buy_audit', 'Pay the Provenue Auditor (resolved from ENS) via x402 for a Proof-of-Real-Revenue audit', { account: z.string().optional(), name: z.string().optional() }, (p) => caps.buyAudit(p)),
      tool('value_business', 'Value a business from its verified revenue', { verifiedUsd: z.number(), windowDays: z.number(), multiple: z.number() }, async (p) => {
        const { valuation } = await import('./decide')
        return valuation(p.verifiedUsd, p.windowDays, p.multiple)
      }),
      tool('deposit_escrow', 'Deposit into a listing escrow (policy-gated; above threshold waits for human approval)', { listingId: z.string(), amountUsd: z.number(), observedTokenId: z.string() }, async (p) => {
        const l = (await caps.listListings()).find((x) => x.listingId === p.listingId)
        if (!l) throw new Error('unknown listing')
        return caps.depositEscrow(l, p.amountUsd, BigInt(p.observedTokenId))
      }),
      tool('accept_or_reject', 'At window end, finalize an attested escrow (price settles against verified revenue)', { listingId: z.string() }, async (p) => {
        const l = (await caps.listListings()).find((x) => x.listingId === p.listingId)
        if (!l) throw new Error('unknown listing')
        return caps.acceptOrReject(l)
      }),
    ],
  }
}
