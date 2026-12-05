/**
 * Discovery client: resolve an agent's ENS name -> endpoints, payment preference, Hedera address,
 * owned accounts. Everything is read live through the ENSv2 Universal Resolver on Sepolia; nothing
 * about an agent is hard-coded in Provenue's agents or UI.
 */
import {
  type Address,
  createPublicClient,
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  type Hex,
  http,
  namehash,
  parseAbi,
  parseAbiParameters,
  type PublicClient,
  toHex,
  verifyTypedData,
} from 'viem'
import { sepolia } from 'viem/chains'
import { normalize } from 'viem/ens'
import { ENS_SEPOLIA_V2 } from './deployments.generated'
import { decodePaymentPreference, type InteropAddress, longZeroToHedera } from './erc7930'
import { AGENT_CONTEXT, agentEndpointKey, evmCoinType, ownedAccountConsent, ownedAccountProofKey, ownedAccountsKey, PAYMENT_PREFERENCE } from './records'

export const RESOLVER_ABI = parseAbi([
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
  'function text(bytes32 node, string key) view returns (string)',
  'function data(bytes32 node, string key) view returns (bytes)',
])
const UR_ABI = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes result, address resolver)'])

export function dnsEncode(name: string): Hex {
  const parts = normalize(name).split('.').filter(Boolean)
  const bytes: number[] = []
  for (const p of parts) {
    const b = new TextEncoder().encode(p)
    if (b.length > 255) throw new Error('label too long')
    bytes.push(b.length, ...b)
  }
  bytes.push(0)
  return toHex(Uint8Array.from(bytes))
}

export function sepoliaClient(rpcUrl?: string): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(rpcUrl) }) as PublicClient
}

export class EnsReader {
  readonly universalResolver: Address
  constructor(
    readonly client: PublicClient,
    universalResolver: Address = ENS_SEPOLIA_V2.UpgradableUniversalResolverProxy,
  ) {
    this.universalResolver = universalResolver
  }

  private async call<F extends 'addr' | 'text' | 'data'>(name: string, fn: F, args: readonly unknown[]): Promise<Hex | null> {
    const node = namehash(normalize(name))
    const data = encodeFunctionData({ abi: RESOLVER_ABI, functionName: fn, args: [node, ...args] } as never)
    try {
      const [result] = (await this.client.readContract({
        address: this.universalResolver,
        abi: UR_ABI,
        functionName: 'resolve',
        args: [dnsEncode(name), data],
      } as never)) as readonly [Hex, Address]
      return result
    } catch {
      return null
    }
  }

  /** The resolver serving `name` (the Universal Resolver returns it alongside any record lookup). */
  async resolverOf(name: string): Promise<Address | null> {
    const node = namehash(normalize(name))
    const data = encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'text', args: [node, 'description'] } as never)
    try {
      const [, resolver] = (await this.client.readContract({
        address: this.universalResolver,
        abi: UR_ABI,
        functionName: 'resolve',
        args: [dnsEncode(name), data],
      } as never)) as readonly [Hex, Address]
      return resolver
    } catch {
      return null
    }
  }

  async text(name: string, key: string): Promise<string | null> {
    const r = await this.call(name, 'text', [key])
    if (!r || r === '0x') return null
    const v = decodeFunctionResult({ abi: RESOLVER_ABI, functionName: 'text', data: r }) as string
    return v === '' ? null : v
  }

  async data(name: string, key: string): Promise<Hex | null> {
    const r = await this.call(name, 'data', [key])
    if (!r || r === '0x') return null
    const v = decodeFunctionResult({ abi: RESOLVER_ABI, functionName: 'data', data: r }) as Hex
    return v === '0x' ? null : v
  }

  async addr(name: string, coinType: bigint): Promise<Hex | null> {
    const r = await this.call(name, 'addr', [coinType])
    if (!r || r === '0x') return null
    const v = decodeFunctionResult({ abi: RESOLVER_ABI, functionName: 'addr', data: r }) as Hex
    return v === '0x' ? null : v
  }
}

