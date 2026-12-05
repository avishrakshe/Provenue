import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('ai', () => ({
  generateText: vi.fn(async () => {
    throw new Error('To use free AI Gateway credit, add a credit card\nmore')
  }),
  Output: { object: (x: unknown) => x },
}))

const { decide, valuation } = await import('../src/decide')

const inputs = {
  listing: { listingId: 'L1', ensName: 'summarize.provenue.eth', askUsd: 0.9, asset: 'HBAR' as const, windowDays: 7, multiple: 12, stale: false, escrowStatus: 'LISTED' },
  audit: { verdict: 'NO_REVENUE', score: 0, totalUsd: 0, verifiedUsd: 0, verifiedSharePct: 0, payers: 0, topPayerSharePct: 0, flagged: [], hcs: 'x' },
  valuation: valuation(0, 30, 12),
  treasury: { usdcAvailable: 0, hbarAvailable: 30 },
  policy: { perDealCapUsd: 200, approvalThresholdUsd: 25, minScore: 60 },
}

describe('decide', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('falls back to the rule-based decision when the LLM call fails, and says why', async () => {
    vi.stubEnv('VERCEL_OIDC_TOKEN', 'x')
    const r = await decide('anthropic/claude-sonnet-5.5', inputs)
    expect(r.decision.action).toBe('reject')
    expect(r.model).toBe('rule-based (LLM anthropic/claude-sonnet-5.5 failed: To use free AI Gateway credit, add a credit card)')
  })

  it('uses the rule-based decision when no LLM is configured', async () => {
    vi.stubEnv('VERCEL_OIDC_TOKEN', '')
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    const r = await decide('m', inputs)
    expect(r.model).toBe('rule-based (no LLM key configured)')
  })
})
