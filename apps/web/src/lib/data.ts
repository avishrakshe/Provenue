import 'server-only'
import { AGENT_CONTEXT, agentEndpointKey, EnsReader, findErc8004Identity, resolveAgent, sepoliaClient } from '@provenue/ens'
import { hashscanTopic, type HederaNetwork, MirrorClient } from '@provenue/hedera'
import { type LedgerEntry, pnl } from '@provenue/ledger'

/** Deployment-level settings only (which root name, which RPC). Agent facts come from ENS + HCS. */
export const settings = {
  root: process.env.ENS_ROOT_NAME ?? 'provenue.eth',
  network: (process.env.HEDERA_NETWORK ?? 'hedera:testnet') as HederaNetwork,
  sepoliaRpc: process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com',
  marketTopic: process.env.HCS_MARKET_TOPIC?.trim() ?? '',
  decisionsTopic: process.env.HCS_DECISIONS_TOPIC?.trim() ?? '',
  relayerTopic: process.env.HCS_RELAYER_TOPIC?.trim() ?? '',
  /** ProvenueCustody on Sepolia (holds a business's ENS name during a sale). */
  custody: process.env.CUSTODY_ADDRESS ?? '',
}
export const names = {
  auditor: `audit.${settings.root}`,
  holdco: `holdco.${settings.root}`,
  market: `market.${settings.root}`,
}
const hederaChain = settings.network === 'hedera:mainnet' ? 295 : 296

export const ens = () => new EnsReader(sepoliaClient(settings.sepoliaRpc))
export const mirror = () => new MirrorClient(settings.network)

/** ERC-8004 identity of an agent name, discovered from its Hedera address and verified both ways (ENSIP-25). */
export async function agentIdentity(name: string, owner: `0x${string}` | null) {
  if (!owner) return null
  const testnet = settings.network === 'hedera:testnet'
  try {
    return await findErc8004Identity({
      ens: ens(),
      name,
      owner,
      chainId: hederaChain,
      registry: (process.env.ERC8004_REGISTRY?.trim() || undefined) as `0x${string}` | undefined,
      rpcUrl: testnet ? 'https://testnet.hashio.io/api' : 'https://mainnet.hashio.io/api',
      mirrorBase: testnet ? 'https://testnet.mirrornode.hedera.com' : 'https://mainnet.mirrornode.hedera.com',
    })
  } catch {
    return null
  }
}

export async function profile(name: string) {
  try {
    return await resolveAgent(ens(), name, hederaChain, ['x402', 'mcp', 'a2a', 'web'])
  } catch {
    return null
  }
}

export interface AuditorCard {
  name: string
  description?: string
  url: string
  network?: string
  payTo: string
  attestationSigner: string
  methodology?: string
  topics: { books: string; attestations: string }
  skills: { id: string; method: string; path: string; priceUsd: number; payment?: string }[]
  directory?: string
}

/** The machine-readable agent card an x402 endpoint publishes at /.well-known/agent.json. */
export const agentCardUrl = (endpoint: string) => `${endpoint.replace(/\/$/, '')}/.well-known/agent.json`

export async function agentCardAt(endpoint: string): Promise<AuditorCard | null> {
  try {
    const r = await fetch(agentCardUrl(endpoint), { next: { revalidate: 30 } })
    return r.ok ? ((await r.json()) as AuditorCard) : null
  } catch {
    return null
  }
}

/** audit.<root> -> agent-endpoint[x402] -> /.well-known/agent.json (topics, prices, payTo). */
export async function auditorCard(): Promise<{ endpoint: string | null; card: AuditorCard | null; error?: string }> {
  const endpoint = await ens().text(names.auditor, agentEndpointKey('x402')).catch(() => null)
  if (!endpoint) return { endpoint: null, card: null, error: `${names.auditor} has no agent-endpoint[x402] record` }
  const card = await agentCardAt(endpoint)
  return card ? { endpoint, card } : { endpoint, card: null, error: 'auditor unreachable' }
}

/** Messages of one type from an HCS topic. `payer` is the Hedera account that paid for (wrote) each one. */
export async function topicJson<T>(topic: string, type: string): Promise<(T & { hcsSequence: number; consensusTimestamp: string; payer: string })[]> {
  if (!topic) return []
  const msgs = await mirror().topicMessages(topic).catch(() => [])
  const out: (T & { hcsSequence: number; consensusTimestamp: string; payer: string })[] = []
  for (const m of msgs) {
    try {
      const j = JSON.parse(m.text)
      if (j.type === type) out.push({ ...j, hcsSequence: m.sequence, consensusTimestamp: m.consensusTimestamp, payer: m.payer })
    } catch {}
  }
  return out
}

export async function books(topic: string, agent: string) {
  const entries = (await topicJson<{ entry: LedgerEntry }>(topic, 'provenue.books.entry')).filter((x) => x.entry.agent === agent)
  const anchors = (await topicJson<{ agent: string; index: number; fromSeq: number; toSeq: number; root: string; count: number }>(topic, 'provenue.books.batch')).filter(
    (a) => a.agent === agent,
  )
  const rows = entries.map((e) => ({ ...e.entry, hcsSequence: e.hcsSequence }))
  return { rows, anchors, pnl: pnl(rows), hashscan: hashscanTopic(settings.network, topic) }
}

export interface Attestation {
  subject: string
  name: string | null
  verdict: string
  score: number
  verifiedUsdMicros: string
  totalUsdMicros: string
  reportHash: string
  window: { from: number; to: number }
}
export const attestations = (topic: string) => topicJson<Attestation>(topic, 'provenue.audit.attestation')

export async function agentContext(name: string) {
  return ens().text(name, AGENT_CONTEXT).catch(() => null)
}

/** HBAR balance and account id of a Hedera account given by EVM address or 0.0.x (null if unknown). */
export async function hbarAccount(evmOrId: string | null | undefined) {
  if (!evmOrId) return null
  const m = mirror()
  const id = await m.accountIdFor(evmOrId).catch(() => null)
  if (!id) return null
  const a = (await m.account(id).catch(() => null)) as { balance?: { balance?: number } } | null
  return { id, hbar: (a?.balance?.balance ?? 0) / 1e8 }
}

/** Message count and latest consensus time of an HCS topic. */
export async function topicActivity(topic: string) {
  if (!topic) return null
  const msgs = await mirror().topicMessages(topic).catch(() => null)
  if (!msgs) return null
  const last = msgs.at(-1)
  return { count: msgs.length, last: last ? new Date(Number(last.consensusTimestamp.split('.')[0]) * 1000) : null, hashscan: hashscanTopic(settings.network, topic) }
}

export function ago(d: Date | null | undefined) {
  if (!d) return 'never'
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000))
  if (s < 90) return `${s}s ago`
  if (s < 5400) return `${Math.round(s / 60)} min ago`
  if (s < 172800) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

export const usd = (micros: string | bigint | number) => `$${(Number(micros) / 1e6).toFixed(Number(micros) % 10000 === 0 ? 2 : 4)}`
