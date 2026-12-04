import { describe, expect, it } from 'vitest'
import { analyze, DEFAULT_CONFIG, fromJson, relatedSet, toJson, toUsdMicros } from '../src'
import type { Snapshot } from '../src/types'
import { acct, DAY, fakeRevenueFixture, realRevenueFixture, snapshot, T0, tx, USDC } from './fixtures'

describe('analyze: self-funded agent', () => {
  const s = fakeRevenueFixture()
  const r = analyze(s)

  it('flags every sybil payer as SELF_FUNDED and CREATED_BY_RELATED', () => {
    const sybils = r.payers.filter((p) => p.payer.startsWith('0.0.600'))
    expect(sybils).toHaveLength(5)
    for (const p of sybils) {
      const codes = p.flags.map((f) => f.code)
      expect(codes).toContain('SELF_FUNDED')
      expect(codes).toContain('CREATED_BY_RELATED')
      expect(codes).toContain('FRESH_SINGLE_PURPOSE')
      expect(p.verified).toBe(false)
    }
  })

  it('keeps the one independent customer', () => {
    const real = r.payers.find((p) => p.payer === '0.0.7777')!
    expect(real.flags).toEqual([])
    expect(real.verified).toBe(true)
  })

  it('reports verified external revenue and a FAKE verdict', () => {
    expect(r.totalRevenueUsdMicros).toBe(125_000_000n) // 20 x 5.75 + 10
    expect(r.verifiedExternalRevenueUsdMicros).toBe(10_000_000n)
    expect(r.verifiedShareBps).toBe(800) // 8%
    expect(r.verdict).toBe('FAKE')
    expect(r.authenticityScore).toBeLessThan(40)
  })

  it('presumes the creator of the agent account is its owner and penalises it as undeclared', () => {
    expect(r.relatedSet).toContain('0.0.4000')
    expect(r.undeclaredRelated).toEqual(expect.arrayContaining(['0.0.4000', '0.0.6001']))
    expect(r.relatedSet).not.toContain('0.0.1500') // the exchange is a hub
  })

  it('declaring the owner (ENSIP-28) removes the undeclared penalty but not the exclusion', () => {
    const declared = analyze({ ...s, declaredOwned: ['0.0.4000'] })
    expect(declared.undeclaredRelated).not.toContain('0.0.4000')
    expect(declared.verifiedExternalRevenueUsdMicros).toBe(r.verifiedExternalRevenueUsdMicros)
  })
})

describe('analyze: independent customers', () => {
  it('scores REAL with all revenue verified', () => {
    const r = analyze(realRevenueFixture())
    expect(r.verifiedShareBps).toBe(10_000)
    expect(r.verdict).toBe('REAL')
    expect(r.authenticityScore).toBeGreaterThanOrEqual(90)
    expect(r.payers.every((p) => p.flags.length === 0)).toBe(true)
  })
})

