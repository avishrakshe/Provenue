import Link from 'next/link'
import Story from '@/components/story/Story'
import { ago, attestations, auditorCard, books, hbarAccount, names, profile, settings, topicActivity, topicJson, usd } from '@/lib/data'
import { hashscanTopic } from '@provenue/hedera'

export const revalidate = 30

type Health = 'ok' | 'warn' | 'bad'

export default async function Home() {
  const [{ card, endpoint, error }, auditorP, holdcoP, marketP, market, decisions, relayer] = await Promise.all([
    auditorCard(),
    profile(names.auditor),
    profile(names.holdco),
    profile(names.market),
    topicActivity(settings.marketTopic),
    topicActivity(settings.decisionsTopic),
    topicActivity(settings.relayerTopic),
  ])
  const [b, att, holdcoAcct, auditorAcct, decisionMsgs, listings] = await Promise.all([
    card ? books(card.topics.books, card.name) : null,
    card ? attestations(card.topics.attestations) : [],
    hbarAccount(holdcoP?.hederaEvmAddress),
    hbarAccount(auditorP?.hederaEvmAddress),
    topicJson<{ ensName: string; decision: { action: string; rationale: string }; model: string }>(settings.decisionsTopic, 'provenue.holdco.decision'),
    topicJson<{ ensName: string; asset?: string }>(settings.marketTopic, 'provenue.market.listing'),
  ])
  const latest = decisionMsgs.at(-1)
  const featured = listings.filter((l) => l.asset === 'HBAR').at(-1) ?? listings.at(-1)
  const methodology = (card as { methodology?: string } | null)?.methodology ?? null
  const testPaid = b ? b.rows.filter((r) => r.kind === 'revenue' && r.test).length : 0
  const lastAgentAction = [decisions?.last, relayer?.last].filter(Boolean).sort((x, y) => y!.getTime() - x!.getTime())[0] ?? null
  const net = settings.network.split(':')[1]

  const components: { name: string; role: string; runs: string; health: Health; status: string; link?: { href: string; label: string } }[] = [
    {
      name: 'Auditor',
      role: `Sells revenue audits to anyone, paid per call over x402. Found at ${names.auditor}.`,
      runs: 'Vercel Function, always on',
      health: card ? 'ok' : 'bad',
      status: card ? `online · method ${methodology ?? '?'}` : (error ?? 'unreachable'),
      link: endpoint ? { href: `/agents/${names.auditor}#agent-card`, label: 'agent card' } : undefined,
    },
    {
      name: 'holdco',
      role: 'The AI acquirer: buys audits, values on verified revenue only, decides, deposits, settles.',
      runs: 'Vercel Schedule, every 15 min',
      health: holdcoAcct ? (holdcoAcct.hbar > 10 ? 'ok' : 'warn') : 'bad',
      status: holdcoAcct ? `${holdcoAcct.hbar.toFixed(1)} ℏ · ${decisions?.count ?? 0} decisions, last ${ago(decisions?.last)}` : 'name does not resolve',
      link: { href: '/decisions', label: 'decision log' },
    },
    {
      name: 'Evaluator',
      role: "When an earn-out window ends, audits the escrow's customers and writes verified revenue into it.",
      runs: 'Vercel Schedule, every 15 min',
      health: card ? 'ok' : 'warn',
      status: `${att.length} attestations on HCS`,
      link: card ? { href: `https://hashscan.io/${net}/topic/${card.topics.attestations}`, label: 'attestations' } : undefined,
    },
    {
      name: 'Relayer',
      role: 'Hands the ENS name over on Ethereum once the escrow on Hedera has finished.',
      runs: 'Vercel Schedule, every 15 min',
      health: relayer ? 'ok' : 'warn',
      status: `${relayer?.count ?? 0} actions logged${relayer?.last ? `, last ${ago(relayer.last)}` : ''}`,
      // the site's own view: explains an empty log, and links each release to Etherscan once there is one
      link: { href: '/decisions#relayer', label: 'relayer log' },
    },
    {
      name: 'Market',
      role: `Listings are public log messages; anyone can read or post. Found at ${names.market}.`,
      runs: 'Hedera Consensus Service',
      health: market ? 'ok' : 'bad',
      status: market ? `${market.count} messages, last ${ago(market.last)}` : 'topic unreadable',
      link: { href: '/market', label: 'listings' },
    },
    {
      name: 'Escrows',
      role: 'One contract per sale: holds the deposit, collects payments in the window, settles itself.',
      runs: 'Hedera smart contracts',
      health: 'ok',
      status: `${listings.length} deployed`,
      link: { href: '/market', label: 'escrows' },
    },
    {
      name: 'Custody',
      role: "Holds the business's name during a sale so its payments can't be redirected.",
      runs: 'Ethereum Sepolia · ENSv2',
      health: settings.custody ? 'ok' : 'warn',
      status: settings.custody ? `${settings.custody.slice(0, 8)}…${settings.custody.slice(-4)}` : 'address not configured',
      link: settings.custody ? { href: `https://sepolia.etherscan.io/address/${settings.custody}`, label: 'contract' } : undefined,
    },
    {
      name: 'Names',
      role: 'Every agent is found by its ENS name; endpoints, payment addresses and accounts resolve live.',
      runs: 'Ethereum Sepolia · ENSv2',
      health: auditorP && holdcoP && marketP ? 'ok' : 'warn',
      status: `${[auditorP, holdcoP, marketP].filter(Boolean).length}/3 platform names resolve`,
      link: { href: `/agents/${names.holdco}`, label: 'profiles' },
    },
  ]

  return (
    <>
      <Story
        live={{
          businessName: featured?.ensName ?? `summarize.${settings.root}`,
          attestations: att.length,
          methodology,
          decisions: decisionMsgs.length,
          latest: latest
            ? {
                ensName: latest.ensName,
                action: latest.decision.action,
                rationale: latest.decision.rationale,
                model: latest.model,
                hcs: hashscanTopic(settings.network, settings.decisionsTopic, latest.hcsSequence),
              }
            : null,
        }}
      />

      <section className="sheet" id="live">
        <header className="sheet-head">
          <p className="kicker mono"><span className="sec">§07</span> The system, live</p>
          <h2>Everything above is running now, on public chains.</h2>
          <p className="body">Read from Hedera, Ethereum Sepolia and the agents themselves, refreshed every 30 seconds. Nothing on this page is stored by us.</p>
        </header>
        {error && <p className="note">{error}</p>}

        <div className="ledger-row">
          <div>
            <span className="mono label">audits sold to outside customers</span>
            <span className="figure">{b ? b.pnl.revenueCount : '–'}</span>
            <span className="small muted">{testPaid} more were paid by our own agents; booked as test, not counted</span>
          </div>
          <div>
            <span className="mono label">audits attested</span>
            <span className="figure">{att.length}</span>
            <span className="small muted">method {methodology ?? '–'}</span>
          </div>
          <div>
            <span className="mono label">acquirer decisions</span>
            <span className="figure">{decisions?.count ?? '–'}</span>
            <span className="small muted">last {ago(decisions?.last)}</span>
          </div>
          <div>
            <span className="mono label">agents last acted</span>
            <span className="figure">{ago(lastAgentAction)}</span>
            <span className="small muted">they look every 15 min and write only when something changes</span>
          </div>
        </div>

        <table className="status">
          <thead>
            <tr><th>Part</th><th>What it does</th><th>Where it runs</th><th>Now</th></tr>
          </thead>
          <tbody>
            {components.map((c) => (
              <tr key={c.name}>
                <td><b>{c.name}</b></td>
                <td>{c.role}</td>
                <td className="muted">{c.runs}</td>
                <td>
                  <span className={`pill ${c.health}`}>{c.health === 'ok' ? 'live' : c.health === 'warn' ? 'check' : 'down'}</span>
                  <div className="small muted">{c.status}</div>
                  {c.link && (c.link.href.startsWith('/') ? <Link className="small" href={c.link.href}>{c.link.label} →</Link> : <a className="small" href={c.link.href}>{c.link.label} ↗</a>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="ledger-row funds">
          <div>
            <span className="mono label">holdco treasury</span>
            <span className="figure">{holdcoAcct ? `${holdcoAcct.hbar.toFixed(2)} ℏ` : '–'}</span>
            <span className="small muted mono">{holdcoAcct?.id ?? ''} · pays for audits and deposits</span>
          </div>
          <div>
            <span className="mono label">auditor</span>
            <span className="figure">{auditorAcct ? `${auditorAcct.hbar.toFixed(2)} ℏ` : '–'}</span>
            <span className="small muted mono">{auditorAcct?.id ?? ''} · earns per audit, pays its own data costs</span>
          </div>
          <div>
            <span className="mono label">auditor profit</span>
            <span className="figure">{b ? usd(b.pnl.profitUsdMicros) : '–'}</span>
            <span className="small muted">{b ? <>revenue {usd(b.pnl.revenueUsdMicros)} − cost {usd(b.pnl.costUsdMicros)} · <Link href="/ledger">books →</Link></> : ''}</span>
          </div>
        </div>
      </section>

      <section className="sheet index">
        <p className="kicker mono"><span className="sec">§08</span> Go deeper</p>
        <ol className="index-list">
          <li><Link href="/audit"><span className="mono">A</span> Audit <em>get a quote and buy a revenue audit for any agent</em></Link></li>
          <li><Link href="/market"><span className="mono">B</span> Market <em>businesses for sale, their escrows and earn-out progress</em></Link></li>
          <li><Link href="/decisions"><span className="mono">C</span> Decisions <em>every call holdco made, with its reasoning</em></Link></li>
          <li><Link href="/ledger"><span className="mono">D</span> Books <em>the Auditor&apos;s revenue and costs, row by row</em></Link></li>
          <li><Link href="/review"><span className="mono">E</span> Review <em>how acquired names are governed: holdco requests, a person approves</em></Link></li>
        </ol>
      </section>
    </>
  )
}
