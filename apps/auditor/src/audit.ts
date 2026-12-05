import type { Client } from '@hiero-ledger/sdk'
import {
  analyze,
  type AuditResult,
  collectSnapshot,
  DEFAULT_CONFIG,
  toJson,
} from '@provenue/analysis'
import { type EnsReader, resolveAgent } from '@provenue/ens'
import { hashscanTopic, type MirrorClient, publish } from '@provenue/hedera'
import { canonical, sha256Hex } from '@provenue/ledger'
import { microsToUsd } from '@provenue/policy'
import { privateKeyToAccount } from 'viem/accounts'
import type { Buyer } from './costs'
import type { AuditorConfig } from './config'

export interface AuditRequest {
  readonly account?: string
  readonly name?: string
  /** Window in days, ending now (quick: 30, deep: up to 90). */
  readonly days: number
  readonly tier: 'quick' | 'deep'
  /** Explicit window (earn-out audits); overrides `days`. */
  readonly window?: { readonly from: number; readonly to: number }
  /** Extra accounts known to be related (e.g. the seller of an earn-out), on top of ENSIP-28. */
  readonly extraRelated?: readonly string[]
}

export interface Report {
  readonly type: 'provenue.audit.report'
  readonly v: 1
  readonly auditor: { readonly name: string; readonly account: string; readonly signer: string }
  readonly subject: { readonly account: string; readonly name: string | null; readonly declaredOwned: readonly string[] }
  readonly network: string
  readonly window: { readonly from: number; readonly to: number }
  readonly tier: 'quick' | 'deep'
  readonly result: AuditResult
  readonly snapshotHash: string
  readonly hbarPrice: { readonly usdMicrosPerHbar: string; readonly source: string }
  readonly narrative: { readonly text: string; readonly model: string; readonly paidVia: string } | null
  readonly configVersion: string
  readonly createdAt: number
}

export interface AttestedReport {
  readonly report: Report
  readonly reportHash: string
  readonly signature: string
  readonly hcs: { readonly topic: string; readonly sequence: number; readonly txId: string; readonly hashscan: string }
}

export class AuditError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 502 = 400,
  ) {
    super(message)
  }
}

