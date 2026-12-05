/**
 * Paying x402 client for Provenue agents. Every outgoing payment is checked by @provenue/policy
 * BEFORE the payment payload is signed; a denied payment throws and nothing is signed.
 */
import { x402Client } from '@x402/core/client'
import { wrapFetchWithPayment } from '@x402/fetch'
import { createClientHederaSigner, PrivateKey } from '@x402/hedera'
import { ExactHederaScheme } from '@x402/hedera/exact/client'
import { type Action, type Decision, evaluate, type Policy, type PolicyState } from '@provenue/policy'

export interface PaymentRecord {
  readonly url: string
  readonly network: string
  readonly payTo: string
  readonly asset: string
  readonly amount: string
  readonly usdMicros: bigint
  readonly transaction: string
  readonly payer: string
}

export interface PayingClientOptions {
  readonly agent: string
  readonly network: 'hedera:mainnet' | 'hedera:testnet'
  readonly accountId: string
  readonly privateKey: string
  readonly policy: Policy
  /** Values an x402 requirement in USD micros (HBAR via a price feed, USDC 1:1). */
  readonly valueUsdMicros: (asset: string, amount: string) => Promise<bigint> | bigint
  /** Prior allowed spends, for daily/velocity caps. */
  readonly history: () => PolicyState
  readonly onPaid?: (r: PaymentRecord) => Promise<void> | void
  /** Order in which to pay when a seller accepts several assets, e.g. ['0.0.429274', '0.0.0'] (USDC first, then HBAR). */
  readonly assetPreference?: readonly string[]
  readonly onDecision?: (a: Action, d: Decision) => void
}

export class PolicyDenied extends Error {
  constructor(readonly decision: Decision) {
    super(`payment denied by policy: ${decision.explanation}`)
  }
}

function keyFrom(s: string) {
  const k = s.trim()
  return /^(0x)?[0-9a-f]{64}$/i.test(k) ? PrivateKey.fromStringECDSA(k.replace(/^0x/, '')) : PrivateKey.fromStringDer(k)
}

export function payingFetch(o: PayingClientOptions): typeof fetch {
  const signer = createClientHederaSigner(o.accountId, keyFrom(o.privateKey), { network: o.network })
  const client = new x402Client().register(o.network, new ExactHederaScheme(signer))
  // x402's built-in spend controls only recognise stablecoins and would silently drop HBAR quotes.
  // Every payment here is gated by @provenue/policy (per-action, daily, velocity caps) instead.
  client.setSpendControls(false)
  // Core pays the first acceptable requirement; reorder by our asset preference (e.g. pay HBAR when we hold no USDC).
  if (o.assetPreference?.length) {
    const rank = (asset: string) => {
      const i = o.assetPreference!.indexOf(asset)
      return i < 0 ? o.assetPreference!.length : i
    }
    client.registerPolicy((_v, accepts) => [...accepts].sort((a, b) => rank(a.asset) - rank(b.asset)))
  }
  let lastRequirement: { payTo: string; asset: string; amount: string; usd: bigint } | null = null

  // Policy gate: runs before the payment payload is created (and therefore before anything is signed).
  client.onBeforePaymentCreation(async (ctx) => {
    const req = ctx.selectedRequirements
    const usd = await o.valueUsdMicros(req.asset, req.amount)
    const action: Action = {
      agent: o.agent,
      kind: 'payment',
      counterparty: req.payTo,
      amountUsdMicros: usd,
      ts: Math.floor(Date.now() / 1000),
    }
    const d = evaluate(action, o.policy, o.history())
    console.log(`[x402-client] ${o.agent} quote ${req.amount} ${req.asset} -> ${req.payTo}: policy ${d.verdict}${d.verdict === 'allow' ? '' : ` (${d.explanation})`}`)
    o.onDecision?.(action, d)
    if (d.verdict !== 'allow') return { abort: true, reason: d.explanation }
    lastRequirement = { payTo: req.payTo, asset: req.asset, amount: req.amount, usd }
    return undefined
  })

  const paid = wrapFetchWithPayment(fetch, client)
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    lastRequirement = null
    const res = await paid(input, init)
    const header = res.headers.get('payment-response') ?? res.headers.get('x-payment-response')
    if (header && lastRequirement && o.onPaid) {
      try {
        const settle = JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as {
          transaction: string
          payer?: string
          network: string
        }
        const r = lastRequirement as { payTo: string; asset: string; amount: string; usd: bigint }
        await o.onPaid({
          url: String(input),
          network: settle.network,
          payTo: r.payTo,
          asset: r.asset,
          amount: r.amount,
          usdMicros: r.usd,
          transaction: settle.transaction,
          payer: settle.payer ?? o.accountId,
        })
      } catch (e) {
        console.error('could not record x402 payment', e)
      }
    }
    return res
  }) as typeof fetch
}
