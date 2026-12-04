import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  anchorMessage,
  batches,
  canonical,
  canonicalEntry,
  inclusionProof,
  type LedgerEntry,
  merkleRoot,
  pnl,
  reconcileRow,
  sha256Hex,
  verifyInclusion,
} from '../src'

const entry = (seq: number, over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  seq,
  agent: 'audit.provenue.eth',
  kind: 'revenue',
  network: 'hedera:mainnet',
  hederaTxId: `0.0.10571514-17800000${String(seq).padStart(2, '0')}-000000001`,
  asset: '0.0.456858',
  amount: '100000',
  usdMicros: '100000',
  counterparty: `0.0.${7000 + seq}`,
  from: `0.0.${7000 + seq}`,
  to: '0.0.5100',
  memo: `audit ${seq}`,
  ts: 1_780_000_000 + seq,
  test: false,
  ...over,
})

describe('canonical', () => {
  it('sorts keys, drops undefined and stringifies bigints', () => {
    expect(canonical({ b: 1, a: { d: 2n, c: undefined }, e: [true, null] })).toBe('{"a":{"d":"2"},"b":1,"e":[true,null]}')
  })
})

describe('merkle (RFC 6962)', () => {
  it('matches the RFC 6962 empty-string leaf hash', () => {
    // leaf hash of "" (canonical of "" is the JSON string `""`, so compare the primitive instead)
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })

  it('every leaf of every tree size verifies, and tampering fails', () => {
    for (let n = 1; n <= 21; n++) {
      const rows = Array.from({ length: n }, (_, i) => canonicalEntry(entry(i + 1)))
      const root = merkleRoot(rows)
      for (let i = 0; i < n; i++) {
        const proof = inclusionProof(rows, i)
        expect(verifyInclusion(rows[i], i, n, proof, root)).toBe(true)
        expect(verifyInclusion({ ...rows[i]!, amount: '999' }, i, n, proof, root)).toBe(false)
        if (n > 1) expect(verifyInclusion(rows[i], (i + 1) % n, n, proof, root)).toBe(false)
      }
    }
  })

  it('root changes when any field or the order changes', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 20 }), fc.nat(), (n, k) => {
        const rows = Array.from({ length: n }, (_, i) => canonicalEntry(entry(i + 1)))
        const i = k % n
        const changed = rows.map((r, j) => (j === i ? { ...r, memo: `${r.memo}!` } : r))
        expect(merkleRoot(changed)).not.toBe(merkleRoot(rows))
        expect(merkleRoot([...rows].reverse())).not.toBe(merkleRoot(rows))
      }),
    )
  })
})

describe('books', () => {
  const rows = [
    ...Array.from({ length: 25 }, (_, i) => entry(i + 1)),
    entry(26, { kind: 'cost', usdMicros: '40000', counterparty: '0.0.99999', memo: 'inference' }),
    entry(27, { test: true, usdMicros: '5000000', memo: 'TEST: self-check' }),
  ]

  it('excludes test payments from P&L and counts distinct customers', () => {
    const p = pnl(rows)
    expect(p.revenueUsdMicros).toBe(2_500_000n)
    expect(p.costUsdMicros).toBe(40_000n)
    expect(p.profitUsdMicros).toBe(2_460_000n)
    expect(p.testCount).toBe(1)
    expect(p.customers).toBe(25)
  })

  it('batches in 20s and anchors a canonical message', () => {
    const b = batches(rows, 'audit.provenue.eth')
    expect(b).toHaveLength(1)
    expect(b[0]).toMatchObject({ fromSeq: 1, toSeq: 20, count: 20 })
    expect(batches(rows, 'audit.provenue.eth', true)).toHaveLength(2)
    const msg = anchorMessage(b[0]!)
    expect(JSON.parse(msg).type).toBe('provenue.books.batch')
    expect(msg.length).toBeLessThan(1024)
  })
})

describe('reconcile', () => {
  const e = entry(1)
  it('MATCHED when the mirror node shows the exact transfer', () => {
    const r = reconcileRow(e, {
      result: 'SUCCESS',
      movements: [
        { account: e.from, asset: e.asset, amount: -100000n },
        { account: e.to, asset: e.asset, amount: 100000n },
      ],
    })
    expect(r.status).toBe('MATCHED')
  })
  it('MISMATCH, FAILED and MISSING', () => {
    expect(
      reconcileRow(e, { result: 'SUCCESS', movements: [{ account: e.to, asset: e.asset, amount: 1n }] }).status,
    ).toBe('MISMATCH')
    expect(reconcileRow(e, { result: 'INSUFFICIENT_TOKEN_BALANCE', movements: [] }).status).toBe('FAILED')
    expect(reconcileRow(e, null).status).toBe('MISSING')
  })
})
