'use client'

import { useState } from 'react'

interface Report {
  report?: {
    result: { verdict: string; authenticityScore: number; verifiedShareBps: number; payerCount: number; totalRevenueUsdMicros: string; verifiedExternalRevenueUsdMicros: string }
    narrative?: { text: string } | null
  }
  hcs?: { hashscan: string }
  payment?: { txId: string; payer: string; asset: string; amount: string }
  error?: string
}

const usd = (micros: string) => `$${(Number(micros) / 1e6).toFixed(4)}`

/** Step 2 of buying on the site: hand the Auditor the transfer's id; it checks the transfer and runs the audit. */
export default function ClaimAudit({ endpoint }: { endpoint: string }) {
  const [txId, setTxId] = useState('')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Report | null>(null)

  async function claim(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setRes(null)
    try {
      const r = await fetch(`${endpoint.replace(/\/$/, '')}/v1/audit/claim`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ txId }),
      })
      setRes((await r.json()) as Report)
    } catch (err) {
      setRes({ error: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const r = res?.report?.result
  return (
    <>
      <form onSubmit={claim} style={{ display: 'flex', gap: 10, margin: '12px 0' }}>
        <input value={txId} onChange={(e) => setTxId(e.target.value)} placeholder="0.0.1234@1796480130.200091029" required style={{ flex: 1 }} />
        <button type="submit" disabled={busy}>{busy ? 'Checking and auditing… (up to a minute)' : 'Get my audit'}</button>
      </form>
      {res?.error && <p className="note">{res.error}</p>}
      {r && (
        <div className="card">
          <h3>
            <span className={`pill ${r.verdict === 'REAL' ? 'ok' : r.verdict === 'FAKE' ? 'bad' : 'warn'}`}>{r.verdict}</span> score {r.authenticityScore}
          </h3>
          <p>
            Verified revenue from independent customers: {usd(r.verifiedExternalRevenueUsdMicros)} of {usd(r.totalRevenueUsdMicros)} ({r.verifiedShareBps / 100}%), {r.payerCount} payers.
          </p>
          {res?.report?.narrative && <p>{res.report.narrative.text}</p>}
          <p className="muted small">
            {res?.hcs && <a href={res.hcs.hashscan}>signed report on HCS ↗</a>}
            {res?.payment && <> · paid by {res.payment.payer} in {res.payment.txId}</>}
          </p>
        </div>
      )}
    </>
  )
}
