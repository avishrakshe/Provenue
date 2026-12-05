/**
 * The acquisition decision. The LLM reasons over the verified numbers (never invents them); a
 * deterministic guard then clamps the decision before the policy engine and any signature.
 */
import { generateText, Output } from 'ai'
import { z } from 'zod/v4'
import type { X402Llm } from './llm'

export const DecisionSchema = z.object({
  action: z.enum(['deposit', 'bid', 'reject', 'wait']),
  amountUsd: z.number().min(0),
  rationale: z.string().max(1200),
  confidence: z.number().min(0).max(1),
})
export type Decision = z.infer<typeof DecisionSchema>

export interface DecisionInputs {
  readonly listing: {
    readonly listingId: string
    readonly ensName: string
    readonly askUsd: number
    /** What the escrow takes: the ask is paid in this asset (USD-valued in askUsd). */
    readonly asset: 'HBAR' | 'USDC'
    readonly windowDays: number
    readonly multiple: number
    readonly stale: boolean
    readonly escrowStatus: string
  }
  readonly audit: {
    readonly verdict: string
    readonly score: number
    readonly totalUsd: number
    readonly verifiedUsd: number
    readonly verifiedSharePct: number
    readonly payers: number
    readonly topPayerSharePct: number
    readonly flagged: readonly { readonly payer: string; readonly flags: readonly string[] }[]
    readonly hcs: string
  }
  readonly valuation: { readonly fairPriceUsd: number; readonly monthlyRunRateUsd: number; readonly paybackMonths: number | null }
  readonly treasury: { readonly usdcAvailable: number; readonly hbarAvailable: number }
  readonly policy: { readonly perDealCapUsd: number; readonly approvalThresholdUsd: number; readonly minScore: number }
}

const SYSTEM = `You are holdco.provenue.eth, an AI acquirer of AI-agent businesses on Hedera.
You only buy revenue that an independent auditor verified as real. You are disciplined:
- Never pay more than the fair price (verified revenue x multiple), the ask, or the per-deal cap.
- A FAKE verdict, a STALE listing (the name's roles changed after listing), or a score below the minimum is a reject.
- Heavy concentration in one payer or a short history lowers what you are willing to pay.
- Prefer "deposit" when the listing is LISTED and the numbers clear; "bid" when the ask is above fair price;
  "wait" when evidence is thin; "reject" when the revenue is not real.
Use only the numbers provided. Explain your reasoning in 2-5 sentences a human reviewer can check.`

/** True when an LLM can be called through the AI Gateway (API key or Vercel OIDC token). */
export function llmAvailable(): boolean {
  // on a Vercel deployment the gateway authenticates with the function's own per-request OIDC token
  return !!(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL === '1')
}

/**
 * Rule-based proposal used only when no LLM is configured. Same inputs, same guard afterwards; the
 * decision log records model "rule-based" so it is never mistaken for an LLM decision.
 */
export function ruleBasedDecision(i: DecisionInputs): Decision {
  const { audit, listing, valuation: v, policy } = i
  if (audit.verdict === 'FAKE' || audit.verdict === 'NO_REVENUE' || audit.score < policy.minScore) {
    return {
      action: 'reject',
      amountUsd: 0,
      confidence: 0.9,
      rationale: `Audit verdict ${audit.verdict} with score ${audit.score} (minimum ${policy.minScore}); verified revenue $${audit.verifiedUsd.toFixed(4)} of $${audit.totalUsd.toFixed(4)} (${audit.verifiedSharePct}%). Not buying revenue that is not verified.`,
    }
  }
  if (listing.stale) return { action: 'reject', amountUsd: 0, confidence: 0.95, rationale: 'Listing is STALE: the name changed roles after listing.' }
  const fair = Math.min(v.fairPriceUsd, policy.perDealCapUsd)
  if (listing.askUsd <= fair) {
    return {
      action: 'deposit',
      amountUsd: listing.askUsd,
      confidence: 0.75,
      rationale: `Verified revenue $${audit.verifiedUsd.toFixed(2)} (${audit.verifiedSharePct}% of total) x ${listing.multiple} = fair price $${v.fairPriceUsd.toFixed(2)} >= ask $${listing.askUsd}. Depositing; the earn-out settles against attested revenue anyway.`,
    }
  }
  return {
    action: 'bid',
    amountUsd: fair,
    confidence: 0.6,
    rationale: `Ask $${listing.askUsd} exceeds fair price $${v.fairPriceUsd.toFixed(2)} from verified revenue; bidding $${fair.toFixed(2)}.`,
  }
}