export interface AgentProfile {
  readonly name: string
  readonly context: string | null
  readonly description: string | null
  readonly endpoints: Readonly<Record<string, string>>
  readonly paymentPreference: readonly InteropAddress[] | null
  /** EVM address of the agent's Hedera account (ENSIP-11 coin type for the Hedera chain). */
  readonly hederaEvmAddress: Hex | null
  /** `0.0.x` when the address is a long-zero address; otherwise resolve via the mirror node. */
  readonly hederaAccountHint: string | null
  /** ENSIP-28 owned accounts on the Hedera chain (EVM addresses). */
  readonly ownedAccounts: readonly Address[]
  /** ENSIP-28 consent proof of each owned account, checked against the EIP-712 signature and its expiry. */
  readonly ownedAccountConsent: Readonly<Record<Address, OwnedAccountConsent>>
}

export type OwnedAccountConsent =
  | { status: 'valid'; expiresAt: bigint }
  | { status: 'expired'; expiresAt: bigint }
  | { status: 'missing' }
  | { status: 'invalid' }

/** Reads `accounts[<chain>][<account>]` and checks the account really signed consent for this name (ENSIP-28). */
export async function verifyOwnedAccountConsent(
  ens: EnsReader,
  name: string,
  accountChainId: bigint,
  account: Address,
  recordsChainId: number = sepolia.id,
  now: bigint = BigInt(Math.floor(Date.now() / 1000)),
): Promise<OwnedAccountConsent> {
  const proof = await ens.data(name, ownedAccountProofKey(accountChainId, account))
  if (!proof) return { status: 'missing' }
  let expiresAt: bigint
  let signature: Hex
  try {
    ;[expiresAt, signature] = decodeAbiParameters(parseAbiParameters('uint256, bytes'), proof) as [bigint, Hex]
  } catch {
    return { status: 'invalid' }
  }
  const ok = await verifyTypedData({
    address: account,
    ...ownedAccountConsent({ name: normalize(name), recordsChainId, accountChainId, account, expiresAt }),
    signature,
  }).catch(() => false)
  if (!ok) return { status: 'invalid' }
  return expiresAt > now ? { status: 'valid', expiresAt } : { status: 'expired', expiresAt }
}

export async function resolveAgent(
  ens: EnsReader,
  name: string,
  hederaChainId: 295 | 296,
  protocols: readonly string[] = ['x402', 'mcp', 'a2a', 'web'],
): Promise<AgentProfile> {
  const [context, description, pref, addr, owned, ...eps] = await Promise.all([
    ens.text(name, AGENT_CONTEXT),
    ens.text(name, 'description'),
    ens.data(name, PAYMENT_PREFERENCE),
    ens.addr(name, evmCoinType(hederaChainId)),
    ens.data(name, ownedAccountsKey(hederaChainId)),
    ...protocols.map((p) => ens.text(name, agentEndpointKey(p))),
  ])
  const endpoints: Record<string, string> = {}
  protocols.forEach((p, i) => {
    const v = eps[i]
    if (v) endpoints[p] = v
  })
  let ownedAccounts: Address[] = []
  if (owned && owned.length >= 66 && (owned.length - 2) % 64 === 0) {
    const n = (owned.length - 2) / 64
    ownedAccounts = decodeAbiParameters(
      Array.from({ length: n }, () => ({ type: 'address' as const })),
      owned,
    ) as Address[]
  }
  const consents = await Promise.all(ownedAccounts.map((a) => verifyOwnedAccountConsent(ens, name, BigInt(hederaChainId), a)))
  const ownedAccountConsent = Object.fromEntries(ownedAccounts.map((a, i) => [a, consents[i]!])) as Record<Address, OwnedAccountConsent>
  return {
    name,
    context,
    description,
    endpoints,
    paymentPreference: pref ? decodePaymentPreference(pref) : null,
    hederaEvmAddress: addr,
    hederaAccountHint: addr ? longZeroToHedera(addr) : null,
    ownedAccounts,
    ownedAccountConsent,
  }
}
