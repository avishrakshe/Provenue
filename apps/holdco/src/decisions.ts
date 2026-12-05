import type { Client } from '@hiero-ledger/sdk'
import { hashscanTopic, type HederaNetwork, publish } from '@provenue/hedera'
import { canonical, sha256Hex } from '@provenue/ledger'

export interface DecisionRecord {
  readonly listingId: string
  readonly ensName: string
  readonly inputs: unknown
  readonly decision: { action: string; amountUsd: number; rationale: string; confidence: number }
  readonly overridden: string | null
  readonly policyResult: { verdict: string; reasons: readonly string[]; explanation: string } | null
  readonly txIds: readonly string[]
  readonly model: string
  readonly auditHcs: string | null
  /** Audit method version the decision relied on (null when no audit was involved). */
  readonly auditMethodology?: string | null
}

export interface PriorDecision {
  readonly action: string
  readonly ts: number
  /** Audit method version behind it; null for decisions logged before versions were recorded. */
  readonly methodology: string | null
}

/**
 * holdco's own earlier decisions per listing, read back from the HCS decision topic (latest wins). Only
 * messages paid for by holdco's account count: anyone can write to the topic.
 */
export async function priorDecisions(
  mirror: { topicMessages(topic: string): Promise<{ payer: string; text: string }[]> },
  topic: string,
  accountId: string,
): Promise<Map<string, PriorDecision>> {
  const out = new Map<string, PriorDecision>()
  for (const m of await mirror.topicMessages(topic)) {
    if (m.payer !== accountId) continue
    try {
      const j = JSON.parse(m.text) as { type?: string; listingId?: string; decision?: { action?: string }; ts?: number; auditMethodology?: string | null }
      if (j.type === 'provenue.holdco.decision' && j.listingId && j.decision?.action) {
        out.set(j.listingId, { action: j.decision.action, ts: j.ts ?? 0, methodology: j.auditMethodology ?? null })
      }
    } catch {}
  }
  return out
}

/**
 * Whether to buy another audit for a listing. A reject stands, unless the Auditor has since changed its
 * audit method (the verdict it rests on is outdated): then one fresh audit, after which the new decision
 * carries the current version and stands again. Anything else is re-audited at most once per
 * `reauditSeconds`. `currentMethodology` null (Auditor does not say) never re-opens a reject.
 */
export function shouldReaudit(prior: PriorDecision | undefined, now: number, reauditSeconds: number, currentMethodology: string | null = null): boolean {
  if (!prior) return true
  if (prior.action === 'reject') return currentMethodology !== null && prior.methodology !== currentMethodology
  return now - prior.ts >= reauditSeconds
}

/** Every decision (and its reasoning) goes to the HCS decision topic before or with its action. */
export async function logDecision(client: Client, network: HederaNetwork, topic: string, agent: string, r: DecisionRecord) {
  const inputsHash = `0x${sha256Hex(canonical(r.inputs))}`
  const msg = canonical({
    type: 'provenue.holdco.decision',
    v: 1,
    agent,
    listingId: r.listingId,
    ensName: r.ensName,
    inputsHash,
    decision: r.decision,
    overridden: r.overridden,
    policyResult: r.policyResult,
    txIds: r.txIds,
    model: r.model,
    auditHcs: r.auditHcs,
    auditMethodology: r.auditMethodology ?? null,
    ts: Math.floor(Date.now() / 1000),
  })
  const p = await publish(client, topic, msg)
  return { ...p, inputsHash, hashscan: hashscanTopic(network, topic, p.sequence) }
}
