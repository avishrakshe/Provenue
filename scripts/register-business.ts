/**
 * Registers <label>.<root> in provenue.eth's UserRegistry, owned by the SELLER (with the roles a
 * seller needs to put the name into custody: transfer admin + set-resolver), and gives it a
 * PermissionedResolver the seller administers with its agent records.
 *   pnpm tsx scripts/register-business.ts weather "Weather agent: forecasts over x402" https://weather.example
 */
import { agentEndpointKey, AGENT_CONTEXT, dnsEncode, ENS_SEPOLIA_V2, EnsReader } from '@provenue/ens'
import { PermissionedResolverImplAbi } from '@provenue/ens/abi/PermissionedResolverImpl'
import { UserRegistryImplAbi } from '@provenue/ens/abi/UserRegistryImpl'
import { VerifiableFactoryAbi } from '@provenue/ens/abi/VerifiableFactory'
import { type Address, createPublicClient, createWalletClient, decodeEventLog, encodeFunctionData, type Hex, http, keccak256, type PublicClient, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const [label, context = '', endpoint = ''] = process.argv.slice(2)
if (!label) throw new Error('usage: register-business.ts <label> [context] [x402 endpoint]')
const root = process.env.ENS_ROOT_NAME ?? 'provenue.eth'
const name = `${label}.${root}`
const rpc = process.env.SEPOLIA_RPC_URL
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient
const ownerW = createWalletClient({ chain: sepolia, account: privateKeyToAccount(process.env.ENS_OWNER_PRIVATE_KEY as Hex), transport: http(rpc) })
const sellerW = createWalletClient({ chain: sepolia, account: privateKeyToAccount(process.env.SELLER_SEPOLIA_PRIVATE_KEY as Hex), transport: http(rpc) })
const registry = process.env.ENS_USER_REGISTRY as Address
const seller = sellerW.account.address
const wait = async (h: Hex, what: string) => {
  const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 600_000 })
  if (r.status !== 'success') throw new Error(`${what} reverted ${h}`)
  console.log(`  ${what}: https://sepolia.etherscan.io/tx/${h}`)
  return r
}

// seller deploys its own resolver for the business
const ALL = 0x1111_1111n | (0x1111_1111n << 128n)
const dr = await wait(
  await sellerW.writeContract({
    address: ENS_SEPOLIA_V2.VerifiableFactory,
    abi: VerifiableFactoryAbi,
    functionName: 'deployProxy',
    args: [
      ENS_SEPOLIA_V2.PermissionedResolverImpl,
      BigInt(keccak256(toHex(`provenue-business-${name}-${Date.now()}`))),
      encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'initialize', args: [[{ account: seller, roleBitmap: ALL }], []] }),
    ],
  }),
  'seller resolver',
)
const resolver = dr.logs
  .map((l) => {
    try {
      return decodeEventLog({ abi: VerifiableFactoryAbi, data: l.data, topics: l.topics })
    } catch {
      return null
    }
  })
  .find((e) => e?.eventName === 'ProxyDeployed')!.args as unknown as { proxyAddress: Address }

// root owner registers the subname to the seller with transfer admin + resolver roles
const ROLE = { SET_RESOLVER: 1n << 24n, SET_SUBREGISTRY: 1n << 20n, CAN_TRANSFER_ADMIN: (1n << 28n) << 128n }
const roles = ROLE.SET_RESOLVER | (ROLE.SET_RESOLVER << 128n) | ROLE.SET_SUBREGISTRY | (ROLE.SET_SUBREGISTRY << 128n) | ROLE.CAN_TRANSFER_ADMIN
const expiry = BigInt(Math.floor(Date.now() / 1000) + 364 * 86400)
await wait(
  await ownerW.writeContract({ address: registry, abi: UserRegistryImplAbi, functionName: 'register', args: [label, seller, '0x0000000000000000000000000000000000000000', resolver.proxyAddress, roles, expiry] }),
  `register ${name} -> seller ${seller}`,
)

// seller writes its agent records
const dns = dnsEncode(name)
const calls: Hex[] = []
if (context) calls.push(encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setText', args: [dns, AGENT_CONTEXT, context] }))
if (endpoint) calls.push(encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setText', args: [dns, agentEndpointKey('x402'), endpoint] }))
if (calls.length) await wait(await sellerW.writeContract({ address: resolver.proxyAddress, abi: PermissionedResolverImplAbi, functionName: 'multicall', args: [calls] }), 'seller records')

const tokenId = await pub.readContract({ address: registry, abi: UserRegistryImplAbi, functionName: 'getTokenId', args: [BigInt(keccak256(toHex(label)))] })
console.log(`${name}: owner ${seller}, resolver ${resolver.proxyAddress}, tokenId ${tokenId}`)
console.log(`resolves: agent-context = ${JSON.stringify(await new EnsReader(pub).text(name, AGENT_CONTEXT))}`)
