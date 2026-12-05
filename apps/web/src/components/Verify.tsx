'use client'
import { canonicalEntry, type LedgerEntry, merkleRoot } from '@provenue/ledger'
import { useState } from 'react'

interface Anchor {
  index: number
  fromSeq: number
  toSeq: number
  root: string
  hcsSequence: number
}

/** Recomputes every anchored batch root in the browser from the rows and compares it with the HCS anchor. */
export function Verify({ rows, anchors }: { rows: LedgerEntry[]; anchors: Anchor[] }) {
  const [result, setResult] = useState<{ index: number; ok: boolean; recomputed: string; anchored: string; hcs: number }[] | null>(null)
  return (
    <div className="card">
      <h3>Merkle verify (runs in your browser)</h3>
      <p className="muted">
        Each batch of 20 rows is anchored on HCS as an RFC 6962 Merkle root. This recomputes the roots from the rows above and checks them
        against the anchors.
      </p>
      <button
        type="button"
        disabled={anchors.length === 0}
        onClick={() =>
          setResult(
            anchors.map((a) => {
              const batch = rows.filter((r) => r.seq >= a.fromSeq && r.seq <= a.toSeq).sort((x, y) => x.seq - y.seq)
              const recomputed = batch.length ? merkleRoot(batch.map(canonicalEntry)) : '(no rows)'
              return { index: a.index, ok: recomputed === a.root, recomputed, anchored: a.root, hcs: a.hcsSequence }
            }),
          )
        }
      >
        {anchors.length === 0 ? 'No full batch anchored yet' : `Verify ${anchors.length} batch root(s)`}
      </button>
      {result && (
        <table style={{ marginTop: 12 }}>
          <tbody>
            {result.map((r) => (
              <tr key={r.index}>
                <td>batch {r.index}</td>
                <td><span className={`pill ${r.ok ? 'ok' : 'bad'}`}>{r.ok ? 'MATCH' : 'MISMATCH'}</span></td>
                <td className="mono">{r.recomputed.slice(0, 18)}…</td>
                <td className="muted">HCS #{r.hcs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