describe('individual flags', () => {
  const S = '0.0.100100'
  const OLD = T0 - 500 * DAY

  it('SELF_FUNDED through a 3-hop chain from the subject, marked UNDECLARED_RELATED', () => {
    const s = snapshot({
      subject: S,
      payments: [tx('0.0.300303', S, 20, T0 + DAY)],
      subjectOutbound: [tx(S, '0.0.300301', 25, T0 - 60 * DAY)],
      funding: {
        '0.0.300301': [tx(S, '0.0.300301', 25, T0 - 60 * DAY)],
        '0.0.300302': [tx('0.0.300301', '0.0.300302', 24, T0 - 59 * DAY)],
        '0.0.300303': [tx('0.0.300302', '0.0.300303', 23, T0 - 58 * DAY)],
      },
      accounts: {
        '0.0.300301': acct('0.0.300301', OLD, null, ['x', 'y']),
        '0.0.300302': acct('0.0.300302', OLD, null, ['x', 'y']),
        '0.0.300303': acct('0.0.300303', OLD, null, ['0.0.900900', '0.0.901901']),
      },
    })
    const r = analyze(s)
    const codes = r.payers[0]!.flags.map((f) => f.code)
    expect(codes).toContain('SELF_FUNDED')
    expect(codes).toContain('UNDECLARED_RELATED')
    // 0.0.301 was originally funded by the subject, so it and its descendants are related and undeclared
    expect(r.undeclaredRelated).toEqual(['0.0.300301', '0.0.300302', '0.0.300303'])
    expect(r.verdict).toBe('FAKE')
  })

  it('ROUND_TRIP: subject pays X, X pays the subject back within the window', () => {
    const X = '0.0.400400'
    const s = snapshot({
      subject: S,
      payments: [tx(X, S, 9, T0 + 2 * DAY)],
      subjectOutbound: [tx(S, X, 10, T0 + DAY)],
      funding: { [X]: [tx('0.0.1500', X, 100, OLD)] },
      accounts: { [X]: acct(X, OLD, '0.0.1500', ['0.0.1500', 'a', 'b']), '0.0.1500': acct('0.0.1500', OLD - DAY, null) },
    })
    const f = analyze(s).payers[0]!
    expect(f.flags.map((x) => x.code)).toContain('ROUND_TRIP')
    expect(f.verified).toBe(false)
  })

  it('does not call a small subject purchase from a vendor a round trip', () => {
    const X = '0.0.400400'
    const s = snapshot({
      subject: S,
      payments: [tx(X, S, 9, T0 + 2 * DAY)],
      subjectOutbound: [tx(S, X, 1, T0 + DAY)],
      funding: { [X]: [tx('0.0.1500', X, 100, OLD)] },
      accounts: { [X]: acct(X, OLD, '0.0.1500', ['0.0.1500', 'a', 'b']), '0.0.1500': acct('0.0.1500', OLD - DAY, null) },
    })
    expect(analyze(s).payers[0]!.flags.map((x) => x.code)).not.toContain('ROUND_TRIP')
  })

  it('COMMON_FUNDER: three payers funded by one freshly created unrelated account', () => {
    const F = '0.0.555555'
    const payers = ['0.0.561561', '0.0.562562', '0.0.563563']
    const s = snapshot({
      subject: S,
      payments: payers.map((p, i) => tx(p, S, 3, T0 + (i + 1) * DAY)),
      funding: Object.fromEntries(payers.map((p) => [p, [tx(F, p, 5, T0 - 10 * DAY)]])),
      accounts: {
        [F]: acct(F, T0 - 12 * DAY, null),
        ...Object.fromEntries(payers.map((p) => [p, acct(p, OLD, null, ['a', 'b', 'c'])])),
      },
    })
    const r = analyze(s)
    expect(r.payers.every((p) => p.flags.some((f) => f.code === 'COMMON_FUNDER'))).toBe(true)
    expect(r.verifiedExternalRevenueUsdMicros).toBe(0n)
  })

  it('COMMON_FUNDER ignores an old funder (an exchange paying out to many customers)', () => {
    const F = '0.0.1500'
    const payers = ['0.0.561561', '0.0.562562', '0.0.563563']
    const s = snapshot({
      subject: S,
      payments: payers.map((p, i) => tx(p, S, 3, T0 + (i + 1) * DAY)),
      funding: Object.fromEntries(payers.map((p) => [p, [tx(F, p, 5, T0 - 10 * DAY)]])),
      accounts: {
        [F]: acct(F, OLD, null),
        ...Object.fromEntries(payers.map((p) => [p, acct(p, OLD, null, ['a', 'b', 'c'])])),
      },
    })
    expect(analyze(s).verifiedShareBps).toBe(10_000)
  })

  it('BOT_CADENCE: identical amounts at a fixed interval', () => {
    const B = '0.0.700700'
    const s = snapshot({
      subject: S,
      payments: Array.from({ length: 8 }, (_, i) => tx(B, S, 0.25, T0 + i * 600)),
      funding: { [B]: [tx('0.0.1500', B, 100, OLD)] },
      accounts: { [B]: acct(B, OLD, '0.0.1500', ['0.0.1500', 'z', 'w']), '0.0.1500': acct('0.0.1500', OLD - DAY, null) },
    })
    expect(analyze(s).payers[0]!.flags.map((f) => f.code)).toEqual(['BOT_CADENCE'])
  })

  it('FRESH_SINGLE_PURPOSE needs both freshness and no other counterparties', () => {
    const P = '0.0.800001'
    const base = {
      subject: S,
      payments: [tx(P, S, 2, T0 + 3600)],
      funding: { [P]: [tx('0.0.1500', P, 3, T0)] },
    }
    const fresh = analyze(snapshot({ ...base, accounts: { [P]: acct(P, T0, '0.0.1500', ['0.0.1500', S]) } }))
    expect(fresh.payers[0]!.flags.map((f) => f.code)).toContain('FRESH_SINGLE_PURPOSE')
    const busy = analyze(
      snapshot({ ...base, accounts: { [P]: acct(P, T0, '0.0.1500', ['0.0.1500', S, '0.0.9001']) } }),
    )
    expect(busy.payers[0]!.flags).toEqual([])
  })
})