/**
 * The LLM proposes; if no LLM is configured or the call fails (billing, outage, expired OIDC token), the
 * rule-based proposal is used instead, so an audit already paid for is never wasted. `model` says which
 * one actually decided, and why, for the HCS log.
 */
export async function decide(model: string, inputs: DecisionInputs, x402?: X402Llm | null): Promise<{ decision: Decision; model: string }> {
  const prompt = `Decide on this listing. Inputs (JSON):\n${JSON.stringify(inputs, null, 2)}`
  const r = await proposeWithLlm(model, DecisionSchema, SYSTEM, prompt, x402)
  return r.output ? { decision: r.output, model: r.model } : { decision: ruleBasedDecision(inputs), model: r.model }
}

/**
 * The LLM chain shared by acquisitions and the treasury: the AI Gateway (if configured), then a completion
 * bought over x402 from another agent (if given). `output` is null when neither answered; `model` then
 * says why, prefixed "rule-based", for the HCS log.
 */
export async function proposeWithLlm<T>(
  model: string,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
  x402?: X402Llm | null,
): Promise<{ output: T | null; model: string }> {
  const why: string[] = []
  if (llmAvailable()) {
    try {
      const { output } = await generateText({ model, system, prompt, output: Output.object({ schema }) })
      return { output: schema.parse(output), model }
    } catch (e) {
      why.push(`LLM ${model} failed: ${((e as Error).message.split('\n')[0] ?? 'error').slice(0, 160)}`)
    }
  } else {
    why.push('no LLM key configured')
  }
  if (x402) {
    try {
      return await x402.complete(schema, system, prompt)
    } catch (e) {
      why.push(((e as Error).message.split('\n')[0] ?? 'error').slice(0, 200))
    }
  }
  return { output: null, model: `rule-based (${why.join('; ')})` }
}

/** Deterministic guard: the model proposes, rules dispose. */
export function guard(d: Decision, i: DecisionInputs): { decision: Decision; overridden: string | null } {
  const hard =
    i.audit.verdict === 'FAKE'
      ? 'auditor verdict FAKE'
      : i.listing.stale
        ? 'listing STALE (ENSv2 token id changed since listing)'
        : i.audit.score < i.policy.minScore
          ? `score ${i.audit.score} < minimum ${i.policy.minScore}`
          : i.listing.escrowStatus !== 'LISTED' && (d.action === 'deposit' || d.action === 'bid')
            ? `escrow is ${i.listing.escrowStatus}`
            : null
  if (hard && d.action !== 'reject' && d.action !== 'wait') {
    return { decision: { ...d, action: 'reject', amountUsd: 0, rationale: `${d.rationale} [guard: ${hard}]` }, overridden: hard }
  }
  const max = Math.min(i.valuation.fairPriceUsd, i.listing.askUsd, i.policy.perDealCapUsd)
  // the escrow pulls exactly the ask, so a deposit is only allowed when the whole ask is justified
  if (d.action === 'deposit' && i.listing.askUsd > max + 1e-9) {
    return { decision: { ...d, action: 'bid', amountUsd: max, rationale: `${d.rationale} [guard: ask above fair price, bidding instead]` }, overridden: 'deposit->bid' }
  }
  if (d.action === 'deposit' && Math.abs(d.amountUsd - i.listing.askUsd) > 1e-9) {
    return { decision: { ...d, amountUsd: i.listing.askUsd, rationale: `${d.rationale} [guard: a deposit is always the ask]` }, overridden: 'deposit=ask' }
  }
  if (d.action === 'bid' && d.amountUsd > max + 1e-9) {
    return { decision: { ...d, amountUsd: max, rationale: `${d.rationale} [guard: amount clamped to ${max.toFixed(2)}]` }, overridden: 'amount clamped' }
  }
  return { decision: d, overridden: null }
}

export function valuation(verifiedUsd: number, windowDays: number, multiple: number) {
  const monthly = windowDays > 0 ? (verifiedUsd * 30) / windowDays : 0
  return {
    monthlyRunRateUsd: Math.round(monthly * 100) / 100,
    fairPriceUsd: Math.round(verifiedUsd * multiple * 100) / 100,
    paybackMonths: monthly > 0 ? Math.round(((verifiedUsd * multiple) / monthly) * 10) / 10 : null,
  }
}
