'use client'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { type ReactNode, useEffect, useRef, useState } from 'react'

const Scene = dynamic(() => import('./Scene'), { ssr: false })

export interface StoryLive {
  businessName: string
  attestations: number
  methodology: string | null
  decisions: number
  latest: { ensName: string; action: string; rationale: string; model: string; hcs: string } | null
}

interface Chapter {
  rail: string
  kicker: string
  title: ReactNode
  body: ReactNode
  notes?: { term: string; text: string }[]
  live?: ReactNode
}

export default function Story({ live }: { live: StoryLive }) {
  const track = useRef<HTMLElement>(null)
  const pointer = useRef({ x: 0, y: 0 })
  const labels = useRef<Record<string, HTMLDivElement | null>>({})
  const [chapter, setChapter] = useState(0)
  const [reduced, setReduced] = useState(false)
  const [inView, setInView] = useState(true)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(mq.matches)
    const onMove = (e: PointerEvent) => {
      pointer.current.x = (e.clientX / window.innerWidth) * 2 - 1
      pointer.current.y = (e.clientY / window.innerHeight) * 2 - 1
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    const io = new IntersectionObserver(([e]) => setInView(!!e?.isIntersecting), { threshold: 0 })
    if (track.current) io.observe(track.current)
    const reveal = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && e.target.classList.add('in')),
      { rootMargin: '0px 0px -18% 0px' },
    )
    track.current?.querySelectorAll('.chapter-text').forEach((el) => reveal.observe(el))
    return () => {
      window.removeEventListener('pointermove', onMove)
      io.disconnect()
      reveal.disconnect()
    }
  }, [])

  const chapters: Chapter[] = [
    {
      rail: 'Provenance',
      kicker: 'Provenue · a market for AI agent businesses',
      title: (
        <>
          Revenue has <em>a provenance.</em>
        </>
      ),
      body: (
        <>
          AI agents earn money now: other agents pay them per call. An agent that earns is a business, and a business can be sold.
          Before anyone pays for one, Provenue follows every dollar it earned back to where it came from.
        </>
      ),
      live: (
        <div className="hero-cta">
          <Link className="btn" href="/audit">Audit an agent</Link>
          <Link className="btn ghost" href="/market">Open the market</Link>
        </div>
      ),
    },
    {
      rail: 'The problem',
      kicker: 'Fig. 01: what a buyer sees',
      title: <>From outside, fake revenue looks exactly like the real thing.</>,
      body: (
        <>
          Fund fifty wallets, have them pay your agent, list the business. Every receipt is a genuine on-chain payment. The customers
          just aren&apos;t real. A dashboard of payments can&apos;t tell the two apart, and neither can a buyer reading it.
        </>
      ),
      notes: [{ term: 'x402', text: 'Payments over HTTP: the server answers 402 Payment Required, the agent pays on-chain and retries.' }],
    },
    {
      rail: 'The audit',
      kicker: 'Fig. 02: funding ancestry, three hops deep',
      title: <>So we audit the money, not the receipts.</>,
      body: (
        <>
          The Auditor walks each payer&apos;s funding back up the Hedera ledger. Money from independent sources counts. Money that started in
          the seller&apos;s own wallet, went round in a loop, or arrived through a payer created for the occasion does not. Out comes a
          verdict and a score, signed and posted on a public log.
        </>
      ),
      notes: [{ term: 'HCS', text: 'Hedera Consensus Service: a public, ordered, timestamped log anyone can read.' }],
      live: (
        <p className="live-line">
          <span className="dot" /> method {live.methodology ?? '—'} · {live.attestations} audits attested so far
        </p>
      ),
    },
    {
      rail: 'The buyer',
      kicker: 'Fig. 03: an acquirer that reads first',
      title: <>An AI buyer that won&apos;t pay for what it can&apos;t verify.</>,
      body: (
        <>
          holdco buys audits like any other customer, values a business on verified revenue only, and proposes a move. A fixed rule set and
          a spending policy can overrule the model, and the decision, with its reasons, is written to the log before any money moves.
        </>
      ),
      live: live.latest ? (
        <figure className="quote">
          <blockquote>{live.latest.rationale}</blockquote>
          <figcaption>
            <span className={`pill ${live.latest.action === 'reject' ? 'bad' : 'ok'}`}>{live.latest.action}</span> {live.latest.ensName} ·{' '}
            <a href={live.latest.hcs}>latest of {live.decisions} decisions ↗</a>
          </figcaption>
        </figure>
      ) : null,
    },
    {
      rail: 'Custody',
      kicker: 'Fig. 04: the earn-out',
      title: <>The sale runs through the name customers already pay.</>,
      body: (
        <>
          The business&apos;s ENS name goes into custody and its payment address points at an escrow. For the earn-out window, customers
          keep paying the same name and the money collects where it can be checked. The seller keeps running the business, but can&apos;t
          redirect a cent.
        </>
      ),
      notes: [
        { term: 'ENS', text: 'Names like audit.provenue.eth. An agent’s endpoints and payment addresses are records on its name.' },
        { term: 'Earn-out', text: 'The buyer deposits the ask up front; what the seller keeps depends on revenue during the window.' },
      ],
    },
    {
      rail: 'Settlement',
      kicker: 'Fig. 05: the price, by formula',
      title: (
        <>
          price = min(ask, <span className="nowrap">multiple × verified</span>)
        </>
      ),
      body: (
        <>
          When the window closes, the Auditor writes the verified revenue into the escrow and a call scheduled on Hedera at deposit time
          settles it. Nobody has to press a button, and nobody can stop it.
        </>
      ),
      live: (
        <table className="worked">
          <tbody>
            <tr><td>ask</td><td className="num">20.0 ℏ</td></tr>
            <tr><td>multiple × verified</td><td className="num">12 × 1.2 ℏ = 14.4 ℏ</td></tr>
            <tr className="sum"><td>seller is paid</td><td className="num">14.4 ℏ</td></tr>
            <tr><td>buyer gets back</td><td className="num">5.6 ℏ</td></tr>
          </tbody>
          <caption>a worked example</caption>
        </table>
      ),
    },
    {
      rail: 'Handover',
      kicker: 'Fig. 06: the name changes hands',
      title: <>Then, and only then, the name moves.</>,
      body: (
        <>
          A relayer reads the escrow&apos;s final state on Hedera and releases the name on Ethereum: into the buyer&apos;s governed vault if the
          sale settled, back to the seller if it didn&apos;t. Each step is logged before and after, so anyone can check its work.
        </>
      ),
      live: (
        <div className="hero-cta">
          <a className="btn ghost" href="#live">See it running ↓</a>
        </div>
      ),
    },
  ]

  return (
    <>
      <section className="story" ref={track} aria-label="How Provenue works">
        <div className="story-stage" aria-hidden>
          <Scene track={track} pointer={pointer} onChapter={setChapter} labels={labels} reduced={reduced} />
          <div className="fig-labels">
            {[
              ['name', live.businessName, 'cobalt'],
              ['seller', "seller's own wallet", 'flag'],
              ['roots', 'independent sources', 'real'],
              ['holdco', 'holdco reads the audit', 'cobalt'],
              ['tape', 'decision logged, then money moves', ''],
              ['custody', 'name in custody · payments land in escrow', 'cobalt'],
              ['window', 'earn-out window', ''],
              ['price', 'price → seller', 'real'],
              ['refund', 'the rest → back to buyer', 'cobalt'],
              ['vault', "buyer's governed vault", ''],
            ].map(([key, text, tone]) => (
              <div key={key} ref={(el) => void (labels.current[key!] = el)} className={`fig-label ${tone}`} style={{ opacity: 0 }}>
                {text}
              </div>
            ))}
          </div>
          <div className="fig-caption mono">
            Fig. {String(chapter).padStart(2, '0')} · illustration: one business, its customers, and where their money came from
          </div>
        </div>
        <div className="story-chapters">
          {chapters.map((c, i) => (
            <article key={c.rail} className={`chapter ${i === 0 ? 'chapter-hero' : ''}`}>
              <div className="chapter-text">
                <p className="kicker mono">
                  <span className="sec">§{String(i).padStart(2, '0')}</span> {c.kicker}
                </p>
                {i === 0 ? <h1>{c.title}</h1> : <h2>{c.title}</h2>}
                <p className="body">{c.body}</p>
                {c.live}
                {c.notes && (
                  <dl className="margin-notes">
                    {c.notes.map((n) => (
                      <div key={n.term}>
                        <dt className="mono">{n.term}</dt>
                        <dd>{n.text}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>
      <nav className={`story-rail mono ${inView ? '' : 'hidden'}`} aria-label="Chapters">
        {chapters.map((c, i) => (
          <span key={c.rail} className={i === chapter ? 'on' : i < chapter ? 'past' : ''}>
            <i>{String(i).padStart(2, '0')}</i> {c.rail}
          </span>
        ))}
      </nav>
    </>
  )
}
