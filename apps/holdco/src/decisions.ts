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
}

export interface PriorDecision {
  readonly action: string
  readonly ts: number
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
      const j = JSON.parse(m.text) as { type?: string; listingId?: string; decision?: { action?: string }; ts?: number }
      if (j.type === 'provenue.holdco.decision' && j.listingId && j.decision?.action) out.set(j.listingId, { action: j.decision.action, ts: j.ts ?? 0 })
    } catch {}
  }
  return out
}

/** A reject is final; anything else is re-audited (a paid audit) at most once per `reauditSeconds`. */
export function shouldReaudit(prior: PriorDecision | undefined, now: number, reauditSeconds: number): boolean {
  if (!prior) return true
  if (prior.action === 'reject') return false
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
    ts: Math.floor(Date.now() / 1000),
  })
  const p = await publish(client, topic, msg)
  return { ...p, inputsHash, hashscan: hashscanTopic(network, topic, p.sequence) }
}
