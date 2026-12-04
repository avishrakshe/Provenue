import { canonical } from './canonical'
import { merkleRoot } from './merkle'

export type EntryKind = 'revenue' | 'cost'

/** One row of an agent's books. Every row points at a Hedera transaction. */
export interface LedgerEntry {
  readonly seq: number
  /** Agent ENS name, e.g. `audit.provenue.eth`. */
  readonly agent: string
  readonly kind: EntryKind
  readonly network: 'hedera:mainnet' | 'hedera:testnet'
  /** Mirror-node transaction id (`0.0.x-sss-nnn`). */
  readonly hederaTxId: string
  /** `HBAR` or HTS token id. */
  readonly asset: string
  /** Smallest units, decimal string. */
  readonly amount: string
  /** Valued at booking time. */
  readonly usdMicros: string
  /** The paying account (revenue) or the paid seller (cost). */
  readonly counterparty: string
  readonly from: string
  readonly to: string
  readonly memo: string
  readonly ts: number
  /** Test payments are recorded for transparency but never count toward P&L. */
  readonly test: boolean
}

/** Fields committed to by the Merkle root, in canonical form. */
export function canonicalEntry(e: LedgerEntry): LedgerEntry {
  return {
    seq: e.seq,
    agent: e.agent,
    kind: e.kind,
    network: e.network,
    hederaTxId: e.hederaTxId,
    asset: e.asset,
    amount: e.amount,
    usdMicros: e.usdMicros,
    counterparty: e.counterparty,
    from: e.from,
    to: e.to,
    memo: e.memo,
    ts: e.ts,
    test: e.test,
  }
}

export interface Pnl {
  readonly revenueUsdMicros: bigint
  readonly costUsdMicros: bigint
  readonly profitUsdMicros: bigint
  readonly revenueCount: number
  readonly costCount: number
  readonly testCount: number
  readonly customers: number
}

export function pnl(entries: readonly LedgerEntry[], agent?: string): Pnl {
  let revenue = 0n
  let cost = 0n
  let rc = 0
  let cc = 0
  let tc = 0
  const customers = new Set<string>()
  for (const e of entries) {
    if (agent && e.agent !== agent) continue
    if (e.test) {
      tc++
      continue
    }
    if (e.kind === 'revenue') {
      revenue += BigInt(e.usdMicros)
      rc++
      customers.add(e.counterparty)
    } else {
      cost += BigInt(e.usdMicros)
      cc++
    }
  }
  return {
    revenueUsdMicros: revenue,
    costUsdMicros: cost,
    profitUsdMicros: revenue - cost,
    revenueCount: rc,
    costCount: cc,
    testCount: tc,
    customers: customers.size,
  }
}

export const BATCH_SIZE = 20

export interface Batch {
  readonly agent: string
  readonly index: number
  readonly fromSeq: number
  readonly toSeq: number
  readonly root: string
  readonly count: number
}

/** Splits an agent's entries (sorted by seq) into fixed batches; only full batches are returned unless `includePartial`. */
export function batches(entries: readonly LedgerEntry[], agent: string, includePartial = false): Batch[] {
  const rows = entries.filter((e) => e.agent === agent).sort((a, b) => a.seq - b.seq)
  const out: Batch[] = []
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const slice = rows.slice(i, i + BATCH_SIZE)
    if (slice.length < BATCH_SIZE && !includePartial) break
    out.push({
      agent,
      index: i / BATCH_SIZE,
      fromSeq: slice[0]!.seq,
      toSeq: slice[slice.length - 1]!.seq,
      root: merkleRoot(slice.map(canonicalEntry)),
      count: slice.length,
    })
  }
  return out
}

/** The HCS message that anchors a batch. Kept small (< 1 KB) and canonical. */
export function anchorMessage(b: Batch): string {
  return canonical({ type: 'provenue.books.batch', v: 1, ...b })
}
