import { describe, expect, it } from 'vitest'
import { priorDecisions, shouldReaudit } from '../src/decisions'

const HOLDCO = '0.0.100'
const msg = (payer: string, listingId: string, action: string, ts: number) => ({
  payer,
  text: JSON.stringify({ type: 'provenue.holdco.decision', listingId, decision: { action }, ts }),
})

describe('priorDecisions', () => {
  it('keeps the latest decision per listing and ignores messages holdco did not pay for', async () => {
    const mirror = {
      topicMessages: async () => [msg(HOLDCO, 'A', 'wait', 10), msg(HOLDCO, 'A', 'reject', 20), msg('0.0.666', 'B', 'reject', 30), { payer: HOLDCO, text: 'not json' }],
    }
    const p = await priorDecisions(mirror, 't', HOLDCO)
    expect(p.get('A')).toEqual({ action: 'reject', ts: 20, methodology: null })
    expect(p.has('B')).toBe(false)
  })
})

describe('shouldReaudit', () => {
  it('audits a new listing, never re-audits a reject, and rate-limits the rest', () => {
    expect(shouldReaudit(undefined, 100, 50)).toBe(true)
    expect(shouldReaudit({ action: 'reject', ts: 0, methodology: 'prr-1.1.0' }, 1e9, 50, 'prr-1.1.0')).toBe(false)
    expect(shouldReaudit({ action: 'bid', ts: 80, methodology: null }, 100, 50)).toBe(false)
    expect(shouldReaudit({ action: 'bid', ts: 40, methodology: null }, 100, 50)).toBe(true)
  })

  it('re-opens a reject once when the Auditor changed its audit method since', () => {
    // logged before versions were recorded (null) or under an older method -> one fresh audit
    expect(shouldReaudit({ action: 'reject', ts: 0, methodology: null }, 10, 50, 'prr-1.1.0')).toBe(true)
    expect(shouldReaudit({ action: 'reject', ts: 0, methodology: 'prr-1.0.0' }, 10, 50, 'prr-1.1.0')).toBe(true)
    // the Auditor does not publish a version: the reject stands
    expect(shouldReaudit({ action: 'reject', ts: 0, methodology: 'prr-1.0.0' }, 10, 50, null)).toBe(false)
  })
})
