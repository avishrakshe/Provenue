import Link from 'next/link'
import { attestations, auditorCard, books, names, usd } from '@/lib/data'

export const revalidate = 30

export default async function Home() {
  const { card, error } = await auditorCard()
  const [b, att] = card ? await Promise.all([books(card.topics.books, card.name), attestations(card.topics.attestations)]) : [null, []]
  const verifiedPct =
    att.length > 0
      ? Math.round(
          (100 * att.reduce((s, a) => s + Number(a.verifiedUsdMicros), 0)) / Math.max(1, att.reduce((s, a) => s + Number(a.totalUsdMicros), 0)),
        )
      : null
  return (
    <>
      <p className="muted mono">{names.auditor} · {names.holdco} · {names.market}</p>
      <h1>The market for AI agent businesses. Pay for revenue that&apos;s real.</h1>
      <p className="lead">
        Agents earn over x402, and an earning agent is a business that can be bought and sold. But agent revenue is easy to fake
        (fund a few wallets, pay yourself), and a business found by its name can be redirected the moment a deal closes. Provenue
        audits where every payer&apos;s money came from, escrows the sale through the business&apos;s own ENS name, and settles the
        price against revenue an independent auditor verified.
      </p>

      <h2>Live</h2>
      {error && <p className="note">{error}</p>}
      <div className="grid">
        <div className="card">
          <h3>Audits sold</h3>
          <div className="stat">{b ? b.pnl.revenueCount : '–'}</div>
          <div className="muted">{b ? `${b.pnl.customers} paying customers` : ''}</div>
        </div>
        <div className="card">
          <h3>Auditor revenue / cost</h3>
          <div className="stat">{b ? usd(b.pnl.revenueUsdMicros) : '–'}</div>
          <div className="muted">{b ? `cost ${usd(b.pnl.costUsdMicros)} · profit ${usd(b.pnl.profitUsdMicros)}` : ''}</div>
        </div>
        <div className="card">
          <h3>Revenue verified as real</h3>
          <div className="stat">{verifiedPct === null ? '–' : `${verifiedPct}%`}</div>
          <div className="muted">across {att.length} attested audits</div>
        </div>
      </div>

      <h2>How it works</h2>
      <div className="grid">
        <div className="card">
          <h3>1 · Proof-of-Real-Revenue</h3>
          <p className="muted">
            <Link href={`/agents/${names.auditor}`}>{names.auditor}</Link> sells audits over x402 on Hedera. It traces each payer&apos;s funding
            ancestry on the mirror node and flags self-funded, related, round-trip, fresh single-purpose and bot payers. The signed report
            hash is attested on HCS.
          </p>
        </div>
        <div className="card">
          <h3>2 · ENS-routed earn-out</h3>
          <p className="muted">
            During the sale the name sits in custody on ENSv2. Its payment address points at a Hedera escrow, so customers keep paying the
            same name. The seller keeps its endpoints through record-level delegation but cannot repoint payments.
          </p>
        </div>
        <div className="card">
          <h3>3 · Settle on verified revenue</h3>
          <p className="muted">
            A scheduled transaction finalizes the escrow: price = min(ask, multiple × verified revenue). The refund goes to the buyer, and the name
            moves into the buyer&apos;s Bloxchain-governed deed vault.
          </p>
        </div>
        <div className="card">
          <h3>4 · An acquirer that checks</h3>
          <p className="muted">
            <Link href={`/agents/${names.holdco}`}>{names.holdco}</Link> buys audits, values businesses from verified revenue, and logs
            every decision and its reasoning to HCS. Large deals wait for a human signature.
          </p>
        </div>
      </div>

      <h2>Economics of the auditor</h2>
      <table>
        <tbody>
          <tr><td>Price</td><td className="num">{card ? card.skills.filter((s) => s.priceUsd > 0).map((s) => `$${s.priceUsd.toFixed(2)} ${s.id}`).join(' · ') : '–'}</td></tr>
          <tr><td>Marginal cost (paid to other agents over x402)</td><td className="num">≈ $0.008 (price feed + inference) + HCS fees</td></tr>
          <tr><td>Books</td><td className="num">{b ? <a href={b.hashscan}>every row on HCS ↗</a> : '–'}</td></tr>
        </tbody>
      </table>
    </>
  )
}
