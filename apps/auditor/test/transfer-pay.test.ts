import { describe, expect, it } from 'vitest'
import { checkTransfer, memoFor, normalizeTxId, wonClaim } from '../src/transfer-pay'

const NOW = 1_796_480_000
const base = {
  transaction_id: '0.0.555-1796479990-1',
  consensus_timestamp: `${NOW - 10}.000000001`,
  name: 'CRYPTOTRANSFER',
  result: 'SUCCESS',
  memo_base64: Buffer.from(memoFor('0.0.12345')).toString('base64'),
  transfers: [
    { account: '0.0.555', amount: -230_000_000 },
    { account: '0.0.99', amount: 230_000_000 },
  ],
  token_transfers: [],
}
// $0.045 per HBAR -> 2.3 HBAR = $0.1035
const o = { txId: '0.0.555@1796479990.1', payTo: '0.0.99', usdc: '0.0.429274', priceUsdMicros: 100_000n, usdMicrosPerHbar: 45_000n, now: NOW }

describe('normalizeTxId', () => {
  it('accepts both id forms', () => {
    expect(normalizeTxId('0.0.555-1796479990-000000001')).toBe('0.0.555@1796479990.000000001')
    expect(normalizeTxId(' 0.0.555@1796479990.1 ')).toBe('0.0.555@1796479990.1')
    expect(normalizeTxId('hello')).toBeNull()
  })
})

describe('checkTransfer', () => {
  it('accepts an HBAR transfer of the price with the right memo', () => {
    const r = checkTransfer(base as never, o)
    expect(r).toMatchObject({ ok: true, subject: '0.0.12345', payer: '0.0.555', asset: 'HBAR', amount: 230_000_000n })
  })
  it('accepts a USDC transfer of the price', () => {
    const r = checkTransfer({ ...base, transfers: [], token_transfers: [{ token_id: '0.0.429274', account: '0.0.99', amount: 100_000 }] } as never, o)
    expect(r).toMatchObject({ ok: true, asset: '0.0.429274', usdMicros: 100_000n })
  })
  it('tolerates a small HBAR price move but refuses underpayment', () => {
    const slightlyLow = { ...base, transfers: [{ account: '0.0.99', amount: 205_000_000 }] } // $0.0923
    expect(checkTransfer(slightlyLow as never, o).ok).toBe(true)
    const low = { ...base, transfers: [{ account: '0.0.99', amount: 100_000_000 }] } // $0.045
    expect(checkTransfer(low as never, o)).toMatchObject({ ok: false, status: 402 })
  })
  it('refuses a wrong memo, a failed or old transfer, and a payment to someone else', () => {
    expect(checkTransfer({ ...base, memo_base64: Buffer.from('hi').toString('base64') } as never, o)).toMatchObject({ ok: false, status: 400 })
    expect(checkTransfer({ ...base, memo_base64: Buffer.from(memoFor('rm -rf')).toString('base64') } as never, o)).toMatchObject({ ok: false, status: 400 })
    expect(checkTransfer({ ...base, result: 'INSUFFICIENT_PAYER_BALANCE' } as never, o)).toMatchObject({ ok: false })
    expect(checkTransfer({ ...base, consensus_timestamp: `${NOW - 90_000}.0` } as never, o)).toMatchObject({ ok: false, status: 400 })
    expect(checkTransfer({ ...base, transfers: [{ account: '0.0.77', amount: 230_000_000 }] } as never, o)).toMatchObject({ ok: false, status: 402 })
    expect(checkTransfer(null, o)).toMatchObject({ ok: false, status: 404 })
  })
  it('claim lock: first marker wins, later ones lose, a release or an old marker frees it', () => {
    const A = '0.0.99'
    const tx = '0.0.555@1796479990.1'
    const claim = (sequence: number, t: number, payer = A) => ({ sequence, consensusTimestamp: `${t}.0`, payer, text: JSON.stringify({ type: 'provenue.audit.claim', v: 1, txId: tx }) })
    const release = (sequence: number, t: number) => ({ sequence, consensusTimestamp: `${t}.0`, payer: A, text: JSON.stringify({ type: 'provenue.audit.claim-release', v: 1, txId: tx }) })
    const booked = (sequence: number) => ({ sequence, consensusTimestamp: `${NOW}.0`, payer: A, text: JSON.stringify({ type: 'provenue.books.entry', entry: { kind: 'revenue', hederaTxId: tx } }) })
    expect(wonClaim([claim(10, NOW)], tx, 10, A)).toBe(true)
    expect(wonClaim([claim(10, NOW), claim(11, NOW)], tx, 11, A)).toBe(false)
    expect(wonClaim([claim(10, NOW), claim(11, NOW)], tx, 10, A)).toBe(true)
    expect(wonClaim([claim(10, NOW), release(11, NOW), claim(12, NOW)], tx, 12, A)).toBe(true)
    expect(wonClaim([claim(10, NOW - 700), claim(12, NOW)], tx, 12, A)).toBe(true)
    expect(wonClaim([booked(9), claim(12, NOW)], tx, 12, A)).toBe(false)
    expect(wonClaim([claim(10, NOW, '0.0.666'), claim(12, NOW)], tx, 12, A)).toBe(true)
    expect(wonClaim([claim(10, NOW)], tx, 11, A)).toBe(false) // own marker not visible yet
  })
  it('reads ENS names from the memo', () => {
    const r = checkTransfer({ ...base, memo_base64: Buffer.from(memoFor('weather.provenue.eth')).toString('base64') } as never, o)
    expect(r).toMatchObject({ ok: true, subject: 'weather.provenue.eth' })
  })
})
