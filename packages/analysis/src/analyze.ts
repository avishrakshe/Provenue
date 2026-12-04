import { type AnalysisConfig, DEFAULT_CONFIG, isSystemAccount } from './config'
import type {
  AccountId,
  AssetInfo,
  AuditResult,
  Flag,
  FlagCode,
  PayerFinding,
  Snapshot,
  Transfer,
  Verdict,
} from './types'

const FLAG_ORDER: readonly FlagCode[] = [
  'SELF_FUNDED',
  'UNDECLARED_RELATED',
  'CREATED_BY_RELATED',
  'ROUND_TRIP',
  'FRESH_SINGLE_PURPOSE',
  'COMMON_FUNDER',
  'BOT_CADENCE',
]

/** Converts an amount in the asset's smallest unit to USD micros (floor). Unpriced assets count as 0. */
export function toUsdMicros(amount: bigint, asset: string, assets: Readonly<Record<string, AssetInfo>>): bigint {
  const info = assets[asset]
  if (!info || info.usdMicrosPerUnitDen === 0n) return 0n
  return (amount * info.usdMicrosPerUnitNum) / (info.usdMicrosPerUnitDen * 10n ** BigInt(info.decimals))
}

/** Direct funders of an account (oldest first), skipping system accounts. */
export function fundersOf(snapshot: Snapshot, account: AccountId, cfg: AnalysisConfig): AccountId[] {
  const out: AccountId[] = []
  for (const t of snapshot.funding[account] ?? []) {
    if (isSystemAccount(t.from) || t.from === account) continue
    if (!out.includes(t.from)) out.push(t.from)
    if (out.length >= cfg.fundersPerAccount) break
  }
  return out
}

/** An account with many distinct counterparties (exchange hot wallet, faucet) is never presumed an owner. */
export function isHub(snapshot: Snapshot, id: AccountId, cfg: AnalysisConfig = DEFAULT_CONFIG): boolean {
  return (snapshot.accounts[id]?.counterparties.length ?? 0) >= cfg.hubMinCounterparties
}

/**
 * Accounts presumed to own the subject: the one that created it and the one that first funded it,
 * unless they are hubs or system accounts.
 */
