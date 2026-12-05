import { type AnalysisConfig, DEFAULT_CONFIG, isSystemAccount } from './config'
import { type MirrorLike, type MirrorTx, parseTs, transfersFromMirrorTx, txPayer } from './mirror'
import type { AccountInfo, AssetInfo, Snapshot, Transfer } from './types'

export interface CollectOptions {
  readonly network: Snapshot['network']
  readonly subject: string
  readonly subjectName?: string
  readonly window: { readonly from: number; readonly to: number }
  readonly declaredOwned?: readonly string[]
  /** HTS token ids treated as USD stablecoins (6 decimals, 1:1). Read from config, never guessed. */
  readonly usdTokens: readonly string[]
  /** Hard cap on accounts whose history is fetched (keeps a quick audit cheap). */
  readonly maxAccounts?: number
  /** Transactions read from the start of each account's history. */
  readonly historyLimit?: number
  readonly now?: number
  readonly config?: AnalysisConfig
}

/**
 * Who created an account, from its creation transaction. Normally the fee payer. An EVM transaction sent
 * through a JSON-RPC relay (ETHEREUMTRANSACTION) is fee-paid by the relay's operator, a public hub shared
 * by everyone using that relay, so the creator is the account the transaction debited most (the EOA
 * that signed it, paying gas and any value); the relay only if nothing else was debited.
 */
export function creatorOf(tx: MirrorTx): string {
  const payer = txPayer(tx.transaction_id)
  if (tx.name !== 'ETHEREUMTRANSACTION') return payer
  let best: { account: string; amount: bigint } | null = null
  for (const t of tx.transfers ?? []) {
    const amount = BigInt(t.amount)
    if (amount < 0n && !isSystemAccount(t.account) && (!best || amount < best.amount)) best = { account: t.account, amount }
  }
  return best?.account ?? payer
}

/**
 * Pulls the subject's payments and every payer's funding ancestry (depth-limited) from the mirror
 * node into a self-contained, re-analyzable snapshot.
 */
export async function collectSnapshot(mirror: MirrorLike, o: CollectOptions): Promise<Snapshot> {
  const cfg = o.config ?? DEFAULT_CONFIG
  const maxAccounts = o.maxAccounts ?? 120
  const historyLimit = o.historyLimit ?? 25

  const subjectTxs = await mirror.transactions(o.subject, {
    fromTs: o.window.from - cfg.roundTripWindowSec,
    toTs: o.window.to,
    order: 'asc',
    limit: 100,
    maxPages: 20,
  })
  const subjectTransfers = subjectTxs.flatMap(transfersFromMirrorTx)
  let payments = subjectTransfers.filter(
    (t) => t.to === o.subject && t.ts >= o.window.from && t.ts <= o.window.to && t.from !== o.subject,
  )
  const subjectOutbound = subjectTransfers.filter((t) => t.from === o.subject)

  const accounts: Record<string, AccountInfo> = {}
  const funding: Record<string, Transfer[]> = {}
  const creationTx: Record<string, string> = {}

  async function load(id: string): Promise<void> {
    if (accounts[id] || isSystemAccount(id) || Object.keys(accounts).length >= maxAccounts) return
    // An unbounded ascending query returns an empty first page on the mirror node (it scans a recent time
    // window and hands back only a `next` link), so history is read from the account's creation onwards.
    const info = await mirror.account(id)
    const from = info?.created_timestamp ? Math.floor(parseTs(info.created_timestamp)) : undefined
    const txs = await mirror.transactions(id, { order: 'asc', limit: historyLimit, maxPages: 1, ...(from !== undefined ? { fromTs: from } : {}) })
    const transfers = txs.flatMap(transfersFromMirrorTx)
    const inbound = transfers.filter((t) => t.to === id && t.from !== id)
    const counterparties = new Set<string>()
    for (const t of transfers) {
      const other = t.from === id ? t.to : t.to === id ? t.from : null
      if (other && !isSystemAccount(other)) counterparties.add(other)
    }
    const createdTs = info?.created_timestamp ? parseTs(info.created_timestamp) : null
    // The first transaction in an account's history is the one that created it.
    const first = txs[0]
    const isCreation = !!first && createdTs !== null && Math.abs(parseTs(first.consensus_timestamp) - createdTs) < 1
    if (isCreation) creationTx[id] = first.transaction_id
    const createdBy = isCreation ? creatorOf(first) : null
    accounts[id] = {
      id,
      createdTs,
      createdBy: createdBy === id ? null : createdBy,
      counterparties: [...counterparties].sort(),
    }
    funding[id] = inbound.slice(0, cfg.fundersPerAccount * 3)
  }

  // The subject itself, plus whoever created / first funded it (presumed owner unless a hub).
  await load(o.subject)
  const subj = accounts[o.subject]
  // Value credited in the subject's own creation transaction (an account's initial balance, a contract
  // deployed with value) is the creator funding it, not a customer paying it. It still marks the creator
  // as the presumed owner below; it is just never counted as revenue.
  const created = creationTx[o.subject]
  if (created) payments = payments.filter((p) => p.txId !== created)
  await Promise.all(
    [subj?.createdBy, funding[o.subject]?.[0]?.from].filter((x): x is string => !!x).map(load),
  )

  // Breadth-first over payers' ancestry, depth-limited.
  let frontier = [...new Set(payments.map((p) => p.from))]
  for (let depth = 0; depth <= cfg.ancestryDepth && frontier.length > 0; depth++) {
    await Promise.all(frontier.map(load))
    const next = new Set<string>()
    for (const id of frontier) {
      let n = 0
      for (const t of funding[id] ?? []) {
        if (isSystemAccount(t.from) || accounts[t.from]) continue
        next.add(t.from)
        if (++n >= cfg.fundersPerAccount) break
      }
    }
    frontier = [...next]
  }
  // Accounts the subject paid (to find accounts it created / originally funded).
  const recipients = [...new Set(subjectOutbound.map((t) => t.to))].slice(0, 20)
  await Promise.all(recipients.map(load))

  const rate = await mirror.exchangeRate()
  const assets: Record<string, AssetInfo> = {
    // 1 HBAR = cent_equivalent / hbar_equivalent cents = that x 10_000 USD micros
    HBAR: {
      decimals: 8,
      usdMicrosPerUnitNum: BigInt(rate.cent_equivalent) * 10_000n,
      usdMicrosPerUnitDen: BigInt(rate.hbar_equivalent),
    },
  }
  for (const t of o.usdTokens) assets[t] = { decimals: 6, usdMicrosPerUnitNum: 1_000_000n, usdMicrosPerUnitDen: 1n }

  return {
    version: 1,
    network: o.network,
    subject: o.subject,
    ...(o.subjectName ? { subjectName: o.subjectName } : {}),
    window: o.window,
    declaredOwned: [...(o.declaredOwned ?? [])],
    payments,
    subjectOutbound,
    funding,
    accounts,
    assets,
    takenAt: o.now ?? Math.floor(Date.now() / 1000),
  }
}
