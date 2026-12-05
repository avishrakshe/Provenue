import { attestations, auditorCard, names, settings, usd } from '@/lib/data'
import { hashscanTopic } from '@provenue/hedera'

export const revalidate = 30

/** Fetches the live 402 Payment Required from the auditor resolved via ENS, without paying. */
async function paymentRequired(endpoint: string, subject: string) {
  const q = subject.startsWith('0.0.') || subject.startsWith('0x') ? `account=${encodeURIComponent(subject)}` : `name=${encodeURIComponent(subject)}`
  const r = await fetch(`${endpoint.replace(/\/$/, '')}/v1/audit/quick?${q}`, { cache: 'no-store' })
  const header = r.headers.get('payment-required')
  if (r.status !== 402) return { status: r.status, body: await r.text() }
  const decoded = header ? JSON.parse(Buffer.from(header, 'base64').toString('utf8')) : await r.json().catch(() => null)
  return { status: 402, body: decoded }
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ subject?: string }> }) {
  const { subject } = await searchParams
  const { endpoint, card, error } = await auditorCard()
  const quote = endpoint && subject ? await paymentRequired(endpoint, subject).catch((e) => ({ status: 0, body: (e as Error).message })) : null
  const att = card ? (await attestations(card.topics.attestations)).reverse().slice(0, 25) : []
  return (
    <>
      <h1>Audit an agent&apos;s revenue</h1>
      <p className="lead">
        Resolved live: <code>{names.auditor}</code> → <code>agent-endpoint[x402]</code> = <code>{endpoint ?? 'unresolved'}</code>
      </p>
      {error && <p className="note">{error}</p>}
      <form method="get" style={{ display: 'flex', gap: 10, margin: '18px 0' }}>
        <input name="subject" placeholder="0.0.1234567 · 0x… · agent.eth" defaultValue={subject ?? ''} />
        <button type="submit">Get a quote</button>
      </form>
      {quote && (
        <div className="card">
          <h3>Payment required (x402, {settings.network}): nothing has been paid</h3>
          <pre>{typeof quote.body === 'string' ? quote.body : JSON.stringify(quote.body, null, 2)}</pre>
          <p className="muted">Pay from your own Hedera wallet with any x402 client, for example:</p>
          <pre>{`npx tsx scripts/buy-audit.ts ${subject}   # HEDERA_PAYER_ACCOUNT_ID / HEDERA_PAYER_PRIVATE_KEY = your wallet`}</pre>
          <p className="muted">
            Or call it from an MCP or agent runtime that speaks x402 (the endpoint is also listed in the Blocky402 bazaar). The report is
            returned to you and its signed hash is attested on HCS.
          </p>
        </div>
      )}

      <h2>Recent attested audits</h2>
      {card && (
        <p className="muted">
          HCS topic <a href={hashscanTopic(settings.network, card.topics.attestations)}>{card.topics.attestations} ↗</a> · signer{' '}
          <code>{card.attestationSigner}</code>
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
