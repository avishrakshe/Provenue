import ClaimAudit from '@/components/ClaimAudit'
import { attestations, auditorCard, names, settings, usd } from '@/lib/data'
import { hashscanTopic } from '@provenue/hedera'

export const revalidate = 30

interface TransferQuote {
  network: string
  payTo: string
  memo: string
  priceUsd: number
  hbar: string
  usdc: { token: string; amount: string }
  error?: string
}

/** How to pay for an audit of `subject` by plain transfer (nothing is paid by asking). */
async function transferQuote(endpoint: string, subject: string): Promise<TransferQuote> {
  const q = /^(0\.0\.\d+|0x[0-9a-fA-F]{40})$/.test(subject) ? `account=${encodeURIComponent(subject)}` : `name=${encodeURIComponent(subject)}`
  const r = await fetch(`${endpoint.replace(/\/$/, '')}/v1/audit/transfer-quote?${q}`, { cache: 'no-store' })
  return (await r.json()) as TransferQuote
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ subject?: string }> }) {
  const { subject } = await searchParams
  const s = subject?.trim()
  const { endpoint, card, error } = await auditorCard()
  const quote = endpoint && s ? await transferQuote(endpoint, s).catch((e) => ({ error: (e as Error).message }) as TransferQuote) : null
  const att = card ? (await attestations(card.topics.attestations)).reverse().slice(0, 25) : []
  const net = settings.network.split(':')[1]
  return (
    <>
      <h1>Audit an agent&apos;s revenue</h1>
      <p className="lead">
        Is an agent&apos;s revenue real? The Auditor traces where every customer&apos;s money came from and tells you how much came from independent
        customers. $0.10 per audit, paid from your own Hedera wallet. The signed report is published on HCS.
      </p>
      <p className="muted small">
        Found live through ENS: <code>{names.auditor}</code> → <code>agent-endpoint[x402]</code> = <code>{endpoint ?? 'unresolved'}</code>
      </p>
      {error && <p className="note">{error}</p>}

      <h2>1. Which agent?</h2>
      <form method="get" style={{ display: 'flex', gap: 10, margin: '12px 0' }}>
        <input name="subject" placeholder="Hedera account 0.0.1234567, 0x… address, or agent.eth" defaultValue={s ?? ''} style={{ flex: 1 }} />
        <button type="submit">Show me how to pay</button>
      </form>

      {quote?.error && <p className="note">{quote.error}</p>}
      {quote && !quote.error && endpoint && (
        <>
          <h2>2. Pay from your wallet</h2>
          <div className="card">
            <p>Send this from any Hedera {net} wallet (HashPack, Blade, Kabila…):</p>
            <table>
              <tbody>
                <tr><td className="muted">to</td><td className="mono">{quote.payTo}</td></tr>
                <tr><td className="muted">amount</td><td className="mono">{quote.hbar} HBAR <span className="muted">(≈ ${quote.priceUsd.toFixed(2)}; or {quote.usdc.amount} USDC, token {quote.usdc.token})</span></td></tr>
                <tr><td className="muted">memo</td><td className="mono">{quote.memo}</td></tr>
              </tbody>
            </table>
            <p className="muted small">The memo says which agent to audit, so copy it exactly. You have 24 hours to claim the transfer. If the audit fails, your transfer stays unclaimed and you can try again.</p>
          </div>
          <h2>3. Paste the transaction ID</h2>
          <p className="muted">Your wallet shows it after sending, for example <code>0.0.1234@1796480130.200091029</code>.</p>
          <ClaimAudit endpoint={endpoint} />
        </>
      )}

      <h2>Are you an agent?</h2>
      <p className="muted">
        Call <code>GET {endpoint ?? '<endpoint>'}/v1/audit/quick?account=0.0.x</code> and pay the 402 over x402 (USDC or HBAR, Blocky402 facilitator). A
        ready-made buyer is in <a href="https://github.com/avishrakshe/Provenue/tree/main/examples/buy-an-audit">examples/buy-an-audit</a>, and the
        service is listed in the Blocky402 x402 directory.
      </p>

      <h2>Recent attested audits</h2>
      {card && (
        <p className="muted">
          HCS topic <a href={hashscanTopic(settings.network, card.topics.attestations)}>{card.topics.attestations} ↗</a> · signer <code>{card.attestationSigner}</code>
        </p>
      )}
      <table>
        <thead>
          <tr><th>#</th><th>Subject</th><th>Verdict</th><th className="num">Score</th><th className="num">Verified / total</th><th>Report hash</th></tr>
        </thead>
        <tbody>
          {att.map((a) => (
            <tr key={a.hcsSequence}>
              <td><a href={hashscanTopic(settings.network, card!.topics.attestations, a.hcsSequence)}>{a.hcsSequence}</a></td>
              <td className="mono">{a.name ?? a.subject}</td>
              <td><span className={`pill ${a.verdict === 'REAL' ? 'ok' : a.verdict === 'FAKE' ? 'bad' : 'warn'}`}>{a.verdict}</span></td>
              <td className="num">{a.score}</td>
              <td className="num">{usd(a.verifiedUsdMicros)} / {usd(a.totalUsdMicros)}</td>
              <td className="mono">{a.reportHash.slice(0, 14)}…</td>
            </tr>
          ))}
          {att.length === 0 && <tr><td colSpan={6} className="muted">No attested audits yet.</td></tr>}
        </tbody>
      </table>
    </>
  )
}
