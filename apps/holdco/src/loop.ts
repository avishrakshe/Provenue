/**
 * One acquisition cycle: list -> audit (paid via x402) -> value -> LLM decision -> guard -> policy ->
 * act -> HCS decision log. Runs through the Agent Kit API so every action is a `provenue` plugin tool.
 */
import type { Client as HieroClient } from '@hiero-ledger/sdk'
import { decide, guard, type DecisionInputs, valuation } from './decide'
import { logDecision, priorDecisions, shouldReaudit } from './decisions'
import { auditSubject } from './market'
import type { Capabilities } from './plugin'

type Run = (method: string, args: unknown) => Promise<{ raw: unknown }>

export async function cycle(caps: Capabilities, hiero: HieroClient, run: Run, log = console.log) {
  const { cfg } = caps
  const listings = (await run('list_listings', {})).raw as Awaited<ReturnType<Capabilities['listListings']>>
  log(`[holdco] ${listings.length} listing(s)`)
  const prior = await priorDecisions(caps.mirror, cfg.decisionsTopic, cfg.accountId)
  const reauditSeconds = Number(process.env.HOLDCO_REAUDIT_HOURS ?? 24) * 3600
  const now = Math.floor(Date.now() / 1000)
  const methodology = await caps.auditorMethodology().catch(() => null)
  for (const l of listings) {
    if (l.escrowStatus === 'ACTIVE') {
      const r = (await run('accept_or_reject', { listingId: l.listingId })).raw as { done?: boolean; reason?: string; tx?: string }
      if (r.done) {
        await logDecision(hiero, cfg.network, cfg.decisionsTopic, cfg.name, {
          listingId: l.listingId,
          ensName: l.ensName,
          inputs: { escrow: l.escrow, state: l.escrowState },
          decision: { action: 'accept', amountUsd: 0, rationale: 'window ended and the auditor attested verified revenue; settling at min(ask, multiple x verified)', confidence: 1 },
          overridden: null,
          policyResult: null,
          txIds: r.tx ? [r.tx] : [],
          model: 'deterministic',
          auditHcs: null,
        })
      }
      continue
    }
    if (l.escrowStatus !== 'LISTED' && l.escrowStatus !== 'STALE') continue
    const p = prior.get(l.listingId)
    if (!shouldReaudit(p, now, reauditSeconds, methodology)) {
      log(`[holdco] ${l.ensName}: already decided (${p?.action}), not buying another audit`)
      continue
    }
    if (p?.action === 'reject') log(`[holdco] ${l.ensName}: earlier reject rests on audit method ${p.methodology ?? 'unversioned'}, Auditor is now on ${methodology}: re-auditing`)

    const subject = auditSubject(l)
    log(`[holdco] ${l.ensName}: auditing ${'account' in subject ? `revenue account ${subject.account} (signed the listing)` : `ENS name ${subject.name}`}`)
    const auditRes = (await run('buy_audit', subject)).raw as Awaited<ReturnType<Capabilities['buyAudit']>> & { error?: string }
    if (auditRes.error) {
      log(`[holdco] audit failed for ${l.ensName}: ${auditRes.error}`)
      continue
    }
    const windowDays = 30
    const multiple = l.multipleBps / 10_000
    const val = valuation(auditRes.verifiedUsd, windowDays, multiple)
    const inputs: DecisionInputs = {
      listing: { listingId: l.listingId, ensName: l.ensName, askUsd: l.askUsd, asset: l.asset === 'HBAR' ? 'HBAR' : 'USDC', windowDays: l.windowSeconds / 86400, multiple, stale: l.stale, escrowStatus: l.escrowStatus },
      audit: { ...auditRes },
      valuation: val,
      treasury: { usdcAvailable: Number(await caps.evm.usdcBalance()) / 1e6, hbarAvailable: Number(await caps.evm.hbarBalanceTinybars()) / 1e8 },
      policy: { perDealCapUsd: cfg.policy.perDealCapUsd, approvalThresholdUsd: cfg.policy.approvalThresholdUsd, minScore: cfg.minScore },
    }
    const { decision: proposed, model: decidedBy } = await decide(cfg.model, inputs, caps.x402Llm)
    const { decision, overridden } = guard(proposed, inputs)
    let policyResult = null
    let txIds: string[] = []
    if (decision.action === 'deposit') {
      const r = (await run('deposit_escrow', { listingId: l.listingId, amountUsd: decision.amountUsd, observedTokenId: l.liveTokenId ?? l.ensTokenIdAtListing })).raw as {
        status: string
        decision: { verdict: string; reasons: string[]; explanation: string }
        txIds: string[]
      }
      policyResult = r.decision
      txIds = r.txIds ?? []
      log(`[holdco] ${l.ensName}: deposit -> ${r.status} (${r.decision?.explanation})`)
    }
    const logged = await logDecision(hiero, cfg.network, cfg.decisionsTopic, cfg.name, {
      listingId: l.listingId,
      ensName: l.ensName,
      inputs,
      decision,
      overridden,
      policyResult,
      txIds,
      model: decidedBy,
      auditHcs: auditRes.hcs,
      auditMethodology: auditRes.methodology,
    })
    log(`[holdco] ${l.ensName}: ${decision.action} ${decision.amountUsd} (${decision.confidence}) by ${decidedBy} -> HCS ${logged.hashscan}`)
  }
}
