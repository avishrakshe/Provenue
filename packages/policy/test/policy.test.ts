import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { type Action, compilePolicy, evaluate, microsToUsd, usdToMicros } from '../src'

const T = 1_780_000_000
const a = (amountUsd: number, ts = T, counterparty = '0.0.5000', kind: Action['kind'] = 'buy_audit'): Action => ({
  agent: 'holdco',
  kind,
  counterparty,
  amountUsdMicros: usdToMicros(amountUsd),
  ts,
})

const policy = compilePolicy({
  perActionCapUsd: 50,
  dailyCapUsd: 100,
  velocity: [{ windowSec: 60, maxUsd: 20 }],
  allow: ['0.0.5000', '0xAbC0000000000000000000000000000000000001'],
  kinds: ['buy_audit', 'escrow_deposit', 'bid'],
  approvalThresholdUsd: 10,
})
const empty = { paused: false, history: [] }

describe('evaluate', () => {
  it('allows a small allowlisted action', () => {
    expect(evaluate(a(0.1), policy, empty).verdict).toBe('allow')
  })
  it('needs approval above the threshold', () => {
    const d = evaluate(a(15), policy, empty)
    expect(d.verdict).toBe('needs_approval')
    expect(d.reasons).toEqual(['ABOVE_APPROVAL_THRESHOLD'])
  })
  it('denies non-allowlisted counterparties, case-insensitively for EVM', () => {
    expect(evaluate(a(1, T, '0.0.6666'), policy, empty).reasons).toEqual(['COUNTERPARTY_NOT_ALLOWED'])
    expect(evaluate(a(1, T, '0xabc0000000000000000000000000000000000001'), policy, empty).verdict).toBe('allow')
  })
  it('denies kinds outside the policy', () => {
    expect(evaluate(a(1, T, '0.0.5000', 'swap'), policy, empty).reasons).toEqual(['KIND_NOT_ALLOWED'])
  })
  it('enforces per-action, daily and velocity caps in that order', () => {
    expect(evaluate(a(60), policy, empty).reasons).toEqual(['PER_ACTION_CAP'])
    const day = { paused: false, history: [a(45, T - 3600), a(45, T - 1800)] }
    expect(evaluate(a(15), policy, day).reasons).toEqual(['DAILY_CAP'])
    const burst = { paused: false, history: [a(9, T - 10), a(9, T - 5)] }
    expect(evaluate(a(5), policy, burst).reasons).toEqual(['VELOCITY'])
    expect(evaluate(a(5, T + 120), policy, burst).verdict).toBe('allow')
  })
  it('denies everything while paused', () => {
    expect(evaluate(a(0.01), policy, { paused: true, history: [] }).reasons).toEqual(['AGENT_PAUSED'])
  })
  it('formats micros as dollars', () => {
    expect(microsToUsd(100_000n)).toBe('$0.10')
    expect(microsToUsd(12_345_678n)).toBe('$12.345678')
    expect(microsToUsd(5_000_000n)).toBe('$5')
  })
})

describe('invariants', () => {
  it('an allowed action never breaks a cap, and adding history never loosens a decision', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ usd: fc.integer({ min: 0, max: 40 }), dt: fc.integer({ min: 0, max: 7200 }) }), {
          maxLength: 12,
        }),
        fc.integer({ min: 0, max: 60 }),
        (hist, usd) => {
          const history = hist.map((h) => a(h.usd, T - h.dt))
          const d = evaluate(a(usd), policy, { paused: false, history })
          if (d.verdict !== 'deny') {
            expect(usdToMicros(usd)).toBeLessThanOrEqual(50_000_000n)
            const today = history.filter((h) => h.ts >= Math.floor(T / 86400) * 86400)
            const spent = today.reduce((s, h) => s + h.amountUsdMicros, 0n)
            expect(spent + usdToMicros(usd)).toBeLessThanOrEqual(100_000_000n)
          }
          const tighter = evaluate(a(usd), policy, { paused: false, history: [...history, a(30, T - 1)] })
          if (d.verdict === 'deny') expect(tighter.verdict).toBe('deny')
        },
      ),
    )
  })
})
