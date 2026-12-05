import Link from 'next/link'
import { ago, attestations, auditorCard, books, hbarAccount, names, profile, settings, topicActivity, usd } from '@/lib/data'

export const revalidate = 30

type Health = 'ok' | 'warn' | 'bad'
const Pill = ({ h, children }: { h: Health; children: React.ReactNode }) => <span className={`pill ${h}`}>{children}</span>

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
  const [b, att, holdcoAcct, auditorAcct] = await Promise.all([
    card ? books(card.topics.books, card.name) : null,
    card ? attestations(card.topics.attestations) : [],
    hbarAccount(holdcoP?.hederaEvmAddress),
    hbarAccount(auditorP?.hederaEvmAddress),
  ])
  const verifiedPct =
    att.length > 0
      ? Math.round((100 * att.reduce((s, a) => s + Number(a.verifiedUsdMicros), 0)) / Math.max(1, att.reduce((s, a) => s + Number(a.totalUsdMicros), 0)))
      : null
  const lastAgentAction = [decisions?.last, relayer?.last].filter(Boolean).sort((x, y) => y!.getTime() - x!.getTime())[0] ?? null
  const sepoliaAddr = (a: string) => `https://sepolia.etherscan.io/address/${a}`

  const components: { name: string; role: string; runs: string; health: Health; status: string; link?: { href: string; label: string } }[] = [
    {
      name: 'Auditor',
      role: `Sells Proof-of-Real-Revenue audits to anyone over x402 (paid per call in HBAR or USDC). Resolved from ${names.auditor}.`,
      runs: 'Vercel Function (always on)',
      health: card ? 'ok' : 'bad',
      status: card ? `online · method ${(card as { methodology?: string }).methodology ?? '?'}` : (error ?? 'unreachable'),
      link: endpoint ? { href: `${endpoint.replace(/\/$/, '')}/.well-known/agent.json`, label: 'agent card' } : undefined,
    },
    {
      name: 'holdco',
      role: 'An AI acquirer: buys audits, values businesses on verified revenue only, decides, deposits, settles. Every decision goes to HCS.',
      runs: 'Vercel Schedule, every 15 min',
      health: holdcoAcct ? (holdcoAcct.hbar > 10 ? 'ok' : 'warn') : 'bad',
      status: holdcoAcct ? `${holdcoAcct.hbar.toFixed(1)} ℏ · ${decisions?.count ?? 0} decisions, last ${ago(decisions?.last)}` : 'name does not resolve',
      link: { href: '/decisions', label: 'decision log' },
    },
    {
      name: 'Evaluator',
      role: "The Auditor's job that, when an earn-out window ends, audits the escrow's customers and writes the verified revenue into the escrow.",
      runs: 'Vercel Schedule, every 15 min',
      health: card ? 'ok' : 'warn',
      status: `${att.length} attestations on HCS`,
      link: card ? { href: `https://hashscan.io/${settings.network.split(':')[1]}/topic/${card.topics.attestations}`, label: 'attestations' } : undefined,
    },
    {
      name: 'Relayer',
      role: 'Watches finished escrows on Hedera and hands the ENS name over on Sepolia: to the buyer if the sale settled, back to the seller if not.',
      runs: 'Vercel Schedule, every 15 min',
      health: relayer ? 'ok' : 'warn',
      status: `${relayer?.count ?? 0} actions logged${relayer?.last ? `, last ${ago(relayer.last)}` : ''}`,
      link: relayer ? { href: relayer.hashscan, label: 'relayer log' } : undefined,
    },
    {
      name: 'Market',
      role: `Listings are public HCS messages; anyone can read or post. Resolved from ${names.market}.`,
      runs: 'Hedera Consensus Service',
      health: market ? 'ok' : 'bad',
      status: market ? `${market.count} messages, last ${ago(market.last)}` : 'topic unreadable',
      link: { href: '/market', label: 'listings' },
    },
    {
      name: 'Earn-out escrows',
      role: 'One smart contract per sale. Holds the deposit, collects customer payments during the window, and settles itself on a Hedera scheduled call.',
      runs: 'Hedera smart contracts',
      health: 'ok',
      status: 'see each listing',
      link: { href: '/market', label: 'escrows' },
    },
    {
      name: 'Name custody',
      role: "Holds the business's ENS name during a sale, so its payments stay pointed at the escrow. The seller keeps editing its endpoints.",
      runs: 'Ethereum Sepolia (ENSv2)',
      health: settings.custody ? 'ok' : 'warn',
      status: settings.custody ? `${settings.custody.slice(0, 8)}…${settings.custody.slice(-4)}` : 'address not configured',
      link: settings.custody ? { href: sepoliaAddr(settings.custody), label: 'contract' } : undefined,
    },
    {
      name: 'ENS identities',
      role: 'Every agent and business is found by its ENS name: endpoints, payment addresses and Hedera account all resolve from it, live.',
      runs: 'Ethereum Sepolia (ENSv2)',
      health: auditorP && holdcoP && marketP ? 'ok' : 'warn',
      status: `${[auditorP, holdcoP, marketP].filter(Boolean).length}/3 platform names resolve`,
      link: { href: `/agents/${names.holdco}`, label: 'profiles' },
    },
  ]

  const steps: { who: string; title: string; body: React.ReactNode; where: string }[] = [
    {
      who: 'Seller',
      title: 'Lists the business',
      where: 'HCS + Sepolia',
      body: (
        <>
          Posts an ask, an earn-out window and a price multiple to the market, and moves its ENS name into custody. The name&apos;s
          payment address now points at a fresh escrow, so <b>customers keep paying the same name</b> without noticing a thing.
        </>
      ),
    },
    {
      who: 'holdco',
      title: 'Buys an audit',
      where: 'x402 on Hedera',
      body: (
        <>
          Pays the Auditor per call. The Auditor traces <b>where every customer&apos;s money came from</b>: self-funded wallets, related
          parties, round trips, freshly created single-use payers and bots all get flagged. Verdict: REAL, MIXED, FAKE or NO_REVENUE,
          attested on HCS.
        </>
      ),
    },
    {
      who: 'holdco',
      title: 'Decides',
      where: 'HCS',
      body: (
        <>
          An LLM proposes (deposit, wait or reject). A deterministic guard and a spending policy can overrule it, and anything over the
          approval limit needs a human. The decision and its reasoning are <b>written to HCS before any money moves</b>.
        </>
      ),
    },
    {
      who: 'holdco → escrow',
      title: 'Deposits; the earn-out starts',
      where: 'Hedera contract',
      body: <>The deposit is the full ask. For the window (e.g. 30 days), what customers pay the business lands in the escrow, where it can be checked.</>,
    },
    {
      who: 'Evaluator',
      title: 'Attests real revenue',
      where: 'Hedera contract',
      body: <>When the window ends, the Auditor audits the escrow&apos;s own customers and writes the <b>verified</b> revenue into the escrow.</>,
    },
    {
      who: 'Hedera Schedule Service',
      title: 'Settles itself',
      where: 'Hedera',
      body: (
        <>
          A call scheduled at deposit time finalizes the escrow: the seller gets <b>min(ask, multiple × verified revenue)</b> and the buyer
          gets the rest back. Nobody, including us, can stop or delay it.
        </>
      ),
    },
    {
      who: 'Relayer',
      title: 'Hands over the name',
      where: 'Hedera → Sepolia',
      body: <>Reads the final event and releases the ENS name: into the buyer&apos;s governed deed vault if the sale settled, back to the seller if it was refunded.</>,
    },
  ]

  return (
    <>
      <section className="hero">
        <p className="muted mono">{names.auditor} · {names.holdco} · {names.market}</p>
        <h1>Buy and sell AI agent businesses, and pay only for revenue that&apos;s real.</h1>
        <p className="lead">
          AI agents now earn money: other agents pay them per call over x402. An earning agent is a business, and a business can be sold.
          But agent revenue is easy to fake (fund a few wallets, pay yourself), and an agent found by its name can be redirected the moment
          a deal closes. Provenue fixes both: it <b>audits where every customer&apos;s money came from</b>, and it <b>escrows the sale
          through the business&apos;s own ENS name</b>, so the price is settled against revenue an independent auditor verified.
        </p>
        <div className="cta">
          <Link className="btn" href="/audit">Audit an agent</Link>
          <Link className="btn ghost" href="/market">See the market</Link>
          <a className="btn ghost" href="#how">How a sale works</a>
        </div>
      </section>

      <h2>Right now</h2>
      {error && <p className="note">{error}</p>}
      <div className="grid">
        <div className="card">
          <h3>Audits sold to outside customers</h3>
          <div className="stat">{b ? b.pnl.revenueCount : '–'}</div>
          <div className="muted">
            {b ? `${b.pnl.customers} paying customers · plus ${b.rows.filter((r) => r.kind === 'revenue' && r.test).length} paid by our own agents, booked as TEST and not counted` : ''}
          </div>
        </div>
        <div className="card">
          <h3>Revenue verified as real</h3>
          <div className="stat">{verifiedPct === null ? '–' : `${verifiedPct}%`}</div>
          <div className="muted">across {att.length} attested audits</div>
        </div>
        <div className="card">
          <h3>Acquirer decisions</h3>
          <div className="stat">{decisions?.count ?? '–'}</div>
          <div className="muted">last {ago(decisions?.last)}, all public on HCS</div>
        </div>
        <div className="card">
          <h3>Agents last acted</h3>
          <div className="stat">{ago(lastAgentAction)}</div>
          <div className="muted">they check every 15 minutes and only write when something changes</div>
        </div>
      </div>

      <h2 id="how">How a sale works</h2>
      <p className="muted">Seven steps, three networks, no trusted middleman for the money. Each step leaves a public record you can check.</p>
      <ol className="steps">
        {steps.map((s, i) => (
          <li key={s.title}>
            <div className="num">{i + 1}</div>
            <div>
              <div className="who"><span className="mono">{s.who}</span> · <span className="muted">{s.where}</span></div>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </div>
          </li>
        ))}
      </ol>

      <h2>What&apos;s running</h2>
      <p className="muted">Checked live from the chains and the services every 30 seconds.</p>
      <table className="status">
        <thead>
          <tr><th>Component</th><th>What it does</th><th>Runs on</th><th>Status</th></tr>
        </thead>
        <tbody>
          {components.map((c) => (
            <tr key={c.name}>
              <td><b>{c.name}</b></td>
              <td className="muted">{c.role}</td>
              <td className="muted">{c.runs}</td>
              <td>
                <Pill h={c.health}>{c.health === 'ok' ? 'live' : c.health === 'warn' ? 'check' : 'down'}</Pill>
                <div className="muted small">{c.status}</div>
                {c.link && (c.link.href.startsWith('/') ? <Link className="small" href={c.link.href}>{c.link.label} →</Link> : <a className="small" href={c.link.href}>{c.link.label} ↗</a>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Funds the agents run on</h2>
      <div className="grid">
        <div className="card">
          <h3>holdco treasury</h3>
          <div className="stat">{holdcoAcct ? `${holdcoAcct.hbar.toFixed(2)} ℏ` : '–'}</div>
          <div className="muted mono">{holdcoAcct?.id ?? ''} · pays for audits and deposits</div>
        </div>
        <div className="card">
          <h3>Auditor</h3>
          <div className="stat">{auditorAcct ? `${auditorAcct.hbar.toFixed(2)} ℏ` : '–'}</div>
          <div className="muted mono">{auditorAcct?.id ?? ''} · earns from audits, pays its own data costs</div>
        </div>
        <div className="card">
          <h3>Auditor books</h3>
          <div className="stat">{b ? usd(b.pnl.profitUsdMicros) : '–'}</div>
          <div className="muted">{b ? <>profit: revenue {usd(b.pnl.revenueUsdMicros)} − cost {usd(b.pnl.costUsdMicros)} · <Link href="/ledger">books →</Link></> : ''}</div>
        </div>
      </div>

      <h2>Words you&apos;ll see</h2>
      <dl className="glossary">
        <dt>x402</dt><dd>An HTTP standard for paying per request: the server answers 402 Payment Required, the agent pays on-chain and retries. This is how agents earn.</dd>
        <dt>Proof-of-Real-Revenue</dt><dd>The Auditor&apos;s method: follow each customer&apos;s money back to where it came from, and count only payments from independent customers.</dd>
        <dt>Earn-out</dt><dd>The buyer deposits the ask up front, but the seller is paid on revenue that keeps arriving (and is verified) during a set window.</dd>
        <dt>HCS</dt><dd>Hedera Consensus Service: a public, ordered, timestamped log. Listings, audits, decisions and relayer actions all go here.</dd>
        <dt>ENS</dt><dd>Ethereum Name Service. Each agent is a name like <span className="mono">{names.auditor}</span>; its endpoints and payment addresses are records on that name.</dd>
        <dt>Custody</dt><dd>During a sale the name sits in a contract, so nobody can repoint its payments; record-level permissions let the seller keep running the business.</dd>
      </dl>

      <h2>Explore</h2>
      <div className="grid">
        <Link className="card link" href="/audit"><h3>Audit →</h3><p className="muted">Get a quote and buy a revenue audit for any agent.</p></Link>
        <Link className="card link" href="/market"><h3>Market →</h3><p className="muted">Businesses for sale, their escrows and earn-out progress.</p></Link>
        <Link className="card link" href="/decisions"><h3>Decisions →</h3><p className="muted">Every call holdco made, with its reasoning and inputs hash.</p></Link>
        <Link className="card link" href="/ledger"><h3>Books →</h3><p className="muted">The Auditor&apos;s revenue and costs, row by row on HCS.</p></Link>
        <Link className="card link" href="/review"><h3>Review →</h3><p className="muted">How acquired names are governed: holdco can only request, a person approves.</p></Link>
      </div>
    </>
  )
}
