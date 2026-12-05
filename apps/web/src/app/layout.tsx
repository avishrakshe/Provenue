import type { Metadata } from 'next'
import Link from 'next/link'
import './globals.css'

export const metadata: Metadata = {
  title: 'Provenue: the market for AI agent businesses',
  description: "Pay for revenue that's real. Proof-of-Real-Revenue audits over x402 on Hedera, ENS-routed earn-outs, governed deeds.",
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="nav">
          <Link href="/" className="brand">
            Provenue
          </Link>
          <nav>
            <Link href="/audit">Audit</Link>
            <Link href="/market">Market</Link>
            <Link href="/ledger">Books</Link>
            <Link href="/decisions">Decisions</Link>
            <Link href="/review">Review</Link>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  )
}
