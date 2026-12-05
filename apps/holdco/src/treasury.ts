/**
 * holdco's treasury: keep a USDC reserve so it can act on USDC-priced listings and audits, funded by swapping
 * HBAR on SaucerSwap V2 (Hedera). Same shape as acquisitions: live data in, the model proposes, a
 * deterministic guard disposes, the decision goes to HCS BEFORE the swap, the execution result after.
 *
 * Live inputs: holdco's HBAR/USDC balances (JSON-RPC), Hedera's network exchange rate (mirror node), and the
 * SaucerSwap V2 WHBAR/USDC pool price (slot0, on-chain). A swap only happens when the pool agrees with the
 * network rate within `maxDeviationPct`: a mispriced pool is a reason to hold, not to trade.
 *
 * SaucerSwap V2 (testnet ids from docs.saucerswap.finance/developers/contracts): SwapRouter 0.0.1414040,
 * Factory 0.0.1197038, WHBAR token 0.0.15058. Native HBAR in = multicall(exactInput, refundETH) with value.
 */
import { AccountId, type Client, TokenAssociateTransaction, TokenId } from '@hiero-ledger/sdk'
import { hederaLongZero } from '@provenue/ens'
import { hashscanTopic, type HederaNetwork, publish } from '@provenue/hedera'
import { canonical, sha256Hex } from '@provenue/ledger'
import { generateText, Output } from 'ai'
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, encodePacked, type Hex, http, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { z } from 'zod/v4'
import type { HoldcoConfig } from './config'
import { llmAvailable } from './decide'

const SAUCER: Record<HederaNetwork, { router: string; factory: string; whbar: string }> = {
  'hedera:testnet': { router: '0.0.1414040', factory: '0.0.1197038', whbar: '0.0.15058' },
  'hedera:mainnet': { router: '0.0.3949434', factory: '0.0.3946833', whbar: '0.0.1456986' },
}
const POOL_FEE = 1500 // the WHBAR/USDC V2 pool that exists on testnet (0.15%)

const ROUTER_ABI = parseAbi([
  'struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }',
  'function exactInput(ExactInputParams params) payable returns (uint256 amountOut)',
  'function refundETH() payable',
  'function multicall(bytes[] data) payable returns (bytes[] results)',
])
const FACTORY_ABI = parseAbi(['function getPool(address,address,uint24) view returns (address)'])
const POOL_ABI = parseAbi([
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)',
  'function token0() view returns (address)',
])
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)'])

export const TreasuryDecisionSchema = z.object({
  action: z.enum(['swap', 'hold']),
  hbarIn: z.number().min(0),
  rationale: z.string().max(1000),
  confidence: z.number().min(0).max(1),
})
export type TreasuryDecision = z.infer<typeof TreasuryDecisionSchema>

export interface TreasuryInputs {
  readonly balances: { readonly hbar: number; readonly usdc: number }
  readonly prices: {
    /** Hedera network exchange rate (mirror node), USD per HBAR. */
    readonly networkUsdPerHbar: number
    /** SaucerSwap V2 WHBAR/USDC pool mid price, USDC per HBAR. */
    readonly poolUsdcPerHbar: number
    readonly deviationPct: number
    readonly pool: string
  }
  readonly needs: { readonly usdcReserveTargetUsd: number; readonly reason: string }
  readonly policy: {
    readonly hbarFloor: number
    readonly maxHbarPerSwap: number
    readonly dailyHbarCap: number
    readonly hbarSwappedLast24h: number
    readonly maxDeviationPct: number
    readonly slippagePct: number
    readonly minHbarPerSwap: number
  }
}

export function treasuryPolicy() {
  const n = (k: string, d: number) => Number(process.env[k]?.trim() || d)
  return {
    usdcReserveTargetUsd: n('HOLDCO_USDC_RESERVE_USD', 0.2),
    hbarFloor: n('HOLDCO_HBAR_FLOOR', 15),
    maxHbarPerSwap: n('HOLDCO_MAX_HBAR_PER_SWAP', 5),
    dailyHbarCap: n('HOLDCO_DAILY_HBAR_SWAP_CAP', 10),
    maxDeviationPct: n('HOLDCO_MAX_PRICE_DEVIATION_PCT', 10),
    slippagePct: n('HOLDCO_SWAP_SLIPPAGE_PCT', 2),
    minHbarPerSwap: n('HOLDCO_MIN_HBAR_PER_SWAP', 1),
  }
}

/** The most HBAR the rules allow into a swap right now (0 = none). */
export function swapRoom(i: TreasuryInputs): number {
  const p = i.policy
  return Math.max(0, Math.min(p.maxHbarPerSwap, i.balances.hbar - p.hbarFloor, p.dailyHbarCap - p.hbarSwappedLast24h))
}

