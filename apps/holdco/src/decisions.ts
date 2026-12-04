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
