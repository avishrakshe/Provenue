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

interface Treasury {
  decision: { action: string; hbarIn: number; rationale: string; confidence: number }
  overridden: string | null
  model: string
  inputsHash: string
  inputs: { prices: { networkUsdPerHbar: number; poolUsdcPerHbar: number; deviationPct: number; pool: string } }
}
interface TreasuryExec {
  status: string
  hbarIn: number
  usdcOut?: number
  minOut?: number
  tx?: string
  error?: string
  decisionHcs: string
}

/**
 * Which model decided, in plain words. The exact string stays on HCS (and in the tooltip); entries from
 * before holdco paid for its own LLM say why the fixed rules decided alone.
 */
function modelLabel(m: string): string {
  const x402 = /^(.+?) via x402 ([^ ]+)/.exec(m)
  if (x402) return `LLM ${x402[1]}, paid per call over x402 (${x402[2]})`
  if (m.startsWith('rule-based (reserve met')) return 'fixed rules (nothing to decide: reserve already met)'
  if (m.startsWith('rule-based')) return 'fixed rules only: no LLM was reachable when this was decided'
  if (m === 'deterministic') return 'fixed rules (settlement is not a judgment call)'
  return `LLM ${m}`
}

export default async function Decisions() {
  const [decisions, relays, treasury, execs] = await Promise.all([
    topicJson<Decision>(settings.decisionsTopic, 'provenue.holdco.decision'),
    topicJson<Relay>(settings.relayerTopic, 'provenue.relayer'),
    topicJson<Treasury>(settings.decisionsTopic, 'provenue.holdco.treasury'),
    topicJson<TreasuryExec>(settings.decisionsTopic, 'provenue.holdco.treasury.execution'),
  ])
  const execFor = (seq: number) => execs.find((x) => x.decisionHcs.endsWith(`/message/${seq}`))
  return (
    <>
      <h1>Holdco decision log</h1>
      <p className="lead">
        Every decision holdco makes is written to HCS{settings.decisionsTopic && (<> (<a href={hashscanTopic(settings.network, settings.decisionsTopic)}>{settings.decisionsTopic} ↗</a>)</>)}
        {' '}before or with its action. Each entry holds a hash of the inputs, the model&apos;s rationale, the deterministic guard&apos;s override and the policy verdict.
      </p>
      {decisions.length > 0 && decisions.every((d) => d.decision.action === 'reject') && (
        <p className="note">
          Every listing so far was rejected, and that is the system working. The demo businesses were paid only by our own test wallets, so the
          Auditor finds no verified outside revenue, and holdco will not pay for revenue it cannot verify. A reject stands until the Auditor
          changes its audit method; a listing with real outside customers would be audited, valued and bid on.
        </p>
      )}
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
            <span title={d.model}>{modelLabel(d.model)}</span> · inputs <code>{d.inputsHash.slice(0, 14)}…</code> ·{' '}
            <a href={hashscanTopic(settings.network, settings.decisionsTopic, d.hcsSequence)}>HCS #{d.hcsSequence} ↗</a>
            {d.auditHcs && <> · <a href={d.auditHcs}>audit ↗</a></>}
          </p>
        </div>
      ))}
      {decisions.length === 0 && <p className="muted">No decisions yet.</p>}
      <h2>Treasury (SaucerSwap on Hedera)</h2>
      <p className="muted">
        holdco keeps a small USDC reserve for USDC-priced audits and escrows and funds it by swapping HBAR. It trades only when the pool price agrees with
        Hedera&apos;s network exchange rate, within per-swap, daily and balance-floor limits. The decision is written here before the swap, the result after.
      </p>
      {[...treasury].reverse().map((t) => {
        const x = execFor(t.hcsSequence)
        return (
          <div className="card" key={t.hcsSequence} style={{ marginBottom: 12 }}>
            <h3>
              <span className={`pill ${t.decision.action === 'swap' ? 'ok' : 'warn'}`}>{t.decision.action}</span>{' '}
              {t.decision.hbarIn} HBAR → USDC · confidence {t.decision.confidence}
            </h3>
            <p>{t.decision.rationale}</p>
            <p className="muted">
              pool {t.inputs.prices.poolUsdcPerHbar.toFixed(5)} vs network ${t.inputs.prices.networkUsdPerHbar.toFixed(5)} ({t.inputs.prices.deviationPct.toFixed(1)}% apart) ·{' '}
              {t.overridden && <>guard: {t.overridden} · </>}
              <span title={t.model}>{modelLabel(t.model)}</span> · <a href={hashscanTopic(settings.network, settings.decisionsTopic, t.hcsSequence)}>HCS #{t.hcsSequence} ↗</a>
            </p>
            {x && (
              <p>
                <span className={`pill ${x.status === 'success' ? 'ok' : 'bad'}`}>{x.status}</span>{' '}
                {x.status === 'success' ? <>received {x.usdcOut} USDC (minimum {x.minOut}) · </> : <>{x.error} · </>}
                {x.tx && <a href={`https://hashscan.io/${settings.network === 'hedera:mainnet' ? 'mainnet' : 'testnet'}/tx/${x.tx}`}>swap tx ↗</a>}
              </p>
            )}
          </div>
        )
      })}
      {treasury.length === 0 && <p className="muted">No treasury actions yet.</p>}
      <h2 id="relayer">Relayer actions (Hedera → Sepolia)</h2>
      <p className="muted">
        When an escrow on Hedera settles, the relayer hands the ENS name to the buyer (or back to the seller) on Sepolia, logging each step to
        HCS{settings.relayerTopic && (<> (<a href={hashscanTopic(settings.network, settings.relayerTopic)}>{settings.relayerTopic} ↗</a>)</>)}. It acts only
        after a sale finishes, so the log stays empty until the first earn-out ends.
      </p>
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