const SYSTEM = `You are the treasury of holdco.provenue.eth, an AI acquirer on Hedera.
You keep a USDC reserve so you can pay USDC-priced audits and deposit into USDC-priced escrows, and you fund it by
swapping HBAR on SaucerSwap. You are careful with money:
- Only swap when USDC is below the reserve target.
- Never trade into a pool whose price disagrees with Hedera's network exchange rate by more than the allowed deviation.
- Stay within the per-swap size, the daily cap, and keep at least the HBAR floor for gas and HBAR-priced audits.
- Size the swap to the deficit; partial progress toward the target is fine, overshooting is not.
Answer "swap" with hbarIn, or "hold" with hbarIn 0. Explain in 2-4 sentences using only the numbers given.`

export function ruleBasedTreasury(i: TreasuryInputs): TreasuryDecision {
  const deficit = i.needs.usdcReserveTargetUsd - i.balances.usdc
  if (deficit <= 0) return { action: 'hold', hbarIn: 0, confidence: 0.9, rationale: `USDC ${i.balances.usdc.toFixed(4)} already meets the reserve target $${i.needs.usdcReserveTargetUsd}.` }
  if (i.prices.deviationPct > i.policy.maxDeviationPct) {
    return { action: 'hold', hbarIn: 0, confidence: 0.85, rationale: `Pool price ${i.prices.poolUsdcPerHbar.toFixed(5)} USDC/HBAR is ${i.prices.deviationPct.toFixed(1)}% off the network rate $${i.prices.networkUsdPerHbar.toFixed(5)}; not trading into a mispriced pool.` }
  }
  const need = deficit / i.prices.poolUsdcPerHbar
  const hbarIn = Math.floor(Math.min(need, swapRoom(i)) * 100) / 100
  if (hbarIn < i.policy.minHbarPerSwap) return { action: 'hold', hbarIn: 0, confidence: 0.8, rationale: `USDC is $${deficit.toFixed(4)} under target, but the rules leave room for only ${hbarIn} HBAR this time.` }
  return {
    action: 'swap',
    hbarIn,
    confidence: 0.8,
    rationale: `USDC ${i.balances.usdc.toFixed(4)} is $${deficit.toFixed(4)} under the $${i.needs.usdcReserveTargetUsd} reserve. Pool ${i.prices.poolUsdcPerHbar.toFixed(5)} USDC/HBAR is within ${i.prices.deviationPct.toFixed(1)}% of the network rate. Swapping ${hbarIn} HBAR (capped by per-swap size, daily cap and the ${i.policy.hbarFloor} HBAR floor).`,
  }
}

/** Deterministic guard over whatever was proposed: the rules always win. */
export function guardTreasury(d: TreasuryDecision, i: TreasuryInputs): { decision: TreasuryDecision; overridden: string | null } {
  if (d.action === 'hold') return { decision: { ...d, hbarIn: 0 }, overridden: null }
  const hard =
    i.balances.usdc >= i.needs.usdcReserveTargetUsd
      ? 'reserve already met'
      : i.prices.deviationPct > i.policy.maxDeviationPct
        ? `pool deviates ${i.prices.deviationPct.toFixed(1)}% > ${i.policy.maxDeviationPct}% from the network rate`
        : null
  if (hard) return { decision: { ...d, action: 'hold', hbarIn: 0, rationale: `${d.rationale} [guard: ${hard}]` }, overridden: hard }
  const room = swapRoom(i)
  const deficitHbar = (i.needs.usdcReserveTargetUsd - i.balances.usdc) / i.prices.poolUsdcPerHbar
  const max = Math.floor(Math.min(room, deficitHbar * 1.05) * 100) / 100
  if (max < i.policy.minHbarPerSwap) return { decision: { ...d, action: 'hold', hbarIn: 0, rationale: `${d.rationale} [guard: only ${max} HBAR of room]` }, overridden: 'no room' }
  if (d.hbarIn > max + 1e-9) return { decision: { ...d, hbarIn: max, rationale: `${d.rationale} [guard: clamped to ${max} HBAR]` }, overridden: 'amount clamped' }
  if (d.hbarIn < i.policy.minHbarPerSwap) return { decision: { ...d, action: 'hold', hbarIn: 0, rationale: `${d.rationale} [guard: below minimum swap]` }, overridden: 'below minimum' }
  return { decision: d, overridden: null }
}

async function proposeTreasury(model: string, i: TreasuryInputs): Promise<{ decision: TreasuryDecision; model: string }> {
  if (!llmAvailable()) return { decision: ruleBasedTreasury(i), model: 'rule-based (no LLM key configured)' }
  try {
    const { output } = await generateText({
      model,
      system: SYSTEM,
      prompt: `Treasury check. Inputs (JSON):\n${JSON.stringify(i, null, 2)}`,
      output: Output.object({ schema: TreasuryDecisionSchema }),
    })
    return { decision: TreasuryDecisionSchema.parse(output), model }
  } catch (e) {
    const reason = ((e as Error).message.split('\n')[0] ?? 'error').slice(0, 160)
    return { decision: ruleBasedTreasury(i), model: `rule-based (LLM ${model} failed: ${reason})` }
  }
}

