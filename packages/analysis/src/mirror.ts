import { isSystemAccount } from './config'
import type { Transfer } from './types'

/** The subset of a Hedera mirror-node `/api/v1/transactions` row that the audit reads. */
export interface MirrorTx {
  readonly transaction_id: string
  readonly consensus_timestamp: string
  readonly name: string
  readonly result: string
  readonly charged_tx_fee?: number | string
  readonly transfers?: readonly { readonly account: string; readonly amount: number | string }[]
  readonly token_transfers?: readonly {
    readonly token_id: string
    readonly account: string
    readonly amount: number | string
  }[]
}

export interface MirrorAccount {
  readonly account: string
  readonly created_timestamp: string | null
  readonly evm_address?: string | null
}

/** What the collector needs from a mirror node. Implemented over fetch in @provenue/hedera. */
export interface MirrorLike {
  transactions(
    account: string,
    opts: { fromTs?: number; toTs?: number; order: 'asc' | 'desc'; limit: number; maxPages?: number },
  ): Promise<MirrorTx[]>
  account(id: string): Promise<MirrorAccount | null>
  /** HBAR/USD as cents per hbar_equivalent. */
  exchangeRate(): Promise<{ cent_equivalent: number; hbar_equivalent: number }>
}

/** `0.0.123-1700000000-000000001` -> `0.0.123` (the account that paid the transaction fee). */
export function txPayer(txId: string): string {
  return txId.split('-')[0] ?? txId
}

export function parseTs(ts: string): number {
  // "seconds.nanos" -> seconds with ms precision
  const [s, n = '0'] = ts.split('.')
  return Number(s) + Number(n.padEnd(9, '0').slice(0, 3)) / 1000
}

function pairUp(
  txId: string,
  ts: number,
  asset: string,
  entries: readonly { account: string; amount: bigint }[],
): Transfer[] {
  const credits = entries.filter((e) => e.amount > 0n && !isSystemAccount(e.account))
  const debits = entries.filter((e) => e.amount < 0n)
  const totalDebit = debits.reduce((a, d) => a - d.amount, 0n)
  if (credits.length === 0 || totalDebit === 0n) return []
  const out: Transfer[] = []
  for (const c of credits) {
    for (const d of debits) {
      const amt = (c.amount * -d.amount) / totalDebit
      if (amt > 0n && d.account !== c.account) {
        out.push({ txId, ts, from: d.account, to: c.account, amount: amt, asset })
      }
    }
  }
  return out
}

/**
 * Turns one mirror-node transaction into from->to transfers. HBAR transfer lists are net per account
 * and include fees: the fee is removed from the fee payer's debit (x402 facilitators pay the fee for
 * the payer, so the facilitator must not appear as a funder), credits to system accounts (node,
 * 0.0.98, staking) are dropped, and multi-party lists are split pro rata.
 */
export function transfersFromMirrorTx(tx: MirrorTx): Transfer[] {
  if (tx.result !== 'SUCCESS') return []
  const ts = parseTs(tx.consensus_timestamp)
  const payer = txPayer(tx.transaction_id)
  const fee = BigInt(tx.charged_tx_fee ?? 0)
  const out: Transfer[] = []

  const hbar = (tx.transfers ?? []).map((t) => {
    let amount = BigInt(t.amount)
    if (t.account === payer && amount < 0n) amount += fee
    return { account: t.account, amount }
  })
  out.push(...pairUp(tx.transaction_id, ts, 'HBAR', hbar))

  const byToken = new Map<string, { account: string; amount: bigint }[]>()
  for (const t of tx.token_transfers ?? []) {
    const list = byToken.get(t.token_id) ?? []
    list.push({ account: t.account, amount: BigInt(t.amount) })
    byToken.set(t.token_id, list)
  }
  for (const [token, entries] of byToken) out.push(...pairUp(tx.transaction_id, ts, token, entries))
  return out
}
