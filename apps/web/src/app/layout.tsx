import type { Metadata } from 'next'
import { IBM_Plex_Mono, IBM_Plex_Sans, Newsreader } from 'next/font/google'
import Link from 'next/link'
import SmoothScroll from '@/components/SmoothScroll'
import './globals.css'

const serif = Newsreader({ subsets: ['latin'], style: ['normal', 'italic'], variable: '--f-serif', display: 'swap' })
const sans = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--f-sans', display: 'swap' })
const mono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--f-mono', display: 'swap' })

export const metadata: Metadata = {
  title: 'Provenue: revenue has a provenance',
  description: 'A market for AI agent businesses. Every dollar an agent earned is traced to its source before anyone pays for it.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${serif.variable} ${sans.variable} ${mono.variable}`}>
      <body>
        <SmoothScroll />
        <header className="nav">
          <Link href="/" className="brand">
            Provenue<span className="brand-mark" aria-hidden>°</span>
          </Link>
          <nav className="mono">
            <Link href="/audit">Audit</Link>
            <Link href="/market">Market</Link>
            <Link href="/decisions">Decisions</Link>
            <Link href="/ledger">Books</Link>
            <Link href="/review">Review</Link>
          </nav>
          <span className="nav-net mono">hedera testnet · sepolia</span>
        </header>
        <main>{children}</main>
        <footer className="foot">
          <span className="brand">Provenue°</span>
          <span className="small muted">
            Runs on Hedera testnet and Ethereum Sepolia. Everything here is read live from public chain data; nothing is stored by this site.
          </span>
          <a className="small mono" href="https://github.com/avishrakshe/Provenue">source ↗</a>
        </footer>
      </body>
    </html>
  )
}