export function makeTreasury(cfg: HoldcoConfig, hiero: Client, mirrorBase: string) {
  const chainId = cfg.network === 'hedera:mainnet' ? 295 : 296
  const chain = defineChain({ id: chainId, name: cfg.network, nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: [cfg.rpcUrl] } } })
  const account = privateKeyToAccount((cfg.privateKey.startsWith('0x') ? cfg.privateKey : `0x${cfg.privateKey}`) as Hex)
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl) })
  const wallet = createWalletClient({ chain, account, transport: http(cfg.rpcUrl) })
  const ids = SAUCER[cfg.network]
  const router = hederaLongZero(ids.router)
  const whbar = hederaLongZero(ids.whbar)
  const usdc = hederaLongZero(cfg.usdc)
  const mirror = async <T>(path: string) => (await (await fetch(`${mirrorBase}/api/v1${path}`)).json()) as T

  async function poolPrice() {
    const pool = (await pub.readContract({ address: hederaLongZero(ids.factory), abi: FACTORY_ABI, functionName: 'getPool', args: [whbar, usdc, POOL_FEE] })) as Hex
    if (/^0x0{40}$/i.test(pool)) throw new Error('no SaucerSwap V2 WHBAR/USDC pool')
    const [s, t0] = await Promise.all([
      pub.readContract({ address: pool, abi: POOL_ABI, functionName: 'slot0' }),
      pub.readContract({ address: pool, abi: POOL_ABI, functionName: 'token0' }),
    ])
    const raw = (Number(s[0]) / 2 ** 96) ** 2 // token1 per token0, smallest units
    const usdcPerHbar = (t0 as string).toLowerCase() === whbar.toLowerCase() ? (raw * 1e8) / 1e6 : (1 / raw) * (1e8 / 1e6)
    return { pool, usdcPerHbar }
  }

  /** HBAR holdco sent into the router in the last 24h, read back from its own HCS execution records. */
  async function swappedLast24h(): Promise<number> {
    const since = Math.floor(Date.now() / 1000) - 86400
    const r = await mirror<{ messages?: { payer_account_id: string; message: string }[] }>(
      `/topics/${cfg.decisionsTopic}/messages?timestamp=gte:${since}.000000000&limit=100&order=desc`,
    )
    let sum = 0
    for (const m of r.messages ?? []) {
      if (m.payer_account_id !== cfg.accountId) continue
      try {
        const j = JSON.parse(Buffer.from(m.message, 'base64').toString('utf8')) as { type?: string; hbarIn?: number; status?: string }
        if (j.type === 'provenue.holdco.treasury.execution' && j.status === 'success') sum += j.hbarIn ?? 0
      } catch {}
    }
    return sum
  }

  async function inputs(): Promise<TreasuryInputs> {
    const pol = treasuryPolicy()
    const [hbarWei, usdcUnits, rate, pp, swapped] = await Promise.all([
      pub.getBalance({ address: account.address }),
      pub.readContract({ address: usdc, abi: ERC20, functionName: 'balanceOf', args: [account.address] }) as Promise<bigint>,
      mirror<{ current_rate: { cent_equivalent: number; hbar_equivalent: number } }>('/network/exchangerate'),
      poolPrice(),
      swappedLast24h(),
    ])
    const networkUsdPerHbar = rate.current_rate.cent_equivalent / rate.current_rate.hbar_equivalent / 100
    return {
      balances: { hbar: Number(hbarWei / 10_000_000_000n) / 1e8, usdc: Number(usdcUnits) / 1e6 },
      prices: {
        networkUsdPerHbar,
        poolUsdcPerHbar: pp.usdcPerHbar,
        deviationPct: (Math.abs(pp.usdcPerHbar - networkUsdPerHbar) / networkUsdPerHbar) * 100,
        pool: `SaucerSwap V2 WHBAR/USDC ${POOL_FEE / 10_000}% ${pp.pool}`,
      },
      needs: { usdcReserveTargetUsd: pol.usdcReserveTargetUsd, reason: 'USDC-priced audits and USDC-priced escrow deposits' },
      policy: { ...pol, hbarSwappedLast24h: swapped },
    }
  }

  async function ensureAssociated() {
    const r = await mirror<{ tokens?: { token_id: string }[] }>(`/accounts/${cfg.accountId}/tokens?token.id=${cfg.usdc}`)
    if (r.tokens?.length) return null
    const tx = await new TokenAssociateTransaction().setAccountId(AccountId.fromString(cfg.accountId)).setTokenIds([TokenId.fromString(cfg.usdc)]).execute(hiero)
    await tx.getReceipt(hiero)
    return tx.transactionId.toString()
  }

  async function swap(hbarIn: number, i: TreasuryInputs) {
    const tinybars = BigInt(Math.round(hbarIn * 1e8))
    const expected = hbarIn * i.prices.poolUsdcPerHbar * (1 - POOL_FEE / 1_000_000)
    const minOut = BigInt(Math.floor(expected * (1 - i.policy.slippagePct / 100) * 1e6))
    const path = encodePacked(['address', 'uint24', 'address'], [whbar, POOL_FEE, usdc])
    const swapCall = encodeFunctionData({
      abi: ROUTER_ABI,
      functionName: 'exactInput',
      args: [{ path, recipient: account.address, deadline: BigInt(Math.floor(Date.now() / 1000) + 600), amountIn: tinybars, amountOutMinimum: minOut }],
    })
    const refund = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'refundETH' })
    const before = (await pub.readContract({ address: usdc, abi: ERC20, functionName: 'balanceOf', args: [account.address] })) as bigint
    const value = tinybars * 10_000_000_000n // tinybars -> weibars on the JSON-RPC relay
    const gas = await pub
      .estimateGas({ account, to: router, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'multicall', args: [[swapCall, refund]] }), value })
      .then((g) => (g * 13n) / 10n)
      .catch(() => 1_000_000n)
    const hash = await wallet.writeContract({ address: router, abi: ROUTER_ABI, functionName: 'multicall', args: [[swapCall, refund]], value, gas })
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 })
    const after = (await pub.readContract({ address: usdc, abi: ERC20, functionName: 'balanceOf', args: [account.address] })) as bigint
    return { hash, status: r.status, usdcOut: Number(after - before) / 1e6, minOut: Number(minOut) / 1e6, expectedOut: expected }
  }

  async function log(msg: Record<string, unknown>) {
    const p = await publish(hiero, cfg.decisionsTopic, canonical({ ...msg, agent: cfg.name, ts: Math.floor(Date.now() / 1000) }))
    return hashscanTopic(cfg.network, cfg.decisionsTopic, p.sequence)
  }

  return {
    inputs,
    /** One treasury check: decide, log, act, log. `dryRun` decides and prints but neither logs nor trades. */
    async once(say: (...a: unknown[]) => void = console.log, dryRun = false) {
      const i = await inputs()
      const { decision: proposed, model } = await proposeTreasury(cfg.model, i)
      const { decision, overridden } = guardTreasury(proposed, i)
      say(`[treasury] HBAR ${i.balances.hbar.toFixed(2)} Â· USDC ${i.balances.usdc.toFixed(4)} Â· pool ${i.prices.poolUsdcPerHbar.toFixed(5)} vs network ${i.prices.networkUsdPerHbar.toFixed(5)} (${i.prices.deviationPct.toFixed(1)}%) -> ${decision.action} ${decision.hbarIn} HBAR by ${model}${overridden ? ` [guard: ${overridden}]` : ''}`)
      if (dryRun) return { decision, model, overridden, inputs: i }
      // nothing to say when there's nothing to do: a hold with a met reserve isn't logged every 15 minutes
      if (decision.action === 'hold' && i.balances.usdc >= i.needs.usdcReserveTargetUsd) return { decision, model, overridden, inputs: i }
      const decisionHcs = await log({
        type: 'provenue.holdco.treasury',
        v: 1,
        inputsHash: `0x${sha256Hex(canonical(i))}`,
        inputs: i,
        decision,
        overridden,
        model,
      })
      say(`[treasury] decision logged ${decisionHcs}`)
      if (decision.action !== 'swap') return { decision, model, overridden, inputs: i, decisionHcs }
      const associateTx = await ensureAssociated()
      try {
        const x = await swap(decision.hbarIn, i)
        const execHcs = await log({ type: 'provenue.holdco.treasury.execution', v: 1, status: x.status, hbarIn: decision.hbarIn, usdcOut: x.usdcOut, minOut: x.minOut, tx: x.hash, associateTx, decisionHcs })
        say(`[treasury] swap ${x.status}: ${decision.hbarIn} HBAR -> ${x.usdcOut} USDC (min ${x.minOut}) tx ${x.hash} Â· logged ${execHcs}`)
        return { decision, model, overridden, inputs: i, decisionHcs, execution: x, execHcs }
      } catch (e) {
        const err = (e as Error).message.split('\n')[0]?.slice(0, 200)
        await log({ type: 'provenue.holdco.treasury.execution', v: 1, status: 'failed', hbarIn: decision.hbarIn, error: err, decisionHcs })
        throw e
      }
    },
  }
}
