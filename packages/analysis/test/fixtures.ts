import type { AccountInfo, Snapshot, Transfer } from '../src/types'

export const DAY = 86_400
export const T0 = 1_780_000_000 // window start
export const USDC = '0.0.456858'

let seq = 0
export function tx(from: string, to: string, usd: number, ts: number, asset = USDC): Transfer {
  seq++
  return {
    txId: `${from}-${Math.floor(ts)}-${String(seq).padStart(9, '0')}`,
    ts,
    from,
    to,
    amount: BigInt(Math.round(usd * 1_000_000)),
    asset,
  }
}

export function acct(id: string, createdTs: number | null, createdBy: string | null, counterparties: string[] = []): AccountInfo {
  return { id, createdTs, createdBy, counterparties }
}

export function manyCounterparties(n = 30): string[] {
  return Array.from({ length: n }, (_, i) => `0.0.${20000 + i}`)
}

export function snapshot(p: Partial<Snapshot> & Pick<Snapshot, 'subject' | 'payments'>): Snapshot {
  return {
    version: 1,
    network: 'hedera:mainnet',
    window: { from: T0, to: T0 + 30 * DAY },
    declaredOwned: [],
    subjectOutbound: [],
    funding: {},
    accounts: {},
    assets: {
      [USDC]: { decimals: 6, usdMicrosPerUnitNum: 1_000_000n, usdMicrosPerUnitDen: 1n },
      // 1 HBAR = 20 cents
      HBAR: { decimals: 8, usdMicrosPerUnitNum: 200_000n, usdMicrosPerUnitDen: 1n },
    },
    takenAt: T0 + 31 * DAY,
    ...p,
  }
}

/** An agent whose "customers" were all created and funded by its owner, plus one real customer. */
export function fakeRevenueFixture(): Snapshot {
  const S = '0.0.5000'
  const OWNER = '0.0.4000'
  const EXCHANGE = '0.0.1500' // old, independent
  const REAL = '0.0.7777'
  const sybils = ['0.0.6001', '0.0.6002', '0.0.6003', '0.0.6004', '0.0.6005']
  const payments: Transfer[] = []
  const funding: Record<string, Transfer[]> = {}
  const accounts: Record<string, AccountInfo> = {
    // The owner created the agent's account and funded it: presumed owner, never declared.
    [S]: acct(S, T0 - 100 * DAY, OWNER, [OWNER]),
    [OWNER]: acct(OWNER, T0 - 400 * DAY, null, [EXCHANGE, S, ...sybils]),
    [EXCHANGE]: acct(EXCHANGE, T0 - 2000 * DAY, null, manyCounterparties()),
    [REAL]: acct(REAL, T0 - 300 * DAY, EXCHANGE, [EXCHANGE, '0.0.8888', '0.0.9999', S]),
  }
  sybils.forEach((id, i) => {
    const created = T0 + i * DAY
    accounts[id] = acct(id, created, OWNER, [OWNER, S])
    funding[id] = [tx(OWNER, id, 50, created)]
    for (let k = 0; k < 4; k++) payments.push(tx(id, S, 5.75, created + 3600 + k * 7200))
  })
  funding[S] = [tx(OWNER, S, 20, T0 - 100 * DAY)]
  funding[OWNER] = [tx(EXCHANGE, OWNER, 1000, T0 - 300 * DAY)]
  funding[REAL] = [tx(EXCHANGE, REAL, 500, T0 - 290 * DAY)]
  payments.push(tx(REAL, S, 10, T0 + 10 * DAY))
  return snapshot({ subject: S, payments, funding, accounts })
}

/** Independent customers funded by an old exchange, each with a life of their own. */
export function realRevenueFixture(): Snapshot {
  const S = '0.0.5100'
  const EXCHANGE = '0.0.1500'
  const payers = ['0.0.7001', '0.0.7002', '0.0.7003', '0.0.7004', '0.0.7005', '0.0.7006']
  const accounts: Record<string, AccountInfo> = {
    // Created by an exchange withdrawal: the exchange is a hub, so it is not presumed to be the owner.
    [S]: acct(S, T0 - 90 * DAY, EXCHANGE, [EXCHANGE]),
    [EXCHANGE]: acct(EXCHANGE, T0 - 2000 * DAY, null, manyCounterparties()),
  }
  const funding: Record<string, Transfer[]> = { [S]: [tx(EXCHANGE, S, 40, T0 - 90 * DAY)] }
  const payments: Transfer[] = []
  payers.forEach((id, i) => {
    accounts[id] = acct(id, T0 - (200 + i * 10) * DAY, EXCHANGE, [EXCHANGE, S, `0.0.80${i}0`, `0.0.81${i}0`])
    funding[id] = [tx(EXCHANGE, id, 300, T0 - (199 + i * 10) * DAY)]
    payments.push(tx(id, S, 0.1 * (i + 1), T0 + i * 3.3 * DAY + i * 977))
    payments.push(tx(id, S, 0.1, T0 + (i + 7) * 1.7 * DAY + i * 311))
  })
  return snapshot({ subject: S, payments, funding, accounts })
}
