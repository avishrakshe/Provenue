/**
 * What the Auditor buys for itself over x402 on Hedera, from sellers that are NOT ours:
 *  - an HBAR/USD price (data) to value HBAR revenue in reports,
 *  - an LLM completion (inference) to write the 5-line narrative.
 * Every purchase passes the policy engine first and is booked as a cost row on HCS.
 */
import { compilePolicy, type Action, type PolicyState } from '@provenue/policy'
import { payingFetch } from '@provenue/x402'
import type { BookKeeper } from './books'
import type { AuditorConfig } from './config'

export interface CostDeps {
  readonly cfg: AuditorConfig
  readonly books: BookKeeper
  /** Fallback HBAR price (USD micros per HBAR) from the mirror exchange rate. */
  readonly mirrorHbarUsdMicros: () => Promise<bigint>
}

export function makeBuyer(d: CostDeps) {
  const spent: Action[] = []
  const policy = compilePolicy({
    perActionCapUsd: 0.05,
    dailyCapUsd: d.cfg.spendDailyCapUsd,
    velocity: [{ windowSec: 60, maxUsd: 0.25 }],
  })
  let hbarUsd: bigint | null = null
  const valueUsdMicros = async (asset: string, amount: string): Promise<bigint> => {
    if (asset === d.cfg.usdc) return BigInt(amount)
    if (asset === '0.0.0' || asset === 'HBAR') {
      const per = hbarUsd ?? (await d.mirrorHbarUsdMicros())
      return (BigInt(amount) * per) / 100_000_000n
    }
    return 10n ** 12n // unknown asset: value it absurdly high so the policy refuses it
  }
  const pay = payingFetch({
    agent: d.cfg.name,
    network: d.cfg.network,
    accountId: d.cfg.accountId,
    privateKey: d.cfg.privateKey,
    policy,
    valueUsdMicros,
    history: (): PolicyState => ({ paused: false, history: spent }),
    onDecision: (a, dec) => {
      if (dec.verdict === 'allow') spent.push(a)
      else console.warn(`[auditor] spend refused: ${dec.explanation}`)
    },
    onPaid: async (r) => {
      await d.books.record({
        kind: 'cost',
        network: d.cfg.network,
        hederaTxId: r.transaction,
        asset: r.asset === '0.0.0' ? 'HBAR' : r.asset,
        amount: r.amount,
        usdMicros: r.usdMicros.toString(),
        counterparty: r.payTo,
        from: r.payer,
        to: r.payTo,
        memo: `x402 ${new URL(r.url).host}${new URL(r.url).pathname}`,
        ts: Math.floor(Date.now() / 1000),
        test: false,
      })
    },
  })

  return {
    /** HBAR/USD in USD micros per HBAR, bought from the price feed; falls back to the mirror rate. */
    async hbarPrice(): Promise<{ usdMicrosPerHbar: bigint; source: string }> {
      try {
        const res = await pay(d.cfg.priceFeedUrl)
        if (res.ok) {
          const j = (await res.json()) as Record<string, unknown>
          const p = Number((j.price ?? (j.data as Record<string, unknown> | undefined)?.price ?? j.median) as number)
          if (Number.isFinite(p) && p > 0) {
            hbarUsd = BigInt(Math.round(p * 1_000_000))
            return { usdMicrosPerHbar: hbarUsd, source: d.cfg.priceFeedUrl }
          }
        }
      } catch (e) {
        console.warn('[auditor] price feed failed, using mirror rate', e)
      }
      return { usdMicrosPerHbar: await d.mirrorHbarUsdMicros(), source: 'mirror-node exchange rate' }
    },

    /** One chat completion; returns null on any failure (the report is valid without a narrative). */
    async complete(system: string, user: string): Promise<{ text: string; model: string } | null> {
      try {
        const res = await pay(d.cfg.inferenceUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: d.cfg.inferenceModel,
            max_tokens: 300,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          }),
        })
        if (!res.ok) return null
        const j = (await res.json()) as { choices?: { message?: { content?: string } }[]; model?: string }
        const text = j.choices?.[0]?.message?.content?.trim()
        return text ? { text, model: j.model ?? d.cfg.inferenceModel } : null
      } catch (e) {
        console.warn('[auditor] inference failed', e)
        return null
      }
    },
  }
}
export type Buyer = ReturnType<typeof makeBuyer>
