/**
 * holdco's portfolio on Ethereum, governed by its Bloxchain Deed Vault.
 *
 * Every business holdco acquires ends up with its ENS name inside the vault's DeedHolder (the relayer
 * delivers it there when an earn-out settles). From then on holdco operates the name, but only by asking:
 *   1. each tick holdco compares the name's public records with what they should say,
 *   2. if one is wrong it signs a request with its HOLDCO_REQUESTER key (sign-only: it cannot execute,
 *      and it has no permission at all to move a name) and queues it on the HCS decision topic,
 *   3. a person reviews it (scripts/vault-review.ts): approve = the vault's broadcaster submits it and
 *      the vault re-checks role, function and target allowlist on-chain; reject = holdco stops asking,
 *   4. holdco reads the outcome back next tick.
 * One request is open at a time: the vault orders meta-transactions by a per-signer nonce.
 */
import type { Client } from '@hiero-ledger/sdk'
import { dnsEncode, ENS_SEPOLIA_V2, type EnsReader } from '@provenue/ens'
import { ETHRegistryAbi } from '@provenue/ens/abi/ETHRegistry'
import { hashscanTopic, type HederaNetwork, publish } from '@provenue/hedera'
import { canonical } from '@provenue/ledger'
import { encodeSetText, metaToWire, requestCall, SEL, signerNonce } from '@provenue/vault'
import { type Address, createWalletClient, type Hex, http, keccak256, type PublicClient, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'

export const AGENT_CONTEXT = 'agent-context'
const REQUEST = 'provenue.vault.request'
const REVIEW = 'provenue.vault.review'
/** How long a reviewer has to approve a request before the vault refuses it. */
const TTL_SECONDS = 7n * 24n * 3600n

export interface VaultRequest {
  readonly type: typeof REQUEST
  readonly v: 1
  readonly agent: string
  readonly vault: Address
  readonly chainId: number
  readonly name: string
  readonly resolver: Address
  readonly call: { fn: 'setText'; key: string; value: string; previous: string | null }
  readonly reason: string
  readonly nonce: string
  readonly deadline: number
  readonly signer: Address
  readonly signed: unknown
}
export interface VaultReview {
  readonly type: typeof REVIEW
  readonly v: 1
  readonly request: number
  readonly verdict: 'approved' | 'rejected' | 'failed'
  readonly tx?: string
  readonly error?: string
  readonly note?: string
}
export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'failed' | 'expired' | 'used'

/** What an acquired name's agent-context should say while holdco owns it. */
export function deedContext(p: { holdco: string; vault: Address }): string {
  return (
    `Owned by ${p.holdco} through a Bloxchain Deed Vault (${p.vault}, Sepolia). ` +
    'holdco can only request changes to these records; a person approves each one, and the name can only leave the vault after a time lock.'
  )
}

/**
 * Status of a queued request. A reviewer's verdict wins; otherwise a vault nonce past the request's means it
 * was used outside the queue (for example imported into the Bloxchain Platform), and a passed deadline
 * means nobody approved it in time.
 */
export function requestStatus(r: { nonce: string; deadline: number }, review: VaultReview | undefined, vaultNonce: bigint, now: number): RequestStatus {
  if (review) return review.verdict
  if (vaultNonce > BigInt(r.nonce)) return 'used'
  if (now > r.deadline) return 'expired'
  return 'pending'
}

export type DeedAction =
  | { kind: 'in-sync' }
  | { kind: 'waiting'; seq: number }
  | { kind: 'declined'; seq: number }
  | { kind: 'request' }

/** Whether holdco should ask for a record change now. */
export function nextDeedAction(
  want: { name: string; key: string; value: string },
  current: string | null,
  queue: readonly { seq: number; req: Pick<VaultRequest, 'name' | 'call'>; status: RequestStatus }[],
): DeedAction {
  if (current === want.value) return { kind: 'in-sync' }
  // the vault takes one meta-transaction per nonce: never sign a second while one is open
  const open = queue.find((q) => q.status === 'pending')
  if (open) return { kind: 'waiting', seq: open.seq }
  // a person said no to exactly this change: do not ask again
  const declined = [...queue].reverse().find((q) => q.status === 'rejected' && q.req.name === want.name && q.req.call.key === want.key && q.req.call.value === want.value)
  if (declined) return { kind: 'declined', seq: declined.seq }
  return { kind: 'request' }
}

export interface DeedsConfig {
  readonly name: string
  readonly network: HederaNetwork
  readonly accountId: string
  readonly decisionsTopic: string
  readonly vault: Address | null
  readonly deedHolder: Address | null
  readonly requesterKey: Hex | null
  /** The person who reviews vault requests (their Hedera account signs the verdicts). */
  readonly reviewerAccountId: string
  /** HCS topic for the reviewer's verdicts (its submit key is the reviewer's). */
  readonly reviewTopic: string
  /** Names the vault holds, besides those the relayer delivered to holdco. */
  readonly deeds: readonly string[]
}

export function deedsConfig(env: NodeJS.ProcessEnv, base: { name: string; network: HederaNetwork; accountId: string; decisionsTopic: string; treasuryAccountId: string; nameHolder: string }): DeedsConfig {
  const v = (k: string) => env[k]?.trim() || ''
  return {
    ...base,
    vault: (v('VAULT_ADDRESS') || null) as Address | null,
    deedHolder: (v('HOLDCO_NAME_HOLDER') || base.nameHolder || null) as Address | null,
    requesterKey: (v('HOLDCO_REQUESTER_PRIVATE_KEY') || null) as Hex | null,
    reviewerAccountId: v('VAULT_REVIEWER_ACCOUNT_ID') || base.treasuryAccountId,
    reviewTopic: v('HCS_VAULT_REVIEW_TOPIC'),
    deeds: v('HOLDCO_DEEDS').split(',').map((s) => s.trim()).filter(Boolean),
  }
}

interface Mirror {
  topicMessages(topic: string): Promise<{ sequence: number; payer: string; text: string }[]>
}

/**
 * holdco's vault requests (HCS decision topic, which only holdco's key can write) and the reviewer's
 * verdicts (the review topic, which only the reviewer's key can write). Payers are checked as well.
 */
export async function readQueue(mirror: Mirror, t: { decisions: string; reviews: string }, holdcoAccount: string, reviewerAccount: string) {
  const requests: { seq: number; req: VaultRequest }[] = []
  const reviews = new Map<number, VaultReview>()
  const [dm, rm] = await Promise.all([mirror.topicMessages(t.decisions), t.reviews ? mirror.topicMessages(t.reviews) : Promise.resolve([])])
  for (const m of dm) {
    try {
      const j = JSON.parse(m.text) as { type?: string }
      if (j.type === REQUEST && m.payer === holdcoAccount) requests.push({ seq: m.sequence, req: j as VaultRequest })
    } catch {}
  }
  for (const m of rm) {
    try {
      const j = JSON.parse(m.text) as { type?: string }
      if (j.type === REVIEW && m.payer === reviewerAccount) reviews.set((j as VaultReview).request, j as VaultReview)
    } catch {}
  }
  return { requests, reviews }
}

/** Names holdco holds: configured ones plus those the relayer delivered to holdco, kept only if the DeedHolder owns them now. */
async function heldNames(c: DeedsConfig, pc: PublicClient, mirror: Mirror, relayerTopic: string, marketTopic: string): Promise<string[]> {
  const names = new Set(c.deeds)
  if (relayerTopic && marketTopic) {
    const listings = new Map<string, string>()
    for (const m of await mirror.topicMessages(marketTopic).catch(() => [])) {
      try {
        const j = JSON.parse(m.text) as { type?: string; listingId?: string; ensName?: string }
        if (j.type === 'provenue.market.listing' && j.listingId && j.ensName) listings.set(j.listingId, j.ensName)
      } catch {}
    }
    for (const m of await mirror.topicMessages(relayerTopic).catch(() => [])) {
      try {
        const j = JSON.parse(m.text) as { action?: string; listingId?: string; toBuyer?: boolean }
        if (j.action === 'release.intent' && j.toBuyer && j.listingId && listings.has(j.listingId)) names.add(listings.get(j.listingId)!)
      } catch {}
    }
  }
  const held: string[] = []
  for (const name of names) {
    const label = name.split('.')[0]!
    try {
      const tokenId = (await pc.readContract({ address: ENS_SEPOLIA_V2.ETHRegistry, abi: ETHRegistryAbi, functionName: 'getTokenId', args: [BigInt(keccak256(toHex(label)))] })) as bigint
      const owner = (await pc.readContract({ address: ENS_SEPOLIA_V2.ETHRegistry, abi: ETHRegistryAbi, functionName: 'ownerOf', args: [tokenId] })) as Address
      if (owner.toLowerCase() === c.deedHolder!.toLowerCase()) held.push(name)
    } catch {}
  }
  return held
}

/** One pass over the portfolio. Returns what it did per name (also logged). */
export async function governDeeds(
  c: DeedsConfig,
  deps: { hiero: Client; mirror: Mirror; ens: EnsReader; relayerTopic: string; marketTopic: string },
  log: (...a: unknown[]) => void = console.log,
) {
  if (!c.vault || !c.deedHolder || !c.requesterKey) {
    log('[deeds] vault not configured (VAULT_ADDRESS, HOLDCO_NAME_HOLDER, HOLDCO_REQUESTER_PRIVATE_KEY): skipping')
    return []
  }
  const pc = deps.ens.client
  const ctx = { publicClient: pc, chain: sepolia, vault: c.vault }
  const requester = createWalletClient({ account: privateKeyToAccount(c.requesterKey), chain: sepolia, transport: http(pc.transport.url as string | undefined) })
  const signer = requester.account.address

  const [names, { requests, reviews }, nonce] = await Promise.all([
    heldNames(c, pc, deps.mirror, deps.relayerTopic, deps.marketTopic),
    readQueue(deps.mirror, { decisions: c.decisionsTopic, reviews: c.reviewTopic }, c.accountId, c.reviewerAccountId),
    signerNonce(ctx, requester, signer),
  ])
  const now = Math.floor(Date.now() / 1000)
  const queue = requests.map(({ seq, req }) => ({ seq, req, status: requestStatus(req, reviews.get(seq), nonce, now) }))
  log(`[deeds] vault ${c.vault}: ${names.length} name(s) held, ${queue.filter((q) => q.status === 'pending').length} request(s) awaiting review`)

  const out: { name: string; action: DeedAction['kind']; seq?: number }[] = []
  for (const name of names) {
    const want = { name, key: AGENT_CONTEXT, value: deedContext({ holdco: c.name, vault: c.vault }) }
    const current = await deps.ens.text(name, AGENT_CONTEXT)
    const action = nextDeedAction(want, current, queue)
    if (action.kind !== 'request') {
      log(`[deeds] ${name}: ${action.kind}${'seq' in action ? ` (request HCS #${action.seq})` : ''}`)
      out.push({ name, action: action.kind, seq: 'seq' in action ? action.seq : undefined })
      continue
    }
    const resolver = await deps.ens.resolverOf(name)
    if (!resolver) {
      log(`[deeds] ${name}: no resolver, cannot request a record change`)
      continue
    }
    const signed = await requestCall(ctx, requester, { target: resolver, selector: SEL.ensSetText, params: encodeSetText(dnsEncode(name), want.key, want.value) }, TTL_SECONDS)
    const msg: VaultRequest = {
      type: REQUEST,
      v: 1,
      agent: c.name,
      vault: c.vault,
      chainId: sepolia.id,
      name,
      resolver,
      call: { fn: 'setText', key: want.key, value: want.value, previous: current },
      reason: 'holdco owns this name: its public description must say who owns it and how it is governed',
      nonce: signed.params.nonce.toString(),
      deadline: Number(signed.params.deadline),
      signer,
      signed: metaToWire(signed),
    }
    const p = await publish(deps.hiero, c.decisionsTopic, canonical(msg))
    log(`[deeds] ${name}: requested ${want.key} change, awaiting review -> ${hashscanTopic(c.network, c.decisionsTopic, p.sequence)}`)
    out.push({ name, action: 'request', seq: p.sequence })
    // one open request at a time (nonce order)
    break
  }
  return out
}
