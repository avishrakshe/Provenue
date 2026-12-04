/**
 * Data model for a Proof-of-Real-Revenue audit.
 *
 * The audit is split into two halves:
 *   1. `collectSnapshot` (I/O): pulls everything it needs from the Hedera mirror node into a
 *      `Snapshot`. The snapshot is plain JSON and is stored with the report, so anyone can re-run
 *      step 2 and get the same numbers.
 *   2. `analyze` (pure): snapshot + config -> findings, verified revenue, score.
 */

/** Hedera account id, `0.0.x`. */
export type AccountId = string

/** `HBAR` for the native asset, otherwise an HTS token id (`0.0.x`). */
export type Asset = string

export interface Transfer {
  /** Mirror-node transaction id, e.g. `0.0.123-1700000000-000000001`. */
  readonly txId: string
  /** Consensus timestamp in seconds (fractional nanos dropped to ms precision). */
  readonly ts: number
  readonly from: AccountId
  readonly to: AccountId
  /** Smallest unit of `asset` (tinybars for HBAR). */
  readonly amount: bigint
  readonly asset: Asset
}

export interface AccountInfo {
  readonly id: AccountId
  /** Seconds; null when the mirror node does not know (e.g. genesis accounts). */
  readonly createdTs: number | null
  /** Payer of the transaction that created the account (CRYPTOCREATEACCOUNT or the auto-create transfer). */
  readonly createdBy: AccountId | null
  /** Distinct counterparties seen in the account's first page of history (excluding fee accounts). */
  readonly counterparties: readonly AccountId[]
}

export interface AssetInfo {
  readonly decimals: number
  /** USD micros per 1 whole unit, as a rational: usdMicrosPerUnitNum / usdMicrosPerUnitDen. */
  readonly usdMicrosPerUnitNum: bigint
  readonly usdMicrosPerUnitDen: bigint
}

export interface Snapshot {
  readonly version: 1
  readonly network: 'hedera:mainnet' | 'hedera:testnet'
  readonly subject: AccountId
  /** ENS name the subject was resolved from, if any. */
  readonly subjectName?: string
  readonly window: { readonly from: number; readonly to: number }
  /** ENSIP-28 owned accounts the subject declared, with consent verified. */
  readonly declaredOwned: readonly AccountId[]
  /** Payments received by the subject during the window. */
  readonly payments: readonly Transfer[]
  /** Transfers the subject sent (any time up to window end; used for related set and round trips). */
  readonly subjectOutbound: readonly Transfer[]
  /** First N inbound funding transfers of every account in the payers' ancestry. */
  readonly funding: Readonly<Record<AccountId, readonly Transfer[]>>
  readonly accounts: Readonly<Record<AccountId, AccountInfo>>
  readonly assets: Readonly<Record<Asset, AssetInfo>>
  /** When the snapshot was taken (seconds). */
  readonly takenAt: number
}

export type FlagCode =
  | 'SELF_FUNDED'
  | 'CREATED_BY_RELATED'
  | 'ROUND_TRIP'
  | 'FRESH_SINGLE_PURPOSE'
  | 'COMMON_FUNDER'
  | 'BOT_CADENCE'
  | 'UNDECLARED_RELATED'

export interface Flag {
  readonly code: FlagCode
  /** Plain-language evidence, deterministic. */
  readonly evidence: string
  /** Accounts / transactions that prove it. */
  readonly path?: readonly string[]
}

export interface PayerFinding {
  readonly payer: AccountId
  readonly payments: number
  readonly totalUsdMicros: bigint
  readonly flags: readonly Flag[]
  /** Counted toward verified external revenue. */
  readonly verified: boolean
}

export type Verdict = 'REAL' | 'MIXED' | 'FAKE' | 'NO_REVENUE'

export interface AuditResult {
  readonly subject: AccountId
  readonly window: { readonly from: number; readonly to: number }
  readonly totalRevenueUsdMicros: bigint
  readonly verifiedExternalRevenueUsdMicros: bigint
  /** verified / total, basis points. */
  readonly verifiedShareBps: number
  readonly authenticityScore: number
  readonly verdict: Verdict
  readonly payerCount: number
  readonly paymentCount: number
  readonly concentration: { readonly hhiBps: number; readonly topPayerShareBps: number }
  readonly relatedSet: readonly AccountId[]
  readonly undeclaredRelated: readonly AccountId[]
  readonly payers: readonly PayerFinding[]
  readonly configVersion: string
}
