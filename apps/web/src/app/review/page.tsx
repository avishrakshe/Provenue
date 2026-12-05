import { hbarAccount, names, profile, settings, topicJson } from '@/lib/data'
import { hashscanTopic } from '@provenue/hedera'

export const revalidate = 30

/** The Deed Vault (Bloxchain BasicAccount) and the DeedHolder it controls, on Sepolia (deployments/vault-sepolia.json). */
const VAULT = process.env.VAULT_ADDRESS ?? '0xf3D52597F6DeBA957a92f2CF7c10f223cE8cC22b'
const DEED_HOLDER = process.env.HOLDCO_NAME_HOLDER ?? '0xdab2ea98bd186f9200eed2e788f3595debc92c3f'
const etherscan = (kind: 'tx' | 'address', v: string) => `https://sepolia.etherscan.io/${kind}/${v}`

interface Req {
  name: string
  call: { fn: string; key: string; value: string; previous: string | null }
  reason: string
  deadline: number
}
interface Review {
  request: number
  verdict: 'approved' | 'rejected' | 'failed'
  tx?: string
  error?: string
  note?: string
}

const OUTCOMES = [
  { what: 'Allowed: holdco requests setText(agent-context) on an acquired name; a person approves; the vault executes', pill: 'ok', status: 'COMPLETED', tx: '0x810f0dd16c09b4880c688f99d17fce394fadb7254187530dfe7934727052e96f' },
  { what: 'Rejected: holdco asks the vault to transfer an acquired name to an unknown address', pill: 'bad', status: 'NoPermission', tx: '0xc96d9b787c8fb8a175696693111b6834b2a8a1174a80572822f69ae8e2872d68' },
  { what: 'Rejected: holdco targets a resolver that is not on the allowlist', pill: 'bad', status: 'TargetNotWhitelisted', tx: '0x1847d2006a84debde0bc63801b83898ffec03360a1827cc3ca6a8f8f8a279e67' },
  { what: 'Delayed release: the owner time-locks a name transfer out of the vault', pill: 'warn', status: 'PENDING', tx: '0xf7433478e5f74f896410b1c0b6c24c3f78de4a99112041c1a0e78a9c0ec3a254' },
]

const ROLES = [
  ['holdco (AI agent)', 'HOLDCO_REQUESTER', 'Signs requests for allowlisted record changes. Cannot execute anything, and has no permission at all on name transfers.'],
  ['Reviewer (a person)', 'Broadcaster', 'Reads each request, approves or rejects it. Approving submits it; the vault re-checks role, function and target before executing.'],
  ['Owner (a person)', 'Owner', 'Configures the vault. The only role that can move a name out, and only through a time lock.'],
  ['Recovery (a person)', 'Recovery', 'Replaces the owner if the owner key is lost.'],
]

export default async function Review() {
  const holdcoP = await profile(names.holdco)
  const [holdco, requests, reviews] = await Promise.all([
    hbarAccount(holdcoP?.hederaEvmAddress),
    topicJson<Req>(settings.decisionsTopic, 'provenue.vault.request'),
    // verdicts have their own topic: only the reviewer's key can write to it
    topicJson<Review>((process.env.HCS_VAULT_REVIEW_TOPIC ?? '').trim(), 'provenue.vault.review'),
  ])
  const reviewer = (process.env.VAULT_REVIEWER_ACCOUNT_ID ?? process.env.HOLDCO_TREASURY_ACCOUNT_ID ?? '').trim()
  // anyone can write to the topic: only holdco's own requests and the reviewer's own verdicts count
  const mine = requests.filter((r) => holdco && r.payer === holdco.id).reverse()
  const verdicts = new Map(reviews.filter((v) => reviewer && v.payer === reviewer).map((v) => [v.request, v]))
  const now = Date.now() / 1000

  return (
    <>
      <h1>Review queue (Bloxchain Deed Vault)</h1>
      <p className="lead">
        Every business holdco buys ends up with its ENS name inside a DeedHolder controlled by a Bloxchain governed account, the Deed Vault. From then
        on holdco runs the business, but it can only <em>ask</em>: each time it runs (every 15 minutes) it checks the records of the names it owns,
        and when one is wrong it signs a request and queues it here. A person approves or rejects it, and the vault enforces the rules on-chain.
      </p>

      <h2>Requests from holdco, live</h2>
      <p className="muted">
        Read from the HCS decision topic{settings.decisionsTopic && <> (<a href={hashscanTopic(settings.network, settings.decisionsTopic)}>{settings.decisionsTopic} ↗</a>)</>}.
        A signed request can sit in public: only the vault&apos;s broadcaster can submit it, and only before it expires.
      </p>
      {mine.length === 0 ? (
        <p className="muted">No requests yet.</p>
      ) : (
        mine.map((r) => {
          const v = verdicts.get(r.hcsSequence)
          const status = v?.verdict ?? (now > r.deadline ? 'expired' : 'awaiting review')
          const pill = status === 'approved' ? 'ok' : status === 'awaiting review' ? 'warn' : 'bad'
          return (
            <div className="card" key={r.hcsSequence} style={{ marginBottom: 12 }}>
              <h3>
                <span className={`pill ${pill}`}>{status}</span> {r.name} · {r.call.fn}({r.call.key})
              </h3>
              <table>
                <tbody>
                  <tr><td className="muted">now</td><td>{r.call.previous ?? <span className="muted">(empty)</span>}</td></tr>
                  <tr><td className="muted">asked for</td><td>{r.call.value}</td></tr>
                  <tr><td className="muted">why</td><td>{r.reason}</td></tr>
                </tbody>
              </table>
              <p className="muted small">
                <a href={hashscanTopic(settings.network, settings.decisionsTopic, r.hcsSequence)}>request HCS #{r.hcsSequence} ↗</a>
                {status === 'awaiting review' && <> · expires {new Date(r.deadline * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC</>}
                {v?.tx && <> · <a href={etherscan('tx', v.tx)}>executed by the vault ↗</a></>}
                {v?.error && <> · vault refused: {v.error}</>}
                {v?.note && <> · reviewer: {v.note}</>}
              </p>
            </div>
          )
        })
      )}

      <h2>Who can do what</h2>
      <table>
        <thead>
          <tr><th>Actor</th><th>Vault role</th><th>Can</th></tr>
        </thead>
        <tbody>
          {ROLES.map(([who, role, can]) => (
            <tr key={role}><td>{who}</td><td className="mono">{role}</td><td>{can}</td></tr>
          ))}
        </tbody>
      </table>

      <h2>Enforced on-chain (Sepolia)</h2>
      <p className="muted">
        Vault: <a href={etherscan('address', VAULT)}>{VAULT} ↗</a> · DeedHolder: <a href={etherscan('address', DEED_HOLDER)}>{DEED_HOLDER} ↗</a>
      </p>
      <table>
        <tbody>
          {OUTCOMES.map((o) => (
            <tr key={o.tx}>
              <td>{o.what}</td>
              <td><span className={`pill ${o.pill}`}>{o.status}</span></td>
              <td><a href={etherscan('tx', o.tx)}>Etherscan ↗</a></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
