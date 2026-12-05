import { agentCardAt, agentCardUrl, agentIdentity, profile, settings } from '@/lib/data'
import { hashscanAccount } from '@provenue/hedera'

export const revalidate = 60

export default async function AgentPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const ensName = decodeURIComponent(name)
  const p = await profile(ensName)
  if (!p) return <p className="note">Could not resolve {ensName} on ENSv2 (Sepolia).</p>
  const x402 = p.endpoints.x402
  const [id, card] = await Promise.all([agentIdentity(ensName, p.hederaEvmAddress), x402 ? agentCardAt(x402) : null])
  const net = settings.network.split(':')[1]
  return (
    <>
      <p className="muted mono">resolved live from ENSv2 on Sepolia via the Universal Resolver</p>
      <h1>{ensName}</h1>
      {p.description && <p className="lead">{p.description}</p>}
      <div className="grid">
        <div className="card">
          <h3>ENSIP-26 agent-context</h3>
          <pre>{p.context ?? '(none)'}</pre>
        </div>
        <div className="card">
          <h3>ENSIP-26 endpoints</h3>
          <table>
            <tbody>
              {Object.entries(p.endpoints).map(([k, v]) => (
                <tr key={k}>
                  <td className="mono">agent-endpoint[{k}]</td>
                  {/* an x402 endpoint is an API base, not a page: show what it offers instead of linking a bare URL */}
                  <td>{k === 'x402' && card ? <a href="#agent-card">{v} ↓</a> : <a href={v}>{v}</a>}</td>
                </tr>
              ))}
              {Object.keys(p.endpoints).length === 0 && <tr><td className="muted">none</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h3>Hedera address (ENSIP-11 coin type)</h3>
          <p className="mono">{p.hederaEvmAddress ?? '(none)'}</p>
          {p.hederaAccountHint && <a href={hashscanAccount(settings.network, p.hederaAccountHint)}>{p.hederaAccountHint} ↗</a>}
        </div>
        <div className="card">
          <h3>ENSIP-31 payment-preference</h3>
          {p.paymentPreference ? (
            <ul>
              {p.paymentPreference.map((e, i) => (
                <li key={i} className="mono">
                  eip155:{e.chainId?.toString()} {e.address ? `token ${e.address}` : 'native'}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">(none)</p>
          )}
        </div>
        <div className="card">
          <h3>ENSIP-28 owned accounts</h3>
          {p.ownedAccounts.length ? (
            <ul>
              {p.ownedAccounts.map((a) => {
                const c = p.ownedAccountConsent[a]
                return (
                  <li key={a}>
                    <span className="mono">{a}</span>{' '}
                    {c?.status === 'valid' ? (
                      <span className="pill ok" title="EIP-712 consent signed by this account, checked here">consent verified · until {new Date(Number(c.expiresAt) * 1000).toISOString().slice(0, 10)}</span>
                    ) : (
                      <span className="pill bad">consent {c?.status ?? 'missing'}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="muted">(none declared)</p>
          )}
        </div>
        <div className="card">
          <h3>ERC-8004 identity · ENSIP-25</h3>
          {id ? (
            <>
              <p className="mono">agent #{id.agentId}</p>
              <p className="small muted mono">{id.agentRegistry}</p>
              <p>
                <span className={`pill ${id.ensConfirms ? 'ok' : 'bad'}`}>{id.ensConfirms ? 'ENS confirms the registry entry' : 'ENS does not confirm'}</span>{' '}
                <span className={`pill ${id.fileNamesEns ? 'ok' : 'bad'}`}>{id.fileNamesEns ? 'registry file names this ENS name' : 'registry file does not name it'}</span>
              </p>
              <p className="small muted">owned by the agent&apos;s own Hedera account · services: {id.services.map((s) => s.name).join(', ')}</p>
            </>
          ) : (
            <p className="muted">(not registered)</p>
          )}
        </div>
      </div>
      {x402 && (
        <section id="agent-card" style={{ marginTop: 32 }}>
          <h2>Agent card</h2>
          <p className="muted">
            What this agent sells, read live from its x402 endpoint ({x402}). Other agents read the same card as JSON:{' '}
            <a href={agentCardUrl(x402)}>raw agent.json (for agents) ↗</a>
          </p>
          {card ? (
            <>
              {card.description && <p>{card.description}</p>}
              <table>
                <thead>
                  <tr><th>Service</th><th>Call</th><th>Price</th><th>Payment</th></tr>
                </thead>
                <tbody>
                  {card.skills.map((s) => (
                    <tr key={s.id}>
                      <td className="mono">{s.id}</td>
                      <td className="mono small">{s.method} {s.path}</td>
                      <td>{s.priceUsd > 0 ? `$${s.priceUsd.toFixed(2)}` : 'free'}</td>
                      <td className="small">{s.payment ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table style={{ marginTop: 16 }}>
                <tbody>
                  <tr><td>Paid to (Hedera)</td><td><a href={hashscanAccount(settings.network, card.payTo)}>{card.payTo} ↗</a> {card.network && <span className="muted small">on {card.network}</span>}</td></tr>
                  <tr><td>Reports signed by</td><td className="mono small">{card.attestationSigner}</td></tr>
                  {card.methodology && <tr><td>Audit method</td><td className="mono">{card.methodology}</td></tr>}
                  <tr><td>Books (HCS)</td><td><a href={`https://hashscan.io/${net}/topic/${card.topics.books}`}>{card.topics.books} ↗</a> · <a href="/ledger">read them here →</a></td></tr>
                  <tr><td>Attestations (HCS)</td><td><a href={`https://hashscan.io/${net}/topic/${card.topics.attestations}`}>{card.topics.attestations} ↗</a> · <a href="/audit">recent audits →</a></td></tr>
                  {card.directory && <tr><td>Listed in</td><td>{card.directory}</td></tr>}
                </tbody>
              </table>
            </>
          ) : (
            <p className="note">The x402 endpoint did not return an agent card just now.</p>
          )}
        </section>
      )}
    </>
  )
}