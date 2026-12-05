/**
 * The seller quietly delegates a role on its name after listing it. ENSv2 regenerates the token id,
 * so the listing (bound to the token id at listing time) becomes STALE.
 *   pnpm tsx scripts/role-change.ts <label>
 */
import { UserRegistryImplAbi } from '@provenue/ens/abi/UserRegistryImpl'
import { type Address, createPublicClient, createWalletClient, type Hex, http, keccak256, type PublicClient, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const label = process.argv[2]!
const rpc = process.env.SEPOLIA_RPC_URL
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient
const seller = createWalletClient({ chain: sepolia, account: privateKeyToAccount(process.env.SELLER_SEPOLIA_PRIVATE_KEY as Hex), transport: http(rpc) })
const registry = process.env.ENS_USER_REGISTRY as Address
const lh = BigInt(keccak256(toHex(label)))
const before = await pub.readContract({ address: registry, abi: UserRegistryImplAbi, functionName: 'getTokenId', args: [lh] })
const someoneElse = '0x000000000000000000000000000000000000c0de' as Address
const hash = await seller.writeContract({ address: registry, abi: UserRegistryImplAbi, functionName: 'grantRoles', args: [lh, 1n << 24n, someoneElse] })
await pub.waitForTransactionReceipt({ hash, timeout: 600_000 })
await new Promise((r) => setTimeout(r, 12_000)) // public RPCs are load-balanced: let reads catch up
const after = await pub.readContract({ address: registry, abi: UserRegistryImplAbi, functionName: 'getTokenId', args: [lh] })
console.log(`seller granted ROLE_SET_RESOLVER on ${label} to ${someoneElse}: https://sepolia.etherscan.io/tx/${hash}`)
console.log(`token id ${before} -> ${after} ${before === after ? '(unchanged?!)' : '(regenerated: listing is now STALE)'}`)
