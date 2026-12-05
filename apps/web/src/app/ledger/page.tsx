import { Verify } from '@/components/Verify'
import { auditorCard, books, mirror, settings, usd } from '@/lib/data'
import { hashscanTx } from '@provenue/hedera'
import { reconcileRow } from '@provenue/ledger'

export const revalidate = 60

export default async function Ledger() {
  const { card, error } = await auditorCard()
  if (!card) return <p className="note">{error}</p>
  const b = await books(card.topics.books, card.name)
  const m = mirror()
  const recon = await Promise.all(b.rows.map(async (r) => reconcileRow(r, await m.chainTx(r.hederaTxId).catch(() => null))))
  const matched = recon.filter((r) => r.status === 'MATCHED').length
  return (
    <>
      <h1>Books of {card.name}</h1>
      <p className="lead">
        Every row is an HCS message on <a href={b.hashscan}>{card.topics.books} ↗</a> and points at a Hedera transaction. Payments from our own
        wallets are booked as TEST and excluded from P&amp;L.
      </p>
      <div className="grid">
        <div className="card"><h3>Revenue</h3><div className="stat">{usd(b.pnl.revenueUsdMicros)}</div><div className="muted">{b.pnl.revenueCount} paid audits · {b.pnl.customers} customers</div></div>
        <div className="card"><h3>Costs (paid via x402)</h3><div className="stat">{usd(b.pnl.costUsdMicros)}</div><div className="muted">{b.pnl.costCount} purchases</div></div>
        <div className="card"><h3>Profit</h3><div className="stat">{usd(b.pnl.profitUsdMicros)}</div><div className="muted">{b.pnl.testCount} test rows excluded</div></div>
        <div className="card"><h3>Reconciliation</h3><div className="stat">{matched}/{recon.length}</div><div className="muted">rows MATCHED against the mirror node</div></div>
      </div>
      <h2>Rows</h2>
      <table>
        <thead><tr><th>#</th><th>Kind</th><th>Counterparty</th><th className="num">USD</th><th>Memo</th><th>Tx</th><th>Recon</th></tr></thead>
        <tbody>
          {b.rows.map((r, i) => (
            <tr key={r.seq}>
              <td>{r.seq}</td>
              <td>{r.kind}{r.test && <span className="pill warn"> TEST</span>}</td>
              <td className="mono">{r.counterparty}</td>
              <td className="num">{usd(r.usdMicros)}</td>
              <td className="muted">{r.memo}</td>
              <td><a href={hashscanTx(settings.network, r.hederaTxId)}>HashScan ↗</a></td>
              <td><span className={`pill ${recon[i]?.status === 'MATCHED' ? 'ok' : 'bad'}`}>{recon[i]?.status}</span></td>
            </tr>
          ))}
          {b.rows.length === 0 && <tr><td colSpan={7} className="muted">No rows yet.</td></tr>}
        </tbody>
      </table>
      <h2>Verify</h2>
      <Verify rows={b.rows} anchors={b.anchors} />
    </>
  )
}