describe('properties', () => {
  it('is deterministic and survives a JSON round trip of the snapshot', () => {
    const s = fakeRevenueFixture()
    const again = fromJson<Snapshot>(toJson(s))
    expect(toJson(analyze(again))).toBe(toJson(analyze(s)))
  })

  it('verified revenue never exceeds total and the score stays in [0, 100]', () => {
    for (const s of [fakeRevenueFixture(), realRevenueFixture()]) {
      const r = analyze(s)
      expect(r.verifiedExternalRevenueUsdMicros <= r.totalRevenueUsdMicros).toBe(true)
      expect(r.authenticityScore).toBeGreaterThanOrEqual(0)
      expect(r.authenticityScore).toBeLessThanOrEqual(100)
    }
  })

  it('no payments -> NO_REVENUE', () => {
    const r = analyze(snapshot({ subject: '0.0.1001', payments: [] }))
    expect(r.verdict).toBe('NO_REVENUE')
    expect(r.authenticityScore).toBe(0)
  })

  it('ignores payments outside the window', () => {
    const s = snapshot({ subject: '0.0.1001', payments: [tx('0.0.1002', '0.0.1001', 5, T0 - DAY)] })
    expect(analyze(s).paymentCount).toBe(0)
  })

  it('weights live in config: zeroing a weight changes the score but not verified revenue', () => {
    const s = fakeRevenueFixture()
    const lenient = {
      ...DEFAULT_CONFIG,
      weights: { ...DEFAULT_CONFIG.weights, SELF_FUNDED: 0, CREATED_BY_RELATED: 0, FRESH_SINGLE_PURPOSE: 0 },
      undeclaredPenalty: 0,
    }
    expect(analyze(s, lenient).authenticityScore).toBeGreaterThan(analyze(s).authenticityScore)
    expect(analyze(s, lenient).verifiedExternalRevenueUsdMicros).toBe(analyze(s).verifiedExternalRevenueUsdMicros)
  })

  it('prices HBAR through the snapshot exchange rate', () => {
    const s = snapshot({ subject: '0.0.1001', payments: [] })
    expect(toUsdMicros(250_000_000n, 'HBAR', s.assets)).toBe(500_000n) // 2.5 HBAR x $0.20
    expect(toUsdMicros(1_500_000n, USDC, s.assets)).toBe(1_500_000n)
    expect(toUsdMicros(1n, '0.0.123', s.assets)).toBe(0n)
  })

  it('relatedSet reaches a fixpoint over created-by chains', () => {
    const s = snapshot({
      subject: '0.0.1001',
      payments: [],
      accounts: { '0.0.1002': acct('0.0.1002', T0, '0.0.1001'), '0.0.1003': acct('0.0.1003', T0, '0.0.1002') },
    })
    expect([...relatedSet(s)].sort()).toEqual(['0.0.1001', '0.0.1002', '0.0.1003'])
  })
})
