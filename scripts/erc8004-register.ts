/**
 * ERC-8004 on-chain agent identity for audit.provenue.eth and holdco.provenue.eth, linked from ENS (ENSIP-25).
 *
 *   1. Each agent registers ITSELF in the official ERC-8004 IdentityRegistry on Hedera testnet, from its own
 *      Hedera ECDSA account, so the identity NFT is owned by the account that earns and spends.
 *   2. Its agentURI is a registration-v1 file built from what its ENS name publishes right now (description,
 *      endpoints), plus the `registrations` entry pointing back at itself.
 *   3. The ENS name gets `agent-registration[<ERC-7930 registry>][<agentId>] = "1"` (ENSIP-25), closing the loop:
 *      the registry entry names the ENS name, and the ENS name confirms the registry entry.
 *
 * Idempotent: agents already in deployments/erc8004.json are not registered again; their URI and ENS link are
 * refreshed. Registry address from https://github.com/erc-8004/erc-8004-contracts (testnet deployments).
 *
 *   pnpm tsx scripts/erc8004-register.ts [--dry-run]
 */
import { agentEndpointKey, agentRegistrationKey, dnsEncode, EnsReader, resolveAgent } from '@provenue/ens'
import { PermissionedResolverImplAbi } from '@provenue/ens/abi/PermissionedResolverImpl'
import { MirrorClient } from '@provenue/hedera'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import {
  type Address,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeFunctionData,
  type Hex,
  http,
  parseAbi,
  type PublicClient,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const need = (n: string) => {
  const v = process.env[n]?.trim()
  if (!v) throw new Error(`missing env ${n}`)
  return v
}
const dry = process.argv.includes('--dry-run')
const root = (process.env.ENS_ROOT_NAME ?? 'provenue.eth').toLowerCase()
const REGISTRY = (process.env.ERC8004_REGISTRY?.trim() || '0x8004A818BFB912233c491871b3d84c89A494BD9e') as Address
const CHAIN_ID = 296
const RPC = 'https://testnet.hashio.io/api'
const webUrl = process.env.WEB_PUBLIC_URL ?? 'https://provenue.vercel.app'

const IDENTITY_ABI = parseAbi([
  'function register() returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'function name() view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
])

const hedera = defineChain({ id: CHAIN_ID, name: 'hedera-testnet', nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } })
const hpub = createPublicClient({ chain: hedera, transport: http(RPC) }) as PublicClient
const sepRpc = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com'
const spub = createPublicClient({ chain: sepolia, transport: http(sepRpc) }) as PublicClient
const ensOwner = privateKeyToAccount(need('ENS_OWNER_PRIVATE_KEY') as Hex)
const swallet = createWalletClient({ chain: sepolia, account: ensOwner, transport: http(sepRpc) })
const ens = new EnsReader(spub)
const mirror = new MirrorClient('hedera:testnet')

if ((await hpub.readContract({ address: REGISTRY, abi: IDENTITY_ABI, functionName: 'name' })) !== 'AgentIdentity') {
  throw new Error(`${REGISTRY} on chain ${CHAIN_ID} is not the ERC-8004 IdentityRegistry`)
}

const statePath = new URL('../deployments/erc8004.json', import.meta.url)
type AgentState = { agentId: string; owner: Address; hederaAccount: string; registerTx?: string; uriTx?: string; ensLinkTx?: string }
const state: { registry: Address; chainId: number; agentRegistry: string; agents: Record<string, AgentState> } = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { registry: REGISTRY, chainId: CHAIN_ID, agentRegistry: `eip155:${CHAIN_ID}:${REGISTRY}`, agents: {} }
const save = () => writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`)

const agents = [
  { label: 'audit', accountId: need('AUDITOR_ACCOUNT_ID'), key: need('AUDITOR_PRIVATE_KEY'), resolver: need('ENS_RESOLVER_AUDIT') as Address },
  { label: 'holdco', accountId: need('HOLDCO_ACCOUNT_ID'), key: need('HOLDCO_PRIVATE_KEY'), resolver: need('ENS_RESOLVER_HOLDCO') as Address },
]

const hashscanTx = (h: string) => `https://hashscan.io/testnet/tx/${h}`

