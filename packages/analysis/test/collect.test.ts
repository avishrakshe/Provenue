import { describe, expect, it } from 'vitest'
import { collectSnapshot, type MirrorLike, type MirrorTx } from '../src'

const ESCROW = '0.0.9000'
const SELLER = '0.0.5000'
const CUSTOMER = '0.0.7000'
const RELAY = '0.0.1234'

const tx = (id: string, ts: number, from: string, to: string, tinybars: number): MirrorTx => ({
  transaction_id: id,
  consensus_timestamp: `${ts}.000000000`,
  name: 'ETHEREUMTRANSACTION',
  result: 'SUCCESS',
  charged_tx_fee: 0,
  transfers: [
    { account: from, amount: -tinybars },
    { account: to, amount: tinybars },
  ],
})

function fakeMirror(): MirrorLike {
  const deploy = tx(`${RELAY}-1000-000000001`, 1000, SELLER, ESCROW, 500_000_000) // 5 HBAR at creation
  const pay = tx(`${CUSTOMER}-2000-000000001`, 2000, CUSTOMER, ESCROW, 10_000_000)
  const history: Record<string, MirrorTx[]> = { [ESCROW]: [deploy, pay], [SELLER]: [deploy], [CUSTOMER]: [pay] }
  const created: Record<string, string> = { [ESCROW]: '1000.000000000', [SELLER]: '500.000000000', [CUSTOMER]: '600.000000000' }
  return {
    // like the real mirror node: an unbounded ascending query comes back empty (only a `next` link)
    transactions: async (a, o) => (o.order === 'asc' && o.fromTs === undefined ? [] : (history[a] ?? []).filter((t) => Number(t.consensus_timestamp.split('.')[0]) >= (o.fromTs ?? 0))),
    account: async (a) => ({ account: a, created_timestamp: created[a] ?? null }),
    exchangeRate: async () => ({ cent_equivalent: 10, hbar_equivalent: 1 }),
  }
}

describe('collectSnapshot', () => {
  it('does not count value credited in the subject creation transaction (contract deployed with value) as revenue', async () => {
    const s = await collectSnapshot(fakeMirror(), {
      network: 'hedera:testnet',
      subject: ESCROW,
      window: { from: 0, to: 3000 },
      usdTokens: [],
      now: 3000,
    })
    expect(s.payments.map((p) => p.from)).toEqual([CUSTOMER])
    // the creator is still known (presumed owner), it just is not a payer
    expect(s.funding[ESCROW]?.[0]?.from).toBe(SELLER)
  })

  it("reads each payer's history from its creation, so its creator and counterparties are known", async () => {
    const s = await collectSnapshot(fakeMirror(), { network: 'hedera:testnet', subject: ESCROW, window: { from: 0, to: 3000 }, usdTokens: [], now: 3000 })
    expect(s.accounts[CUSTOMER]?.counterparties).toEqual([ESCROW])
    // deployed over JSON-RPC: the relay paid the fee, but the seller signed and paid -> the seller created it
    expect(s.accounts[ESCROW]?.createdBy).toBe(SELLER)
  })
})
