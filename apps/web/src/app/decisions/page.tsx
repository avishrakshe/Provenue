import { settings, topicJson } from '@/lib/data'
import { hashscanTopic } from '@provenue/hedera'

export const revalidate = 30

interface Decision {
  agent: string
  listingId: string
  ensName: string
  inputsHash: string
  decision: { action: string; amountUsd: number; rationale: string; confidence: number }
  overridden: string | null
  policyResult: { verdict: string; explanation: string } | null
  txIds: string[]
  model: string
  auditHcs: string | null
}
interface Relay {
  action: string
  listingId: string
  sepoliaTx?: string
  hederaTx?: string
  toBuyer?: boolean
}

export default async function Decisions() {
  const [decisions, relays] = await Promise.all([
    topicJson<Decision>(settings.decisionsTopic, 'provenue.holdco.decision'),
    topicJson<Relay>(settings.relayerTopic, 'provenue.relayer'),
  ])
  return (
    <>
      <h1>Holdco decision log</h1>
      <p className="lead">
        Every decision holdco makes is written to HCS{settings.decisionsTopic && (<> (<a href={hashscanTopic(settings.network, settings.decisionsTopic)}>{settings.decisionsTopic} ↗</a>)</>)}
        {' '}before or with its action. Each entry holds a hash of the inputs, the model&apos;s rationale, the deterministic guard&apos;s override and the policy verdict.
      </p>
      {decisions.reverse().map((d) => (
        <div className="card" key={d.hcsSequence} style={{ marginBottom: 12 }}>
          <h3>
            <span className={`pill ${d.decision.action === 'reject' ? 'bad' : d.decision.action === 'deposit' || d.decision.action === 'accept' ? 'ok' : 'warn'}`}>{d.decision.action}</span>{' '}
            {d.ensName} · ${d.decision.amountUsd} · confidence {d.decision.confidence}
          </h3>
          <p>{d.decision.rationale}</p>
          <p className="muted">
            {d.overridden && <>guard: {d.overridden} · </>}
            {d.policyResult && <>policy: {d.policyResult.verdict}: {d.policyResult.explanation} · </>}
            model {d.model} · inputs <code>{d.inputsHash.slice(0, 14)}…</code> ·{' '}
            <a href={hashscanTopic(settings.network, settings.decisionsTopic, d.hcsSequence)}>HCS #{d.hcsSequence} ↗</a>
            {d.auditHcs && <> · <a href={d.auditHcs}>audit ↗</a></>}
          </p>
        </div>
      ))}
      {decisions.length === 0 && <p className="muted">No decisions yet.</p>}
      <h2>Relayer actions (Hedera → Sepolia)</h2>
      <table>
        <tbody>
          {relays.map((r) => (
            <tr key={r.hcsSequence}>
              <td>{r.action}</td><td>{r.listingId}</td><td>{r.toBuyer === undefined ? '' : r.toBuyer ? 'to buyer' : 'back to seller'}</td>
              <td>{r.sepoliaTx && <a href={`https://sepolia.etherscan.io/tx/${r.sepoliaTx}`}>Etherscan ↗</a>}</td>
            </tr>
          ))}
          {relays.length === 0 && <tr><td className="muted">No relayer actions yet.</td></tr>}
        </tbody>
      </table>
    </>
  )
}
