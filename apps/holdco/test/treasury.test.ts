import { describe, expect, it } from 'vitest'
import { guardTreasury, ruleBasedTreasury, swapRoom, type TreasuryInputs } from '../src/treasury'

const base: TreasuryInputs = {
  balances: { hbar: 24.5, usdc: 0 },
  prices: { networkUsdPerHbar: 0.0452, poolUsdcPerHbar: 0.043, deviationPct: 4.9, pool: 'test' },
  needs: { usdcReserveTargetUsd: 0.2, reason: 'test' },
  policy: { hbarFloor: 15, maxHbarPerSwap: 5, dailyHbarCap: 10, hbarSwappedLast24h: 0, maxDeviationPct: 10, slippagePct: 2, minHbarPerSwap: 1 },
}
const w = (p: Partial<TreasuryInputs>): TreasuryInputs => ({ ...base, ...p })

describe('treasury rules', () => {
  it('swaps toward the reserve, sized to the deficit', () => {
    const d = ruleBasedTreasury(base)
    expect(d.action).toBe('swap')
    expect(d.hbarIn).toBeCloseTo(4.65, 2) // 0.2 / 0.043
  })
  it('holds when the reserve is met', () => {
    expect(ruleBasedTreasury(w({ balances: { hbar: 24.5, usdc: 0.25 } })).action).toBe('hold')
  })
  it('holds when the pool disagrees with the network rate', () => {
    expect(ruleBasedTreasury(w({ prices: { ...base.prices, poolUsdcPerHbar: 0.0031, deviationPct: 93 } })).action).toBe('hold')
  })
  it('never dips below the HBAR floor or over the daily cap', () => {
    expect(swapRoom(w({ balances: { hbar: 17, usdc: 0 } }))).toBe(2)
    expect(swapRoom(w({ policy: { ...base.policy, hbarSwappedLast24h: 9 } }))).toBe(1)
    expect(ruleBasedTreasury(w({ balances: { hbar: 15.5, usdc: 0 } })).action).toBe('hold')
  })
  it('the guard overrides a model that oversizes or trades into a bad pool', () => {
    const big = guardTreasury({ action: 'swap', hbarIn: 50, rationale: 'x', confidence: 1 }, base)
    expect(big.decision.hbarIn).toBeLessThanOrEqual(5)
    expect(big.overridden).toBe('amount clamped')
    const bad = guardTreasury({ action: 'swap', hbarIn: 2, rationale: 'x', confidence: 1 }, w({ prices: { ...base.prices, deviationPct: 40 } }))
    expect(bad.decision.action).toBe('hold')
    const met = guardTreasury({ action: 'swap', hbarIn: 2, rationale: 'x', confidence: 1 }, w({ balances: { hbar: 24.5, usdc: 1 } }))
    expect(met.decision.action).toBe('hold')
  })
})
