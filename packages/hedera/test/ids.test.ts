import { describe, expect, it } from 'vitest'
import { hashscanTx, MirrorClient, toMirrorTxId, toSdkTxId } from '../src'

describe('tx ids', () => {
  it('converts between SDK and mirror forms', () => {
    expect(toMirrorTxId('0.0.123@1700000000.1')).toBe('0.0.123-1700000000-000000001')
    expect(toSdkTxId('0.0.123-1700000000-000000001')).toBe('0.0.123@1700000000.000000001')
    expect(hashscanTx('hedera:mainnet', '0.0.1-2-3')).toBe('https://hashscan.io/mainnet/transaction/0.0.1@2.3')
  })
})

describe('topic message reassembly', () => {
  it('joins chunks of one message in order', async () => {
    const b = (s: string) => Buffer.from(s).toString('base64')
    const iti = { account_id: '0.0.9', transaction_valid_start: '1.0' }
    const fake = (async () =>
      new Response(
        JSON.stringify({
          messages: [
            { consensus_timestamp: '1.1', sequence_number: 5, message: b('{"a":'), payer_account_id: '0.0.9', chunk_info: { initial_transaction_id: iti, number: 1, total: 2 } },
            { consensus_timestamp: '1.2', sequence_number: 6, message: b('1}'), payer_account_id: '0.0.9', chunk_info: { initial_transaction_id: iti, number: 2, total: 2 } },
            { consensus_timestamp: '1.3', sequence_number: 7, message: b('solo'), payer_account_id: '0.0.9', chunk_info: null },
          ],
          links: { next: null },
        }),
      )) as unknown as typeof fetch
    const m = new MirrorClient('hedera:testnet', 'http://x', fake)
    const msgs = await m.topicMessages('0.0.1')
    expect(msgs.map((x) => [x.sequence, x.text])).toEqual([
      [5, '{"a":1}'],
      [7, 'solo'],
    ])
  })
})
