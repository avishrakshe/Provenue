/**
 * The acquisition decision. The LLM reasons over the verified numbers (never invents them); a
 * deterministic guard then clamps the decision before the policy engine and any signature.
 */
import { generateText, Output } from 'ai'
import { z } from 'zod/v4'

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
  readonly treasury: { readonly usdcAvailable: number }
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

export async function decide(model: string, inputs: DecisionInputs): Promise<Decision> {
  const { output } = await generateText({
    model,
    system: SYSTEM,
    prompt: `Decide on this listing. Inputs (JSON):\n${JSON.stringify(inputs, null, 2)}`,
    output: Output.object({ schema: DecisionSchema }),
  })
  return output as Decision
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