export function presumedOwners(snapshot: Snapshot, cfg: AnalysisConfig = DEFAULT_CONFIG): AccountId[] {
  const out: AccountId[] = []
  const creator = snapshot.accounts[snapshot.subject]?.createdBy
  const firstFunder = fundersOf(snapshot, snapshot.subject, cfg)[0]
  for (const id of [creator, firstFunder]) {
    if (id && !isSystemAccount(id) && !isHub(snapshot, id, cfg) && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * The subject's related set R: the subject, its declared (ENSIP-28) owned accounts, its presumed
 * owner (creator / first funder, if not a hub), and every account those created or originally funded
 * (first inbound funding transfer came from R), to a fixpoint.
 */
export function relatedSet(snapshot: Snapshot, cfg: AnalysisConfig = DEFAULT_CONFIG): Set<AccountId> {
  const r = new Set<AccountId>([snapshot.subject, ...snapshot.declaredOwned, ...presumedOwners(snapshot, cfg)])
  const candidates = new Set<AccountId>([
    ...Object.keys(snapshot.accounts),
    ...Object.keys(snapshot.funding),
    ...snapshot.subjectOutbound.map((t) => t.to),
  ])
  let changed = true
  while (changed) {
    changed = false
    for (const id of candidates) {
      if (r.has(id) || isSystemAccount(id) || isHub(snapshot, id, cfg)) continue
      const info = snapshot.accounts[id]
      const createdByRelated = info?.createdBy != null && r.has(info.createdBy)
      const first = fundersOf(snapshot, id, cfg)[0]
      const originallyFundedByRelated = first !== undefined && r.has(first)
      if (createdByRelated || originallyFundedByRelated) {
        r.add(id)
        changed = true
      }
    }
  }
  return r
}

/** Breadth-first walk up the funding graph; returns the path payer -> ... -> first hit in `targets`. */
export function findFundingPath(
  snapshot: Snapshot,
  start: AccountId,
  targets: ReadonlySet<AccountId>,
  cfg: AnalysisConfig,
): AccountId[] | null {
  const prev = new Map<AccountId, AccountId>()
  let frontier: AccountId[] = [start]
  const seen = new Set<AccountId>([start])
  for (let depth = 0; depth < cfg.ancestryDepth; depth++) {
    const next: AccountId[] = []
    for (const node of frontier) {
      for (const f of fundersOf(snapshot, node, cfg)) {
        if (seen.has(f)) continue
        seen.add(f)
        prev.set(f, node)
        if (targets.has(f)) {
          const path = [f]
          let cur = f
          while (prev.has(cur)) {
            cur = prev.get(cur)!
            path.unshift(cur)
          }
          return path
        }
        next.push(f)
      }
    }
    frontier = next
  }
  return null
}

function ancestors(snapshot: Snapshot, start: AccountId, cfg: AnalysisConfig): Set<AccountId> {
  const out = new Set<AccountId>()
  let frontier = [start]
  for (let depth = 0; depth < cfg.ancestryDepth; depth++) {
    const next: AccountId[] = []
    for (const node of frontier) {
      for (const f of fundersOf(snapshot, node, cfg)) {
        if (out.has(f) || f === start) continue
        out.add(f)
        next.push(f)
      }
    }
    frontier = next
  }
  return out
}

function intervalCv(ts: readonly number[]): number {
  if (ts.length < 3) return Number.POSITIVE_INFINITY
  const gaps: number[] = []
  for (let i = 1; i < ts.length; i++) gaps.push(ts[i]! - ts[i - 1]!)
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length
  if (mean <= 0) return 0
  const variance = gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length
  return Math.sqrt(variance) / mean
}

function bps(num: bigint, den: bigint): number {
  if (den === 0n) return 0
  return Number((num * 10_000n) / den)
}

/**
 * Pure audit: same snapshot + config, same result. Numbers here are the only numbers in the report;
 * the LLM narrative is written from this output and never changes it.
 */
export function analyze(snapshot: Snapshot, cfg: AnalysisConfig = DEFAULT_CONFIG): AuditResult {
  const r = relatedSet(snapshot, cfg)
  const declared = new Set([snapshot.subject, ...snapshot.declaredOwned])
  const undeclared = new Set([...r].filter((a) => !declared.has(a)))

  const payments = snapshot.payments
    .filter((t) => t.to === snapshot.subject && t.ts >= snapshot.window.from && t.ts <= snapshot.window.to)
    .slice()
    .sort((a, b) => a.ts - b.ts || (a.txId < b.txId ? -1 : 1))

  const byPayer = new Map<AccountId, Transfer[]>()
  for (const p of payments) {
    const list = byPayer.get(p.from) ?? []
    list.push(p)
    byPayer.set(p.from, list)
  }

  // COMMON_FUNDER: direct funders shared by >= k payers, unrelated and recently created.
  const funderToPayers = new Map<AccountId, Set<AccountId>>()
  for (const payer of byPayer.keys()) {
    for (const f of fundersOf(snapshot, payer, cfg)) {
      if (r.has(f)) continue
      const s = funderToPayers.get(f) ?? new Set()
      s.add(payer)
      funderToPayers.set(f, s)
    }
  }
  const suspiciousFunders = new Map<AccountId, Set<AccountId>>()
  for (const [f, payers] of funderToPayers) {
    if (payers.size < cfg.commonFunderMinPayers) continue
    const created = snapshot.accounts[f]?.createdTs
    if (created == null) continue
    if (snapshot.window.from - created < cfg.commonFunderMaxAgeSec) suspiciousFunders.set(f, payers)
  }

  const usd = (t: Transfer) => toUsdMicros(t.amount, t.asset, snapshot.assets)
  const excluding = new Set(cfg.excluding)
  const findings: PayerFinding[] = []

  for (const [payer, list] of byPayer) {
    const flags: Flag[] = []
    const add = (code: FlagCode, evidence: string, path?: readonly string[]) => {
      if (!flags.some((f) => f.code === code)) flags.push({ code, evidence, ...(path ? { path } : {}) })
    }

    // SELF_FUNDED
    if (r.has(payer)) {
      add('SELF_FUNDED', `payer ${payer} is in the subject's related set`, [payer])
      if (undeclared.has(payer)) add('UNDECLARED_RELATED', `${payer} is related but not declared (ENSIP-28)`, [payer])
    } else {
      const path = findFundingPath(snapshot, payer, r, cfg)
      if (path) {
        const hit = path[path.length - 1]!
        add('SELF_FUNDED', `funding ancestry reaches related account ${hit} in ${path.length - 1} hop(s)`, path)
        if (undeclared.has(hit)) add('UNDECLARED_RELATED', `${hit} is related but not declared (ENSIP-28)`, path)
      }
    }

    // CREATED_BY_RELATED
    const info = snapshot.accounts[payer]
    if (info?.createdBy && r.has(info.createdBy)) {
      add('CREATED_BY_RELATED', `${payer} was created by related account ${info.createdBy}`, [
        payer,
        info.createdBy,
      ])
    } else {
      for (const f of fundersOf(snapshot, payer, cfg)) {
        const fi = snapshot.accounts[f]
        if (fi?.createdBy && r.has(fi.createdBy)) {
          add('CREATED_BY_RELATED', `funder ${f} was created by related account ${fi.createdBy}`, [
            payer,
            f,
            fi.createdBy,
          ])
          break
        }
      }
    }

    // ROUND_TRIP: the subject sent money to the payer (or its ancestry) shortly before being paid.
    const anc = ancestors(snapshot, payer, cfg)
    anc.add(payer)
    for (const p of list) {
      const out = snapshot.subjectOutbound.find(
        (o) =>
          anc.has(o.to) && o.ts <= p.ts && p.ts - o.ts <= cfg.roundTripWindowSec && usd(o) * 2n >= usd(p),
      )
      if (out) {
        add(
          'ROUND_TRIP',
          `subject sent ${out.amount} ${out.asset} to ${out.to} (${out.txId}) ${Math.round(p.ts - out.ts)}s before payment ${p.txId}`,
          [snapshot.subject, out.to, payer, snapshot.subject],
        )
        break
      }
    }

    // FRESH_SINGLE_PURPOSE
    const firstTs = list[0]!.ts
    if (info?.createdTs != null && firstTs - info.createdTs < cfg.freshAccountSec) {
      const funders = new Set(fundersOf(snapshot, payer, cfg))
      const others = info.counterparties.filter(
        (c) => c !== snapshot.subject && c !== payer && !funders.has(c) && !isSystemAccount(c),
      )
      if (others.length === 0) {
        const hours = Math.round((firstTs - info.createdTs) / 360) / 10
        add('FRESH_SINGLE_PURPOSE', `created ${hours}h before its first payment; no other counterparties`)
      }
    }

    // COMMON_FUNDER
    for (const [f, payers] of suspiciousFunders) {
      if (payers.has(payer)) {
        add('COMMON_FUNDER', `funder ${f} (recently created) also funded ${payers.size - 1} other payer(s)`, [
          payer,
          f,
        ])
        break
      }
    }

    // BOT_CADENCE
    if (list.length >= cfg.botMinPayments) {
      const sameAmount = list.every((p) => p.amount === list[0]!.amount && p.asset === list[0]!.asset)
      const cv = intervalCv(list.map((p) => p.ts))
      if (sameAmount && cv < cfg.botMaxIntervalCv) {
        add('BOT_CADENCE', `${list.length} identical payments at near-constant intervals (CV ${cv.toFixed(3)})`)
      }
    }

    flags.sort((a, b) => FLAG_ORDER.indexOf(a.code) - FLAG_ORDER.indexOf(b.code))
    const total = list.reduce((a, p) => a + usd(p), 0n)
    findings.push({
      payer,
      payments: list.length,
      totalUsdMicros: total,
      flags,
      verified: !flags.some((f) => excluding.has(f.code)),
    })
  }

  findings.sort((a, b) =>
    a.totalUsdMicros === b.totalUsdMicros
      ? a.payer < b.payer
        ? -1
        : 1
      : a.totalUsdMicros > b.totalUsdMicros
        ? -1
        : 1,
  )

  const total = findings.reduce((a, f) => a + f.totalUsdMicros, 0n)
  const verified = findings.filter((f) => f.verified).reduce((a, f) => a + f.totalUsdMicros, 0n)

  // Concentration (HHI in bps of 10_000).
  let hhi = 0
  let top = 0
  for (const f of findings) {
    const share = bps(f.totalUsdMicros, total)
    hhi += Math.round((share * share) / 10_000)
    top = Math.max(top, share)
  }

  let score = 0
  let verdict: Verdict = 'NO_REVENUE'
  if (total > 0n) {
    // Weighted credit: each payer's revenue x prod(1 - w_flag).
    let credit = 0
    for (const f of findings) {
      const keep = f.flags.reduce((k, fl) => k * (1 - (cfg.weights[fl.code] ?? 0)), 1)
      credit += Number(f.totalUsdMicros) * Math.max(0, keep)
    }
    const base = (100 * credit) / Number(total)
    const concPenalty =
      hhi > cfg.concentrationHhiFloorBps
        ? (cfg.concentrationPenaltyMax * (hhi - cfg.concentrationHhiFloorBps)) /
          (10_000 - cfg.concentrationHhiFloorBps)
        : 0
    const undeclaredPenalty = Math.min(cfg.undeclaredPenaltyCap, undeclared.size * cfg.undeclaredPenalty)
    score = Math.max(0, Math.min(100, Math.round(base - concPenalty - undeclaredPenalty)))
    verdict = score >= cfg.verdictRealMin ? 'REAL' : score < cfg.verdictFakeBelow ? 'FAKE' : 'MIXED'
  }

  return {
    subject: snapshot.subject,
    window: snapshot.window,
    totalRevenueUsdMicros: total,
    verifiedExternalRevenueUsdMicros: verified,
    verifiedShareBps: bps(verified, total),
    authenticityScore: score,
    verdict,
    payerCount: findings.length,
    paymentCount: payments.length,
    concentration: { hhiBps: hhi, topPayerShareBps: top },
    relatedSet: [...r].sort(),
    undeclaredRelated: [...undeclared].sort(),
    payers: findings,
    configVersion: cfg.version,
  }
}
