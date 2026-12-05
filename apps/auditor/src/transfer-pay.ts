/**
 * Pay for an audit with a plain wallet transfer (for people on the website, whose wallets do not speak
 * x402). The buyer sends the quoted HBAR (or USDC) to the Auditor's account with the memo
 * `provenue audit <subject>`, then hands us the transaction id. We check the transfer on the mirror
 * node, run the audit and book the revenue. Each transfer buys exactly one audit.
 */
import type { MirrorTx } from '@provenue/analysis'

export const MEMO_PREFIX = 'provenue audit '
/** A transfer must be claimed within a day of reaching consensus. */
export const MAX_AGE_SECONDS = 24 * 3600
/** HBAR moves against USD between quote and payment: accept down to this share of the price. */
export const HBAR_SLACK_BPS = 9000n

const SUBJECT = /^(0\.0\.\d+|0x[0-9a-fA-F]{40}|[a-z0-9-]+(\.[a-z0-9-]+)*\.eth)$/i

export const memoFor = (subject: string) => `${MEMO_PREFIX}${subject}`
export const isSubject = (s: string) => SUBJECT.test(s)

/** `0.0.x@sss.nnn` or `0.0.x-sss-nnn` -> `0.0.x@sss.nnn` (null when it is neither). */
export function normalizeTxId(id: string): string | null {
  const s = id.trim()
  let m = /^(0\.0\.\d+)@(\d+)\.(\d+)$/.exec(s)
  if (m) return `${m[1]}@${m[2]}.${m[3]}`
  m = /^(0\.0\.\d+)-(\d+)-(\d+)$/.exec(s)
  if (m) return `${m[1]}@${m[2]}.${m[3]}`
  return null
}

/**
 * Claim lock, ordered by HCS consensus. Before auditing, the Auditor publishes a claim marker for the
 * transfer to its books topic, then reads the topic up to its own marker. It wins only if no earlier
 * marker still holds the transfer: a later release (the audit failed) or an age over CLAIM_TTL frees it.
 * Two instances claiming at once both publish; consensus orders them, and only the first audits.
 */
export const CLAIM_TTL_SECONDS = 10 * 60
export interface ClaimMsg {
  readonly sequence: number
  readonly consensusTimestamp: string
  readonly payer: string
  readonly text: string
}
/** Only messages paid for by the Auditor's own account count. */
export function wonClaim(msgs: readonly ClaimMsg[], txId: string, mySeq: number, auditorPayer: string): boolean {
  const mine = msgs.find((m) => m.sequence === mySeq)
  if (!mine) return false
  const at = Number(mine.consensusTimestamp.split('.')[0])
  let held = false
  for (const m of msgs) {
    if (m.sequence >= mySeq) break
    if (m.payer !== auditorPayer) continue
    let j: { type?: string; txId?: string; entry?: { hederaTxId?: string; kind?: string } }
    try {
      j = JSON.parse(m.text)
    } catch {
      continue
    }
    if (j.type === 'provenue.books.entry' && j.entry?.kind === 'revenue' && j.entry.hederaTxId === txId) return false
    if (j.txId !== txId) continue
    if (j.type === 'provenue.audit.claim') held = at - Number(m.consensusTimestamp.split('.')[0]) < CLAIM_TTL_SECONDS
    else if (j.type === 'provenue.audit.claim-release') held = false
  }
  return !held
}

export type TransferCheck =
  | { ok: true; subject: string; payer: string; asset: 'HBAR' | string; amount: bigint; usdMicros: bigint }
  | { ok: false; status: number; error: string }

export function checkTransfer(
  tx: (MirrorTx & { memo_base64?: string }) | null,
  o: { txId: string; payTo: string; usdc: string; priceUsdMicros: bigint; usdMicrosPerHbar: bigint; now: number },
): TransferCheck {
  if (!tx) return { ok: false, status: 404, error: 'transaction not found on the mirror node yet: wait a few seconds and try again' }
  if (tx.result !== 'SUCCESS') return { ok: false, status: 400, error: `transaction result is ${tx.result}` }
  if (tx.name !== 'CRYPTOTRANSFER') return { ok: false, status: 400, error: `expected a transfer, got ${tx.name}` }
  const age = o.now - Number(tx.consensus_timestamp.split('.')[0])
  if (age > MAX_AGE_SECONDS) return { ok: false, status: 400, error: 'transfer is older than 24 hours' }

  const memo = tx.memo_base64 ? Buffer.from(tx.memo_base64, 'base64').toString('utf8').trim() : ''
  if (!memo.startsWith(MEMO_PREFIX)) return { ok: false, status: 400, error: `memo must be "${MEMO_PREFIX}<account or name>", got "${memo}"` }
  const subject = memo.slice(MEMO_PREFIX.length).trim()
  if (!isSubject(subject)) return { ok: false, status: 400, error: `"${subject}" is not a Hedera account, EVM address or .eth name` }

  const payer = o.txId.split('@')[0]!
  const hbarIn = (tx.transfers ?? []).filter((t) => t.account === o.payTo).reduce((s, t) => s + BigInt(t.amount), 0n)
  const usdcIn = (tx.token_transfers ?? []).filter((t) => t.account === o.payTo && t.token_id === o.usdc).reduce((s, t) => s + BigInt(t.amount), 0n)
  if (usdcIn >= o.priceUsdMicros) return { ok: true, subject, payer, asset: o.usdc, amount: usdcIn, usdMicros: usdcIn }
  if (hbarIn > 0n) {
    const usd = (hbarIn * o.usdMicrosPerHbar) / 100_000_000n
    if (usd * 10_000n >= o.priceUsdMicros * HBAR_SLACK_BPS) return { ok: true, subject, payer, asset: 'HBAR', amount: hbarIn, usdMicros: usd }
    return { ok: false, status: 402, error: `paid ${Number(hbarIn) / 1e8} HBAR (about $${(Number(usd) / 1e6).toFixed(4)}); the audit costs $${(Number(o.priceUsdMicros) / 1e6).toFixed(2)}` }
  }
  return { ok: false, status: 402, error: `no payment to ${o.payTo} in this transaction` }
}
