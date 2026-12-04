import { describe, expect, it } from 'vitest'
import { parseTs, transfersFromMirrorTx } from '../src'

describe('transfersFromMirrorTx', () => {
  it('drops the x402 facilitator (fee payer) and fee accounts from an HTS payment', () => {
    const t = transfersFromMirrorTx({
      transaction_id: '0.0.10571514-1780000000-000000001',
      consensus_timestamp: '1780000001.123456789',
      name: 'CRYPTOTRANSFER',
      result: 'SUCCESS',
      charged_tx_fee: 120000,
      transfers: [
        { account: '0.0.10571514', amount: -120000 },
        { account: '0.0.3', amount: 6000 },
        { account: '0.0.98', amount: 114000 },
      ],
      token_transfers: [
        { token_id: '0.0.456858', account: '0.0.7001', amount: -100000 },
        { token_id: '0.0.456858', account: '0.0.5100', amount: 100000 },
      ],
    })
    expect(t).toEqual([
      {
        txId: '0.0.10571514-1780000000-000000001',
        ts: 1780000001.123,
        from: '0.0.7001',
        to: '0.0.5100',
        amount: 100000n,
        asset: '0.0.456858',
      },
    ])
  })

  it('handles an HBAR payment where the payer also pays the fee', () => {
    const t = transfersFromMirrorTx({
      transaction_id: '0.0.7001-1780000000-000000001',
      consensus_timestamp: '1780000001.000000000',
      name: 'CRYPTOTRANSFER',
      result: 'SUCCESS',
      charged_tx_fee: 100,
      transfers: [
        { account: '0.0.7001', amount: -50100 },
        { account: '0.0.5100', amount: 50000 },
        { account: '0.0.98', amount: 100 },
      ],
    })
    expect(t).toHaveLength(1)
    expect(t[0]).toMatchObject({ from: '0.0.7001', to: '0.0.5100', amount: 50000n, asset: 'HBAR' })
  })

  it('splits multi-party transfers pro rata and ignores failed transactions', () => {
    const t = transfersFromMirrorTx({
      transaction_id: '0.0.9-1-1',
      consensus_timestamp: '1.0',
      name: 'CRYPTOTRANSFER',
      result: 'SUCCESS',
      token_transfers: [
        { token_id: 'T', account: '0.0.1001', amount: -300 },
        { token_id: 'T', account: '0.0.1002', amount: -100 },
        { token_id: 'T', account: '0.0.2000', amount: 400 },
      ],
    })
    expect(t.map((x) => [x.from, x.amount])).toEqual([
      ['0.0.1001', 300n],
      ['0.0.1002', 100n],
    ])
    expect(
      transfersFromMirrorTx({ transaction_id: 'a-1-1', consensus_timestamp: '1.0', name: 'X', result: 'INSUFFICIENT_PAYER_BALANCE' }),
    ).toEqual([])
  })

  it('parses consensus timestamps to ms precision', () => {
    expect(parseTs('1780000001.987654321')).toBe(1780000001.987)
  })
})
