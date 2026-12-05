import { describe, expect, it } from 'vitest'
import { deedContext, nextDeedAction, readQueue, requestStatus, type VaultReview } from '../src/deeds'
import { metaFromWire, metaToWire } from '@provenue/vault'

const want = { name: 'deed-x.eth', key: 'agent-context', value: deedContext({ holdco: 'holdco.provenue.eth', vault: '0xf3D52597F6DeBA957a92f2CF7c10f223cE8cC22b' }) }
const req = (name = want.name, value = want.value) => ({ name, call: { fn: 'setText' as const, key: want.key, value, previous: null } })

describe('requestStatus', () => {
  const r = { nonce: '5', deadline: 1000 }
  it('a reviewer verdict wins', () => {
    expect(requestStatus(r, { verdict: 'approved' } as VaultReview, 9n, 2000)).toBe('approved')
    expect(requestStatus(r, { verdict: 'rejected' } as VaultReview, 5n, 10)).toBe('rejected')
  })
  it('a vault nonce past the request means it was used elsewhere', () => {
    expect(requestStatus(r, undefined, 6n, 10)).toBe('used')
  })
  it('expires after its deadline, else pending', () => {
    expect(requestStatus(r, undefined, 5n, 1001)).toBe('expired')
    expect(requestStatus(r, undefined, 5n, 999)).toBe('pending')
  })
})

describe('nextDeedAction', () => {
  it('does nothing when the record already says the right thing', () => {
    expect(nextDeedAction(want, want.value, [])).toEqual({ kind: 'in-sync' })
  })
  it('asks when the record is wrong and nothing is open', () => {
    expect(nextDeedAction(want, 'Acquired by holdco. Repriced.', [])).toEqual({ kind: 'request' })
  })
  it('never opens a second request while one waits for review (nonce order)', () => {
    expect(nextDeedAction(want, null, [{ seq: 7, req: req('other.eth', 'x'), status: 'pending' }])).toEqual({ kind: 'waiting', seq: 7 })
  })
  it('respects a rejection of exactly this change', () => {
    expect(nextDeedAction(want, null, [{ seq: 8, req: req(), status: 'rejected' }])).toEqual({ kind: 'declined', seq: 8 })
  })
  it('asks again after an expired or failed request', () => {
    expect(nextDeedAction(want, null, [{ seq: 9, req: req(), status: 'expired' }, { seq: 10, req: req(), status: 'failed' }])).toEqual({ kind: 'request' })
  })
})

describe('readQueue', () => {
  it('only trusts requests paid by holdco and verdicts paid by the reviewer', async () => {
    const m = (sequence: number, payer: string, j: unknown) => ({ sequence, payer, text: JSON.stringify(j) })
    const topics: Record<string, ReturnType<typeof m>[]> = {
      d: [m(1, '0.0.holdco', { type: 'provenue.vault.request', name: 'a.eth' }), m(2, '0.0.attacker', { type: 'provenue.vault.request', name: 'b.eth' })],
      r: [m(1, '0.0.attacker', { type: 'provenue.vault.review', request: 1, verdict: 'approved' }), m(2, '0.0.reviewer', { type: 'provenue.vault.review', request: 1, verdict: 'rejected' })],
    }
    const mirror = { topicMessages: async (t: string) => topics[t] ?? [] }
    const q = await readQueue(mirror, { decisions: 'd', reviews: 'r' }, '0.0.holdco', '0.0.reviewer')
    expect(q.requests.map((r) => r.seq)).toEqual([1])
    expect(q.reviews.get(1)?.verdict).toBe('rejected')
  })
})

describe('signed request wire format', () => {
  it('round-trips bigints exactly', () => {
    const signed = { params: { nonce: 3n, deadline: 1796523996n, chainId: 11155111n }, txRecord: { txId: 12n, params: { value: 0n } }, signature: '0xab' }
    expect(metaFromWire(JSON.parse(JSON.stringify(metaToWire(signed as never))))).toEqual(signed)
  })
})
