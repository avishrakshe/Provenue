/**
 * Enhanced Access Control during an earn-out, live on Sepolia:
 *   ALLOWED  the seller agent updates agent-endpoint[x402] on its name (delegated by custody)
 *   REJECTED the seller agent tries to repoint the Hedera payment address away from the escrow (mined revert)
 *   pnpm tsx scripts/eac-demo.ts <custodyDealId> <ens name>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { agentEndpointKey, dnsEncode, EnsReader, evmCoinType } from '@provenue/ens'
import { PermissionedResolverImplAbi } from '@provenue/ens/abi/PermissionedResolverImpl'
import { type Address, createPublicClient, createWalletClient, decodeErrorResult, encodeFunctionData, type Hex, http, parseAbi, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const [dealId, name] = process.argv.slice(2) as [string, string]
const rpc = process.env.SEPOLIA_RPC_URL
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient
const seller = createWalletClient({ chain: sepolia, account: privateKeyToAccount(process.env.SELLER_SEPOLIA_PRIVATE_KEY as Hex), transport: http(rpc) })
const custody = process.env.CUSTODY_ADDRESS as Address
const custodyAbi = JSON.parse(readFileSync(new URL('../contracts/sepolia/out/ProvenueCustody.sol/ProvenueCustody.json', import.meta.url), 'utf8')).abi
const [deal] = (await pub.readContract({ address: custody, abi: custodyAbi, functionName: 'deal', args: [BigInt(dealId)] })) as [{ resolver: Address }, string[]]
const resolver = deal.resolver
const dns = dnsEncode(name)
const link = (h: Hex) => `https://sepolia.etherscan.io/tx/${h}`
console.log(`${name}: deal ${dealId}, resolver ${resolver} (owned by custody)`)

// ALLOWED: operational record
const endpoint = process.argv[4] ?? 'https://weather.provenue.example/v2/forecast'
const okHash = await seller.writeContract({ address: resolver, abi: PermissionedResolverImplAbi, functionName: 'setText', args: [dns, agentEndpointKey('x402'), endpoint] })
const okR = await pub.waitForTransactionReceipt({ hash: okHash, timeout: 600_000 })
console.log(`ALLOWED  seller sets agent-endpoint[x402]: ${okR.status}  ${link(okHash)}`)

// REJECTED: payment routing (sent without simulation so the refusal is mined)
const thief = seller.account.address
const data = encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setAddress', args: [dns, evmCoinType(296), thief] })
const badHash = await seller.sendTransaction({ to: resolver, data, gas: 200_000n })
const badR = await pub.waitForTransactionReceipt({ hash: badHash, timeout: 600_000 })
let reason = 'unknown'
try {
  await pub.call({ account: thief, to: resolver, data, blockNumber: badR.blockNumber - 1n })
} catch (e) {
  const raw = (e as { walk?: (f: (x: unknown) => boolean) => { data?: Hex } | undefined }).walk?.((x) => typeof (x as { data?: unknown }).data === 'string')?.data
  if (raw) {
    try {
      const d = decodeErrorResult({ abi: PermissionedResolverImplAbi, data: raw })
      reason = `${d.errorName}(${(d.args ?? []).map(String).join(', ')})`
    } catch {
      reason = raw.slice(0, 10)
    }
  }
}
console.log(`REJECTED seller repoints payments to itself: ${badR.status} ${reason}  ${link(badHash)}`)

const ens = new EnsReader(pub)
const addr = await ens.addr(name, evmCoinType(296))
console.log(`payment address still resolves to: ${addr}`)
console.log(`agent-endpoint[x402] now: ${await ens.text(name, agentEndpointKey('x402'))}`)
const out = { name, dealId, resolver, allowed: { record: 'agent-endpoint[x402]', tx: link(okHash), status: okR.status }, rejected: { record: 'addr(296)', tx: link(badHash), status: badR.status, reason }, paymentAddressNow: addr }
writeFileSync(new URL(`../deployments/eac-${name}.json`, import.meta.url), JSON.stringify(out, null, 2))
void parseAbi
