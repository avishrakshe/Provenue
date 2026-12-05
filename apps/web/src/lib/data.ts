import 'server-only'
import { AGENT_CONTEXT, agentEndpointKey, EnsReader, resolveAgent, sepoliaClient } from '@provenue/ens'
import { hashscanTopic, type HederaNetwork, MirrorClient } from '@provenue/hedera'
import { type LedgerEntry, pnl } from '@provenue/ledger'

/** Deployment-level settings only (which root name, which RPC). Agent facts come from ENS + HCS. */
export const settings = {
  root: process.env.ENS_ROOT_NAME ?? 'provenue.eth',
  network: (process.env.HEDERA_NETWORK ?? 'hedera:testnet') as HederaNetwork,
  sepoliaRpc: process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com',
  marketTopic: process.env.HCS_MARKET_TOPIC ?? '',
  decisionsTopic: process.env.HCS_DECISIONS_TOPIC ?? '',
  relayerTopic: process.env.HCS_RELAYER_TOPIC ?? '',
}
export const names = {
  auditor: `audit.${settings.root}`,
  holdco: `holdco.${settings.root}`,
  market: `market.${settings.root}`,
}
const hederaChain = settings.network === 'hedera:mainnet' ? 295 : 296

export const ens = () => new EnsReader(sepoliaClient(settings.sepoliaRpc))
export const mirror = () => new MirrorClient(settings.network)

export async function profile(name: string) {
  try {
    return await resolveAgent(ens(), name, hederaChain, ['x402', 'mcp', 'a2a', 'web'])
  } catch {
    return null
  }
}

export interface AuditorCard {
  name: string
  url: string
  payTo: string
  attestationSigner: string
  topics: { books: string; attestations: string }
  skills: { id: string; method: string; path: string; priceUsd: number }[]
}

/** audit.<root> -> agent-endpoint[x402] -> /.well-known/agent.json (topics, prices, payTo). */
export async function auditorCard(): Promise<{ endpoint: string | null; card: AuditorCard | null; error?: string }> {
  const endpoint = await ens().text(names.auditor, agentEndpointKey('x402')).catch(() => null)
  if (!endpoint) return { endpoint: null, card: null, error: `${names.auditor} has no agent-endpoint[x402] record` }
  try {
    const r = await fetch(`${endpoint.replace(/\/$/, '')}/.well-known/agent.json`, { next: { revalidate: 30 } })
    return { endpoint, card: (await r.json()) as AuditorCard }
  } catch (e) {
    return { endpoint, card: null, error: `auditor unreachable: ${(e as Error).message}` }
  }
}

export async function topicJson<T>(topic: string, type: string): Promise<(T & { hcsSequence: number; consensusTimestamp: string })[]> {
  if (!topic) return []
  const msgs = await mirror().topicMessages(topic).catch(() => [])
  const out: (T & { hcsSequence: number; consensusTimestamp: string })[] = []
  for (const m of msgs) {
    try {
      const j = JSON.parse(m.text)
      if (j.type === type) out.push({ ...j, hcsSequence: m.sequence, consensusTimestamp: m.consensusTimestamp })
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

export const usd = (micros: string | bigint | number) => `$${(Number(micros) / 1e6).toFixed(Number(micros) % 10000 === 0 ? 2 : 4)}`