export function makeAuditor(deps: {
  cfg: AuditorConfig
  client: Client
  mirror: MirrorClient
  ens: EnsReader
  buyer: Buyer
}) {
  const { cfg, client, mirror, ens, buyer } = deps
  const signer = privateKeyToAccount(
    (cfg.privateKey.startsWith('0x') ? cfg.privateKey : `0x${cfg.privateKey}`) as `0x${string}`,
  )

  async function subjectFor(r: AuditRequest): Promise<{ account: string; name: string | null; declared: string[] }> {
    if (r.name) {
      const p = await resolveAgent(ens, r.name, cfg.ensHederaChainId, [])
      const evm = p.hederaEvmAddress
      if (!evm) throw new AuditError(`${r.name} has no Hedera address record (coin type ${0x80000000 + cfg.ensHederaChainId})`, 404)
      const account = p.hederaAccountHint ?? (await mirror.accountIdFor(evm))
      if (!account) throw new AuditError(`no Hedera account for ${evm}`, 404)
      const declared = (await Promise.all(p.ownedAccounts.map((a) => mirror.accountIdFor(a)))).filter(
        (x): x is string => !!x,
      )
      return { account, name: r.name, declared }
    }
    if (r.account && /^0\.0\.\d+$/.test(r.account)) return { account: r.account, name: null, declared: [] }
    if (r.account && /^0x[0-9a-fA-F]{40}$/.test(r.account)) {
      const id = await mirror.accountIdFor(r.account)
      if (!id) throw new AuditError(`no Hedera account for ${r.account}`, 404)
      return { account: id, name: null, declared: [] }
    }
    throw new AuditError('pass ?account=0.0.x (or an EVM address) or ?name=<ens name>')
  }

  async function run(r: AuditRequest): Promise<AttestedReport> {
    const subject = await subjectFor(r)
    const now = Math.floor(Date.now() / 1000)
    const window = r.window ?? { from: now - r.days * 86_400, to: now }
    if (r.extraRelated?.length) subject.declared.push(...r.extraRelated.filter((a) => !subject.declared.includes(a)))

    const price = await buyer.hbarPrice()
    const snapshot = await collectSnapshot(
      {
        ...mirror,
        transactions: mirror.transactions.bind(mirror),
        account: mirror.account.bind(mirror),
        // value HBAR with the purchased price: an integer ratio (USD micros per HBAR = cents per 10_000 HBAR)
        exchangeRate: async () => ({ cent_equivalent: Number(price.usdMicrosPerHbar), hbar_equivalent: 10_000 }),
      },
      {
        network: cfg.network,
        subject: subject.account,
        ...(subject.name ? { subjectName: subject.name } : {}),
        window,
        declaredOwned: subject.declared,
        usdTokens: [cfg.usdc],
        maxAccounts: r.tier === 'deep' ? 400 : 120,
        historyLimit: r.tier === 'deep' ? 50 : 25,
        now,
      },
    )
    const result = analyze(snapshot, DEFAULT_CONFIG)
    const snapshotHash = sha256Hex(toJson(snapshot))

    // LLM narrative from the structured findings ONLY. It never changes a number.
    const facts = {
      subject: subject.name ?? subject.account,
      verdict: result.verdict,
      score: result.authenticityScore,
      totalUsd: microsToUsd(result.totalRevenueUsdMicros),
      verifiedUsd: microsToUsd(result.verifiedExternalRevenueUsdMicros),
      verifiedPct: result.verifiedShareBps / 100,
      payers: result.payerCount,
      flagged: result.payers
        .filter((p) => !p.verified)
        .slice(0, 8)
        .map((p) => ({ payer: p.payer, usd: microsToUsd(p.totalUsdMicros), flags: p.flags.map((f) => f.code) })),
      undeclaredRelated: result.undeclaredRelated.length,
      topPayerSharePct: result.concentration.topPayerShareBps / 100,
    }
    const completion = await buyer.complete(
      'You are an auditor. Write exactly 5 short lines summarising the findings for a buyer of this agent business. Use only the numbers given. Do not invent numbers, names or causes.',
      JSON.stringify(facts),
    )

    const report: Report = {
      type: 'provenue.audit.report',
      v: 1,
      auditor: { name: cfg.name, account: cfg.accountId, signer: signer.address },
      subject: { account: subject.account, name: subject.name, declaredOwned: subject.declared },
      network: cfg.network,
      window,
      tier: r.tier,
      result,
      snapshotHash,
      hbarPrice: { usdMicrosPerHbar: price.usdMicrosPerHbar.toString(), source: price.source },
      narrative: completion
        ? { text: completion.text, model: completion.model, paidVia: `x402 ${new URL(cfg.inferenceUrl).host}` }
        : null,
      configVersion: DEFAULT_CONFIG.version,
      createdAt: now,
    }
    const body = canonical(JSON.parse(toJson(report)))
    const reportHash = `0x${sha256Hex(body)}`
    const signature = await signer.signMessage({ message: { raw: reportHash as `0x${string}` } })
    const message = canonical({
      type: 'provenue.audit.attestation',
      v: 1,
      subject: subject.account,
      name: subject.name,
      window,
      verifiedUsdMicros: result.verifiedExternalRevenueUsdMicros.toString(),
      totalUsdMicros: result.totalRevenueUsdMicros.toString(),
      score: result.authenticityScore,
      verdict: result.verdict,
      reportHash,
      auditorSig: signature,
      report: JSON.parse(body),
    })
    const p = await publish(client, cfg.attestTopic, message)
    return {
      report,
      reportHash,
      signature,
      hcs: { topic: cfg.attestTopic, sequence: p.sequence, txId: p.txId, hashscan: hashscanTopic(cfg.network, cfg.attestTopic, p.sequence) },
    }
  }

  return { run, signerAddress: signer.address }
}
export type Auditor = ReturnType<typeof makeAuditor>
