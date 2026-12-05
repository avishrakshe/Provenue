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

  it('buys the decision over x402 when the AI Gateway refuses, and labels who decided', async () => {
    vi.stubEnv('VERCEL_OIDC_TOKEN', 'x')
    const x402 = {
      complete: vi.fn(async (schema: { parse: (v: unknown) => unknown }) => ({
        output: schema.parse({ action: 'wait', amountUsd: 0, rationale: 'thin evidence', confidence: 0.4 }),
        model: 'nvidia/nemotron-3.5-bolt via x402 api.rhizo.reza.dev (paid 0.0.1@1.2)',
      })),
    }
    const r = await decide('anthropic/claude-sonnet-5.5', inputs, x402 as never)
    expect(r.decision.action).toBe('wait')
    expect(r.model).toContain('via x402')
  })

  it('falls back to rules when both the gateway and x402 fail, giving both reasons', async () => {
    vi.stubEnv('VERCEL_OIDC_TOKEN', 'x')
    const x402 = { complete: vi.fn(async () => { throw new Error('x402 api.rhizo.reza.dev: m1 429') }) }
    const r = await decide('anthropic/claude-sonnet-5.5', inputs, x402 as never)
    expect(r.decision.action).toBe('reject')
    expect(r.model).toMatch(/^rule-based \(LLM .* failed: .*; x402 api\.rhizo\.reza\.dev: m1 429\)$/)
  })

  it('extracts the JSON object from a chatty completion', async () => {
    const { extractJson } = await import('../src/llm')
    expect(extractJson('Sure!\n```json\n{"action":"hold","hbarIn":0}\n```')).toEqual({ action: 'hold', hbarIn: 0 })
    expect(() => extractJson('no json here')).toThrow()
  })

  it('uses the rule-based decision when no LLM is configured', async () => {
    vi.stubEnv('VERCEL_OIDC_TOKEN', '')
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    const r = await decide('m', inputs)
    expect(r.model).toBe('rule-based (no LLM key configured)')
  })
})
