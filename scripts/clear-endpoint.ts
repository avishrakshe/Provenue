/**
 * Removes an agent-endpoint record from a business's ENS name (sets it to ""), signed by the seller agent:
 * the seller keeps setText on agent-endpoint[*] even while custody holds the name (EAC delegation).
 *   pnpm tsx scripts/clear-endpoint.ts <label> [x402|mcp|web] [--dry]
 */
import { agentEndpointKey, dnsEncode, EnsReader } from '@provenue/ens'
import { PermissionedResolverImplAbi } from '@provenue/ens/abi/PermissionedResolverImpl'
import { createPublicClient, createWalletClient, type Hex, http, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const [label, proto = 'x402'] = process.argv.slice(2)
if (!label) throw new Error('usage: clear-endpoint.ts <label> [x402|mcp|web] [--dry]')
const dry = process.argv.includes('--dry')
const name = `${label}.${process.env.ENS_ROOT_NAME ?? 'provenue.eth'}`
const key = agentEndpointKey(proto)
const pub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) }) as PublicClient
const seller = privateKeyToAccount(process.env.SELLER_SEPOLIA_PRIVATE_KEY as Hex)
const ens = new EnsReader(pub)
const resolver = await ens.resolverOf(name)
if (!resolver) throw new Error(`${name} has no resolver`)
const before = await ens.text(name, key)
console.log(`${name}: resolver ${resolver}, ${key} = ${JSON.stringify(before)}`)
if (!before) process.exit(0)
const args = [dnsEncode(name), key, ''] as const
await pub.simulateContract({ address: resolver, abi: PermissionedResolverImplAbi, functionName: 'setText', args, account: seller })
console.log(`simulation: seller ${seller.address} may clear it`)
if (dry) process.exit(0)
const w = createWalletClient({ chain: sepolia, account: seller, transport: http(process.env.SEPOLIA_RPC_URL) })
const hash = await w.writeContract({ address: resolver, abi: PermissionedResolverImplAbi, functionName: 'setText', args })
const r = await pub.waitForTransactionReceipt({ hash })
console.log(`${r.status}: https://sepolia.etherscan.io/tx/${hash}`)
console.log(`now ${key} = ${JSON.stringify(await ens.text(name, key))}`)
