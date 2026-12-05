import { describe, expect, it } from 'vitest'
import { type DecisionInputs, guard, valuation } from '../src/decide'

const base: DecisionInputs = {
  listing: { listingId: 'L1', ensName: 'weather.provenue.eth', askUsd: 60, asset: 'USDC', windowDays: 7, multiple: 12, stale: false, escrowStatus: 'LISTED' },
  audit: { verdict: 'REAL', score: 88, totalUsd: 5.2, verifiedUsd: 5, verifiedSharePct: 96, payers: 9, topPayerSharePct: 20, flagged: [], hcs: 'x' },
  valuation: valuation(5, 30, 12),
  treasury: { usdcAvailable: 500, hbarAvailable: 0 },
  policy: { perDealCapUsd: 200, approvalThresholdUsd: 25, minScore: 60 },
}
const d = (action: 'deposit' | 'bid' | 'reject' | 'wait', amountUsd: number) => ({ action, amountUsd, rationale: 'r', confidence: 0.8 })

describe('guard', () => {
  it('lets a sound deposit through', () => {
    expect(guard(d('deposit', 60), base)).toEqual({ decision: d('deposit', 60), overridden: null })
  })
  it('turns any buy into a reject on a FAKE verdict, a STALE listing or a low score', () => {
    expect(guard(d('deposit', 60), { ...base, audit: { ...base.audit, verdict: 'FAKE' } }).decision.action).toBe('reject')
    expect(guard(d('deposit', 60), { ...base, listing: { ...base.listing, stale: true } }).decision.action).toBe('reject')
    expect(guard(d('bid', 10), { ...base, audit: { ...base.audit, score: 30 } }).decision.action).toBe('reject')
  })
  it('clamps the amount to fair price / ask / cap', () => {
    const g = guard(d('bid', 1000), { ...base, listing: { ...base.listing, askUsd: 100 } })
    expect(g.decision.amountUsd).toBe(60)
  })
  it('converts a deposit to a bid when the ask is above fair value', () => {
    const g = guard(d('deposit', 100), { ...base, listing: { ...base.listing, askUsd: 100 } })
    expect(g.decision.action).toBe('bid')
    expect(g.decision.amountUsd).toBe(60)
  })
})

describe('valuation', () => {
  it('values from verified revenue only', () => {
    expect(valuation(5, 30, 12)).toEqual({ monthlyRunRateUsd: 5, fairPriceUsd: 60, paybackMonths: 12 })
    expect(valuation(0, 30, 12).paybackMonths).toBeNull()
  })
})
