/**
 * Sends the two requests the Deed Vault must refuse, with simulation skipped, so each refusal is a
 * mined Sepolia transaction (for the Bloxchain "rejected action enforced on-chain" requirement).
 *   pnpm tsx scripts/vault-reject-onchain.ts <vault> <deedHolder> <label>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { ENS_SEPOLIA_V2 } from '@provenue/ens'
import { ETHRegistryAbi } from '@provenue/ens/abi/ETHRegistry'
import { broadcastOnChain, requestCall, SEL } from '@provenue/vault'
import { type Address, createPublicClient, createWalletClient, encodeAbiParameters, type Hex, http, keccak256, type PublicClient, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { dnsEncode, EnsReader } from './ens-helpers'
import { loadEnv } from './env'

loadEnv()
const [vault, deedHolder, label] = process.argv.slice(2) as [Address, Address, string]
const rpc = process.env.SEPOLIA_RPC_URL
const publicClient = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient
const w = (k: string) => createWalletClient({ account: privateKeyToAccount(process.env[k] as Hex), chain: sepolia, transport: http(rpc) })
const requester = w('HOLDCO_REQUESTER_PRIVATE_KEY')
const broadcaster = w('VAULT_BROADCASTER_PRIVATE_KEY')
const ctx = { publicClient, chain: sepolia, vault }
const link = (h: Hex) => `https://sepolia.etherscan.io/tx/${h}`

const tokenId = (await publicClient.readContract({ address: ENS_SEPOLIA_V2.ETHRegistry, abi: ETHRegistryAbi, functionName: 'getTokenId', args: [BigInt(keccak256(toHex(label)))] })) as bigint
const thief = '0x000000000000000000000000000000000000bEEF' as Address

const a = await broadcastOnChain(
  ctx,
  broadcaster,
  await requestCall(ctx, requester, {
    target: deedHolder,
    selector: SEL.nameTransfer,
    params: encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'address' }], [ENS_SEPOLIA_V2.ETHRegistry, tokenId, thief]),
  }),
)
console.log(`REJECTED on-chain: holdco name transfer to ${thief}: ${a.outcome} ${a.error ?? ''}  ${link(a.hash)}`)

const b = await broadcastOnChain(
  ctx,
  broadcaster,
  await requestCall(ctx, requester, {
    target: ENS_SEPOLIA_V2.PublicResolverV2,
    selector: SEL.ensSetText,
    params: encodeAbiParameters([{ type: 'bytes' }, { type: 'string' }, { type: 'string' }], [dnsEncode(`${label}.eth`), 'agent-context', 'hijack']),
  }),
)
console.log(`REJECTED on-chain: setText on non-allowlisted ${ENS_SEPOLIA_V2.PublicResolverV2}: ${b.outcome} ${b.error ?? ''}  ${link(b.hash)}`)

const ctxText = await new EnsReader(publicClient).text(`${label}.eth`, 'agent-context')
console.log(`allowed setText result now resolves: agent-context = ${JSON.stringify(ctxText)}`)

const path = new URL('../deployments/vault-sepolia.json', import.meta.url)
const j = JSON.parse(readFileSync(path, 'utf8'))
j.rejectedOnChain = {
  holdcoNameTransfer: { outcome: a.outcome, error: a.error, tx: link(a.hash) },
  nonAllowlistedTarget: { outcome: b.outcome, error: b.error, tx: link(b.hash) },
}
j.allowedResult = { name: `${label}.eth`, agentContext: ctxText }
writeFileSync(path, JSON.stringify(j, null, 2))
