import type { FlagCode } from './types'

export interface AnalysisConfig {
  readonly version: string
  /** Max hops walked up each payer's funding ancestry. */
  readonly ancestryDepth: number
  /** Inbound funding transfers considered per account (oldest first). */
  readonly fundersPerAccount: number
  /** ROUND_TRIP: subject -> X -> subject within this many seconds. */
  readonly roundTripWindowSec: number
  /** FRESH_SINGLE_PURPOSE: created less than this many seconds before its first payment. */
  readonly freshAccountSec: number
  /** COMMON_FUNDER: at least this many payers share one funder... */
  readonly commonFunderMinPayers: number
  /** ...that was itself created less than this many seconds before the window start. */
  readonly commonFunderMaxAgeSec: number
  /** BOT_CADENCE: at least this many payments from one payer... */
  readonly botMinPayments: number
  /** ...with interval coefficient of variation below this... */
  readonly botMaxIntervalCv: number
  /**
   * The account that created / originally funded the subject is presumed to be its owner and joins
   * the related set, unless it looks like a hub (exchange, faucet): at least this many distinct
   * counterparties in the first page of its history.
   */
  readonly hubMinCounterparties: number
  /** Per-flag weight in [0, 1]: the share of the payer's revenue the flag discounts from the score. */
  readonly weights: Readonly<Record<FlagCode, number>>
  /** Flags that remove a payer's revenue from `verifiedExternalRevenue`. */
  readonly excluding: readonly FlagCode[]
  /** Score points removed per undeclared related account, capped. */
  readonly undeclaredPenalty: number
  readonly undeclaredPenaltyCap: number
  /** Concentration: HHI above this (bps) starts costing points, linearly up to `concentrationPenaltyMax`. */
  readonly concentrationHhiFloorBps: number
  readonly concentrationPenaltyMax: number
  readonly verdictRealMin: number
  readonly verdictFakeBelow: number
}

/**
 * Hedera system accounts never count as funders or counterparties: node accounts (0.0.3-0.0.99),
 * fee collection (0.0.98), staking reward accounts (0.0.800, 0.0.801).
 */
export function isSystemAccount(id: string): boolean {
  const m = /^0\.0\.(\d+)$/.exec(id)
  if (!m) return false
  const n = Number(m[1])
  return n < 1000 || n === 800 || n === 801
}

export const DEFAULT_CONFIG: AnalysisConfig = {
  // 1.1.0: history read from each account's creation (1.0.0 saw none: empty mirror first page), creation
  // funding is not revenue, contracts deployed over JSON-RPC are created by their signer, not the relay
  version: 'prr-1.1.0',
  ancestryDepth: 3,
  fundersPerAccount: 3,
  roundTripWindowSec: 7 * 24 * 3600,
  freshAccountSec: 48 * 3600,
  commonFunderMinPayers: 3,
  commonFunderMaxAgeSec: 30 * 24 * 3600,
  botMinPayments: 6,
  botMaxIntervalCv: 0.1,
  hubMinCounterparties: 20,
  weights: {
    SELF_FUNDED: 1,
    CREATED_BY_RELATED: 1,
    ROUND_TRIP: 1,
    FRESH_SINGLE_PURPOSE: 0.6,
    COMMON_FUNDER: 0.7,
    BOT_CADENCE: 0.4,
    UNDECLARED_RELATED: 1,
  },
  excluding: [
    'SELF_FUNDED',
    'CREATED_BY_RELATED',
    'ROUND_TRIP',
    'FRESH_SINGLE_PURPOSE',
    'COMMON_FUNDER',
    'BOT_CADENCE',
    'UNDECLARED_RELATED',
  ],
  undeclaredPenalty: 10,
  undeclaredPenaltyCap: 30,
  concentrationHhiFloorBps: 5000,
  concentrationPenaltyMax: 15,
  verdictRealMin: 70,
  verdictFakeBelow: 40,
}
