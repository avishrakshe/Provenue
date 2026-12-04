/**
 * Provenue policy engine. Pure: same inputs, same decision. Every agent spend and every holdco
 * action is evaluated here BEFORE anything is signed. Amounts are integer USD micros.
 */

export type ActionKind = 'payment' | 'buy_audit' | 'bid' | 'escrow_deposit' | 'accept' | 'ens_update' | 'swap'

export interface Action {
  readonly agent: string
  readonly kind: ActionKind
  /** Who receives the money / the call target. Hedera `0.0.x`, EVM address, or ENS name. */
  readonly counterparty: string
  readonly amountUsdMicros: bigint
  /** Epoch seconds. */
  readonly ts: number
}

export interface PolicyDoc {
  readonly perActionCapUsd?: number
  readonly dailyCapUsd?: number
  readonly velocity?: readonly { readonly windowSec: number; readonly maxUsd: number }[]
  /** Exact-match allowlist of counterparties; absent = any (not denied). */
  readonly allow?: readonly string[]
  readonly deny?: readonly string[]
  readonly kinds?: readonly ActionKind[]
  /** Actions above this need a human approval (Hedera scheduled tx / Bloxchain reviewer). */
  readonly approvalThresholdUsd?: number
}

export interface Policy {
  readonly perActionCap: bigint | null
  readonly dailyCap: bigint | null
  readonly velocity: readonly { readonly windowSec: number; readonly max: bigint }[]
  readonly allow: ReadonlySet<string> | null
  readonly deny: ReadonlySet<string>
  readonly kinds: ReadonlySet<ActionKind> | null
  readonly approvalThreshold: bigint | null
}

export type Reason =
  | 'INVALID_AMOUNT'
  | 'AGENT_PAUSED'
  | 'KIND_NOT_ALLOWED'
  | 'COUNTERPARTY_DENIED'
  | 'COUNTERPARTY_NOT_ALLOWED'
  | 'PER_ACTION_CAP'
  | 'DAILY_CAP'
  | 'VELOCITY'
  | 'ABOVE_APPROVAL_THRESHOLD'

export type Verdict = 'allow' | 'deny' | 'needs_approval'

export interface Decision {
  readonly verdict: Verdict
  readonly reasons: readonly Reason[]
  readonly explanation: string
  readonly remainingDaily: bigint | null
}

export class PolicyError extends Error {}

export function usdToMicros(usd: number): bigint {
  if (!Number.isFinite(usd) || usd < 0) throw new PolicyError(`invalid USD amount ${usd}`)
  return BigInt(Math.round(usd * 1_000_000))
}

export function microsToUsd(m: bigint): string {
  const neg = m < 0n
  const a = neg ? -m : m
  const whole = a / 1_000_000n
  const frac = (a % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}$${whole}${frac ? `.${frac.length < 2 ? frac.padEnd(2, '0') : frac}` : ''}`
}

export function compilePolicy(doc: PolicyDoc): Policy {
  return {
    perActionCap: doc.perActionCapUsd === undefined ? null : usdToMicros(doc.perActionCapUsd),
    dailyCap: doc.dailyCapUsd === undefined ? null : usdToMicros(doc.dailyCapUsd),
    velocity: (doc.velocity ?? []).map((v) => {
      if (!Number.isInteger(v.windowSec) || v.windowSec <= 0) throw new PolicyError('velocity.windowSec must be a positive integer')
      return { windowSec: v.windowSec, max: usdToMicros(v.maxUsd) }
    }),
    allow: doc.allow ? new Set(doc.allow.map(norm)) : null,
    deny: new Set((doc.deny ?? []).map(norm)),
    kinds: doc.kinds ? new Set(doc.kinds) : null,
    approvalThreshold: doc.approvalThresholdUsd === undefined ? null : usdToMicros(doc.approvalThresholdUsd),
  }
}

/** Counterparties compare case-insensitively (EVM addresses, ENS names). */
function norm(s: string): string {
  return s.trim().toLowerCase()
}

const DAY = 86_400

export interface PolicyState {
  readonly paused: boolean
  /** Previously ALLOWED (and executed) actions of this agent. */
  readonly history: readonly Action[]
}

export function evaluate(action: Action, policy: Policy, state: PolicyState): Decision {
  const live = state.history.filter((h) => h.agent === action.agent && h.ts <= action.ts)
  const dayStart = Math.floor(action.ts / DAY) * DAY
  const spentToday = live.filter((h) => h.ts >= dayStart).reduce((a, h) => a + h.amountUsdMicros, 0n)
  const remainingDaily = policy.dailyCap === null ? null : policy.dailyCap - spentToday
  const cp = norm(action.counterparty)

  const deny = (reason: Reason, explanation: string): Decision => ({
    verdict: 'deny',
    reasons: [reason],
    explanation,
    remainingDaily,
  })

  if (action.amountUsdMicros < 0n) return deny('INVALID_AMOUNT', 'amount must not be negative')
  if (state.paused) return deny('AGENT_PAUSED', `${action.agent} is paused`)
  if (policy.kinds && !policy.kinds.has(action.kind))
    return deny('KIND_NOT_ALLOWED', `${action.kind} is not an allowed action for ${action.agent}`)
  if (policy.deny.has(cp)) return deny('COUNTERPARTY_DENIED', `${action.counterparty} is on the denylist`)
  if (policy.allow && !policy.allow.has(cp))
    return deny('COUNTERPARTY_NOT_ALLOWED', `${action.counterparty} is not on the allowlist`)
  if (policy.perActionCap !== null && action.amountUsdMicros > policy.perActionCap)
    return deny(
      'PER_ACTION_CAP',
      `${microsToUsd(action.amountUsdMicros)} exceeds the per-action cap of ${microsToUsd(policy.perActionCap)}`,
    )
  if (policy.dailyCap !== null && spentToday + action.amountUsdMicros > policy.dailyCap)
    return deny(
      'DAILY_CAP',
      `would bring today's total to ${microsToUsd(spentToday + action.amountUsdMicros)}, over the daily cap of ${microsToUsd(policy.dailyCap)}`,
    )
  for (const v of policy.velocity) {
    const spent = live.filter((h) => h.ts > action.ts - v.windowSec).reduce((a, h) => a + h.amountUsdMicros, 0n)
    if (spent + action.amountUsdMicros > v.max)
      return deny(
        'VELOCITY',
        `${microsToUsd(spent + action.amountUsdMicros)} in ${v.windowSec}s exceeds ${microsToUsd(v.max)}`,
      )
  }
  if (policy.approvalThreshold !== null && action.amountUsdMicros > policy.approvalThreshold) {
    return {
      verdict: 'needs_approval',
      reasons: ['ABOVE_APPROVAL_THRESHOLD'],
      explanation: `${microsToUsd(action.amountUsdMicros)} is above the ${microsToUsd(policy.approvalThreshold)} approval threshold: a human must co-sign`,
      remainingDaily,
    }
  }
  return { verdict: 'allow', reasons: [], explanation: 'within policy', remainingDaily }
}
