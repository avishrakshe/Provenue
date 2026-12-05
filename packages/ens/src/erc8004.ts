/**
 * ERC-8004 identity discovery for an ENS agent name, verified in both directions (ENSIP-25):
 *   ENS name -> its Hedera address (ENSIP-11) -> `Registered` events in the IdentityRegistry for that owner
 *   -> for each agentId: does the ENS name carry `agent-registration[<7930 registry>][<agentId>] = "1"`, and does
 *      the registry's registration file name this ENS name back?
 * Only the registry address and chain are configuration; the agentId is discovered, never configured.
 */
import { type Address, createPublicClient, type Hex, http, keccak256, pad, parseAbi, toHex } from 'viem'
import { agentRegistrationKey } from './records'
import type { EnsReader } from './resolve'

/** Official ERC-8004 IdentityRegistry, same address on every testnet (github.com/erc-8004/erc-8004-contracts). */
export const ERC8004_TESTNET_IDENTITY_REGISTRY = '0x8004A818BFB912233c491871b3d84c89A494BD9e' as Address

const REGISTERED_TOPIC = keccak256(toHex('Registered(uint256,string,address)'))
const ABI = parseAbi(['function tokenURI(uint256) view returns (string)', 'function ownerOf(uint256) view returns (address)'])

export interface Erc8004Identity {
  readonly agentId: string
  readonly agentRegistry: string
  readonly owner: Address
  /** ENSIP-25: the ENS name confirms this registry entry. */
  readonly ensConfirms: boolean
  /** The registration file lists this ENS name as a service. */
  readonly fileNamesEns: boolean
  readonly services: readonly { name: string; endpoint: string }[]
}

export async function findErc8004Identity(p: {
  ens: EnsReader
  name: string
  owner: Address
  chainId: number
  registry?: Address
  rpcUrl: string
  /** Hedera mirror node REST base, e.g. https://testnet.mirrornode.hedera.com (event lookup by owner). */
  mirrorBase: string
}): Promise<Erc8004Identity | null> {
  const registry = p.registry ?? ERC8004_TESTNET_IDENTITY_REGISTRY
  // the mirror node only filters log topics within a timestamp, so: the owner's calls into the registry first,
  // then the Registered log (topic2 = owner) at each call's exact consensus timestamp
  const get = async <T>(path: string): Promise<T | null> => {
    const res = await fetch(`${p.mirrorBase}/api/v1${path}`).catch(() => null)
    return res?.ok ? ((await res.json()) as T) : null
  }
  const calls = await get<{ results?: { timestamp: string }[] }>(`/contracts/${registry}/results?from=${p.owner.toLowerCase()}&order=desc&limit=25`)
  const owner32 = pad(p.owner.toLowerCase() as Hex)
  const logs: { topics: Hex[] }[] = []
  for (const c of calls?.results ?? []) {
    const r = await get<{ logs?: { topics: Hex[] }[] }>(`/contracts/${registry}/results/logs?timestamp=${c.timestamp}&topic0=${REGISTERED_TOPIC}&topic2=${owner32}`)
    logs.push(...(r?.logs ?? []))
  }
  const client = createPublicClient({ transport: http(p.rpcUrl) })
  for (const l of logs) {
    const id = l.topics[1] ? BigInt(l.topics[1]) : null
    if (id === null) continue
    const [owner, uri] = await Promise.all([
      client.readContract({ address: registry, abi: ABI, functionName: 'ownerOf', args: [id] }).catch(() => null),
      client.readContract({ address: registry, abi: ABI, functionName: 'tokenURI', args: [id] }).catch(() => null),
    ])
    if (!owner || owner.toLowerCase() !== p.owner.toLowerCase()) continue // transferred away
    const file = parseRegistrationFile(uri)
    const services = file?.services ?? []
    const ensConfirms = (await p.ens.text(p.name, agentRegistrationKey({ chainId: BigInt(p.chainId), address: registry }, id.toString()))) === '1'
    const fileNamesEns = services.some((s) => s.name === 'ENS' && s.endpoint.toLowerCase() === p.name.toLowerCase())
    if (ensConfirms || fileNamesEns) {
      return { agentId: id.toString(), agentRegistry: `eip155:${p.chainId}:${registry}`, owner: owner as Address, ensConfirms, fileNamesEns, services }
    }
  }
  return null
}

function parseRegistrationFile(uri: string | null): { services?: { name: string; endpoint: string }[] } | null {
  if (!uri) return null
  try {
    if (uri.startsWith('data:application/json;base64,')) return JSON.parse(Buffer.from(uri.slice(29), 'base64').toString('utf8'))
    if (uri.startsWith('data:application/json,')) return JSON.parse(decodeURIComponent(uri.slice(22)))
  } catch {}
  return null
}