for (const a of agents) {
  const name = `${a.label}.${root}`
  const signer = privateKeyToAccount((a.key.startsWith('0x') ? a.key : `0x${a.key}`) as Hex)
  const acc = await mirror.account(a.accountId)
  if (acc?.evm_address?.toLowerCase() !== signer.address.toLowerCase()) throw new Error(`${name}: key does not control ${a.accountId}`)
  const hwallet = createWalletClient({ chain: hedera, account: signer, transport: http(RPC) })
  console.log(`\n${name} (${a.accountId}, ${signer.address})`)

  // 1. register (once)
  let st = state.agents[name]
  if (!st) {
    if (dry) {
      console.log('  would register()')
      continue
    }
    const sim = await hpub.simulateContract({ account: signer, address: REGISTRY, abi: IDENTITY_ABI, functionName: 'register' })
    const h = await hwallet.writeContract(sim.request)
    const r = await hpub.waitForTransactionReceipt({ hash: h, timeout: 180_000 })
    if (r.status !== 'success') throw new Error(`${name}: register reverted ${h}`)
    let agentId: bigint | undefined
    for (const l of r.logs) {
      try {
        const e = decodeEventLog({ abi: IDENTITY_ABI, data: l.data, topics: l.topics })
        if (e.eventName === 'Registered') agentId = (e.args as { agentId: bigint }).agentId
      } catch {}
    }
    if (agentId === undefined) throw new Error(`${name}: no Registered event in ${h}`)
    st = { agentId: agentId.toString(), owner: signer.address, hederaAccount: a.accountId, registerTx: hashscanTx(h) }
    state.agents[name] = st
    save()
    console.log(`  registered agentId ${st.agentId}: ${st.registerTx}`)
  } else {
    console.log(`  already registered as agentId ${st.agentId}`)
  }
  const owner = (await hpub.readContract({ address: REGISTRY, abi: IDENTITY_ABI, functionName: 'ownerOf', args: [BigInt(st.agentId)] })) as Address
  if (owner.toLowerCase() !== signer.address.toLowerCase()) throw new Error(`${name}: agentId ${st.agentId} is owned by ${owner}, not this agent`)

  // 2. registration file, from what the ENS name publishes now
  const p = await resolveAgent(ens, name, 296)
  const services: { name: string; endpoint: string; version?: string }[] = [{ name: 'ENS', endpoint: name, version: 'v1' }]
  if (p.endpoints.x402) services.push({ name: 'x402', endpoint: p.endpoints.x402 })
  if (p.endpoints.a2a) services.push({ name: 'A2A', endpoint: p.endpoints.a2a })
  if (p.endpoints.mcp) services.push({ name: 'MCP', endpoint: p.endpoints.mcp })
  services.push({ name: 'web', endpoint: p.endpoints.web ?? `${webUrl}/agents/${name}` })
  const file = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name,
    description: [p.description, p.context].filter(Boolean).join('\n\n'),
    services,
    x402Support: Boolean(p.endpoints.x402),
    active: true,
    registrations: [{ agentId: Number(st.agentId), agentRegistry: state.agentRegistry }],
  }
  const uri = `data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString('base64')}`
  const current = (await hpub.readContract({ address: REGISTRY, abi: IDENTITY_ABI, functionName: 'tokenURI', args: [BigInt(st.agentId)] })) as string
  if (current === uri) {
    console.log('  agentURI up to date')
  } else if (dry) {
    console.log(`  would set agentURI (${uri.length} chars): ${JSON.stringify(file).slice(0, 160)}...`)
  } else {
    const sim = await hpub.simulateContract({ account: signer, address: REGISTRY, abi: IDENTITY_ABI, functionName: 'setAgentURI', args: [BigInt(st.agentId), uri] })
    const h = await hwallet.writeContract(sim.request)
    const r = await hpub.waitForTransactionReceipt({ hash: h, timeout: 180_000 })
    if (r.status !== 'success') throw new Error(`${name}: setAgentURI reverted ${h}`)
    st.uriTx = hashscanTx(h)
    save()
    console.log(`  agentURI set: ${st.uriTx}`)
  }

  // 3. ENSIP-25: the ENS name confirms the registry entry
  const key = agentRegistrationKey({ chainId: BigInt(CHAIN_ID), address: REGISTRY }, st.agentId)
  if ((await ens.text(name, key)) === '1') {
    console.log(`  ENSIP-25 ${key} already "1"`)
  } else if (dry) {
    console.log(`  would set ENSIP-25 ${key} = "1"`)
  } else {
    const call = encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setText', args: [dnsEncode(name), key, '1'] })
    await spub.simulateContract({ account: ensOwner, address: a.resolver, abi: PermissionedResolverImplAbi, functionName: 'multicall', args: [[call]] } as never)
    const h = await swallet.writeContract({ address: a.resolver, abi: PermissionedResolverImplAbi, functionName: 'multicall', args: [[call]] } as never)
    const r = await spub.waitForTransactionReceipt({ hash: h, timeout: 600_000 })
    if (r.status !== 'success') throw new Error(`${name}: ENSIP-25 setText reverted ${h}`)
    st.ensLinkTx = `https://sepolia.etherscan.io/tx/${h}`
    save()
    console.log(`  ENSIP-25 linked: ${st.ensLinkTx}`)
  }
}

// read everything back, both directions
console.log('\nverify')
for (const [name, st] of Object.entries(state.agents)) {
  const uri = (await hpub.readContract({ address: REGISTRY, abi: IDENTITY_ABI, functionName: 'tokenURI', args: [BigInt(st.agentId)] })) as string
  const json = uri.startsWith('data:application/json;base64,') ? JSON.parse(Buffer.from(uri.split(',')[1]!, 'base64').toString('utf8')) : null
  const namesEns = json?.services?.some((s: { name: string; endpoint: string }) => s.name === 'ENS' && s.endpoint === name)
  const link = await ens.text(name, agentRegistrationKey({ chainId: BigInt(CHAIN_ID), address: REGISTRY }, st.agentId))
  console.log(`${name}: agentId ${st.agentId} owner ${st.owner} · registry file names ENS: ${namesEns} · ENSIP-25 record: ${link ?? '(none)'} · ${agentEndpointKey('x402')}=${json?.services?.find((s: { name: string }) => s.name === 'x402')?.endpoint ?? '-'}`)
}
