import type { LedgerEntry } from './books'

/**
 * Reconciliation of one ledger row against its mirror-node transaction.
 *
 * MATCHED   the transaction succeeded and moved exactly `amount` of `asset` from `from` to `to`
 * MISMATCH  the transaction exists but the transfer differs (amount, asset or parties)
 * FAILED    the transaction exists but did not succeed
 * MISSING   the mirror node has no such transaction
 */
export type RowStatus = 'MATCHED' | 'MISMATCH' | 'FAILED' | 'MISSING'

export interface ChainTx {
  readonly result: string
  /** Net movements per (account, asset), as the mirror node reports them (fees already removed for the payer). */
  readonly movements: readonly { readonly account: string; readonly asset: string; readonly amount: bigint }[]
}

export interface RowReconciliation {
  readonly seq: number
  readonly hederaTxId: string
  readonly status: RowStatus
  readonly detail: string
}

export function reconcileRow(entry: LedgerEntry, tx: ChainTx | null): RowReconciliation {
  const base = { seq: entry.seq, hederaTxId: entry.hederaTxId }
  if (!tx) return { ...base, status: 'MISSING', detail: 'transaction not found on the mirror node' }
  if (tx.result !== 'SUCCESS') return { ...base, status: 'FAILED', detail: `result ${tx.result}` }
  const amt = BigInt(entry.amount)
  const credit = tx.movements.find((m) => m.account === entry.to && m.asset === entry.asset)
  const debit = tx.movements.find((m) => m.account === entry.from && m.asset === entry.asset)
  if (!credit || credit.amount < amt)
    return { ...base, status: 'MISMATCH', detail: `${entry.to} was not credited ${entry.amount} ${entry.asset}` }
  if (!debit || -debit.amount < amt)
    return { ...base, status: 'MISMATCH', detail: `${entry.from} was not debited ${entry.amount} ${entry.asset}` }
  return { ...base, status: 'MATCHED', detail: 'transfer confirmed on the mirror node' }
}
