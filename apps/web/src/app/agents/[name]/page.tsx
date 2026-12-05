import { agentIdentity, profile, settings } from '@/lib/data'
import { hashscanAccount } from '@provenue/hedera'

export const revalidate = 60

export default async function AgentPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const ensName = decodeURIComponent(name)
  const p = await profile(ensName)
  if (!p) return <p className="note">Could not resolve {ensName} on ENSv2 (Sepolia).</p>
  const id = await agentIdentity(ensName, p.hederaEvmAddress)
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
                <tr key={k}><td className="mono">agent-endpoint[{k}]</td><td><a href={v}>{v}</a></td></tr>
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
    </>
  )
}