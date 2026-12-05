/**
 * ENSv2 (Sepolia) setup for Provenue:
 *   1. register ENS_ROOT_NAME (e.g. provenue.eth) via ETHRegistrar commit/reveal (Sepolia MockUSDC)
 *      with a UserRegistry (VerifiableFactory proxy) as its subregistry
 *   2. register agent subnames: audit, holdco, market — each with ITS OWN PermissionedResolver
 *   3. write records per agent:
 *        ENSIP-26 agent-context, agent-endpoint[x402|mcp|web]; description
 *        ENSIP-31 payment-preference (ERC-7930: USDC on Hedera, HBAR native)
 *        ENSIP-11 addr for the Hedera chain (0x80000000 | 295/296) = the agent account's EVM address
 *        ENSIP-28 accounts[<hedera chain>] + signed consent proofs (when owned-account keys are given)
 *        ENSIP-25 agent-registration[<7930 registry>][<id>] = "1" (when ERC8004_REGISTRY/ids are given)
 * Every value comes from env / the mirror node; nothing is hard-coded in the agents or UI.
 *
 *   pnpm tsx scripts/ens-setup.ts [--records-only]
 */
import {
  agentEndpointKey,
  agentRegistrationKey,
  AGENT_CONTEXT,
  dnsEncode,
  encodeOwnedAccountProof,
  encodeOwnedAccounts,
  encodePaymentPreference,
  ENS_SEPOLIA_V2,
  EnsReader,
  evmCoinType,
  hederaLongZero,
  ownedAccountConsent,
  ownedAccountProofKey,
  ownedAccountsKey,
  PAYMENT_PREFERENCE,
} from '@provenue/ens'
import { ETHRegistrarAbi } from '@provenue/ens/abi/ETHRegistrar'
import { ETHRegistryAbi } from '@provenue/ens/abi/ETHRegistry'
import { PermissionedResolverImplAbi } from '@provenue/ens/abi/PermissionedResolverImpl'
import { UserRegistryImplAbi } from '@provenue/ens/abi/UserRegistryImpl'
import { VerifiableFactoryAbi } from '@provenue/ens/abi/VerifiableFactory'
import { MirrorClient } from '@provenue/hedera'
import { writeFileSync } from 'node:fs'
import {
  type Address,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeFunctionData,
  type Hex,
  http,
  keccak256,
  parseAbi,
  type PublicClient,
  toHex,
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
const root = (process.env.ENS_ROOT_NAME ?? 'provenue.eth').toLowerCase()
const rootLabel = root.replace(/\.eth$/, '')
const network = (process.env.AUDITOR_NETWORK ?? 'hedera:testnet') as 'hedera:testnet' | 'hedera:mainnet'
const hederaChain = network === 'hedera:mainnet' ? 295 : 296
const usdcId = network === 'hedera:mainnet' ? '0.0.456858' : '0.0.429274'
const rpc = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com'
const owner = privateKeyToAccount(need('ENS_OWNER_PRIVATE_KEY') as Hex)
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient
const wallet = createWalletClient({ chain: sepolia, account: owner, transport: http(rpc) })
const mirror = new MirrorClient(network)
const out: Record<string, unknown> = { root, owner: owner.address, txs: [] as string[] }
const recordTx = (label: string, h: Hex) => {
  ;(out.txs as string[]).push(`${label}: https://sepolia.etherscan.io/tx/${h}`)
  console.log(`  ${label}: https://sepolia.etherscan.io/tx/${h}`)
}

async function send(label: string, address: Address, abi: unknown, functionName: string, args: unknown[]) {
  const h = await wallet.writeContract({ address, abi: abi as never, functionName: functionName as never, args: args as never })
  const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 600_000 })
  if (r.status !== 'success') throw new Error(`${label} reverted ${h}`)
  recordTx(label, h)
  return r
}

// Registry roles (RegistryRolesLib, deployed commit)
const R = {
  REGISTRAR: 1n << 0n,
  UNREGISTER: 1n << 12n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  CAN_TRANSFER_ADMIN: (1n << 28n) << 128n,
}
const adm = (r: bigint) => r << 128n
const NAME_OWNER_ROLES = R.SET_RESOLVER | adm(R.SET_RESOLVER) | R.SET_SUBREGISTRY | adm(R.SET_SUBREGISTRY) | R.CAN_TRANSFER_ADMIN
const ALL_RESOLVER = 0x1111_1111n | (0x1111_1111n << 128n)

async function deployProxy(label: string, impl: Address, salt: string, init: Hex): Promise<Address> {
  const r = await send(label, ENS_SEPOLIA_V2.VerifiableFactory, VerifiableFactoryAbi, 'deployProxy', [impl, BigInt(keccak256(toHex(salt))), init])
  for (const l of r.logs) {
    try {
      const e = decodeEventLog({ abi: VerifiableFactoryAbi, data: l.data, topics: l.topics })
      if (e.eventName === 'ProxyDeployed') return (e.args as unknown as { proxyAddress: Address }).proxyAddress
    } catch {}
  }
  throw new Error(`${label}: no ProxyDeployed`)
}

const deployResolver = (forName: string) =>
  deployProxy(
    `resolver(${forName})`,
    ENS_SEPOLIA_V2.PermissionedResolverImpl,
    `provenue-resolver-${forName}-${Date.now()}`,
    encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'initialize', args: [[{ account: owner.address, roleBitmap: ALL_RESOLVER }], []] }),
  )

// ---------------------------------------------------------------- 1. root name
const recordsOnly = process.argv.includes('--records-only')
let userRegistry = process.env.ENS_USER_REGISTRY as Address | undefined
if (!recordsOnly) {
  const available = (await pub.readContract({ address: ENS_SEPOLIA_V2.ETHRegistrar, abi: ETHRegistrarAbi, functionName: 'isAvailable', args: [rootLabel] })) as boolean
  if (!userRegistry) {
    userRegistry = await deployProxy(
      `UserRegistry(${root})`,
      ENS_SEPOLIA_V2.UserRegistryImpl,
      `provenue-userregistry-${root}`,
      encodeFunctionData({
        abi: UserRegistryImplAbi,
        functionName: 'initialize',
        args: [[{ account: owner.address, roleBitmap: R.REGISTRAR | adm(R.REGISTRAR) | R.SET_RESOLVER | adm(R.SET_RESOLVER) | R.RENEW | R.UNREGISTER }]],
      }),
    )
    console.log(`UserRegistry for ${root}: ${userRegistry}`)
    {
      const envUrl = new URL('../.env', import.meta.url)
      const fs = await import('node:fs')
      let env = fs.readFileSync(envUrl, 'utf8')
      env = /^ENS_USER_REGISTRY=.*$/m.test(env) ? env.replace(/^ENS_USER_REGISTRY=.*$/m, `ENS_USER_REGISTRY=${userRegistry}`) : `${env.trimEnd()}\nENS_USER_REGISTRY=${userRegistry}\n`
      fs.writeFileSync(envUrl, env, { mode: 0o600 })
    }
  }
  if (available) {
    const secret = keccak256(toHex(`provenue-${Date.now()}`))
    const duration = 365n * 86400n
    const zero32 = toHex(0, { size: 32 })
    const commitment = (await pub.readContract({
      address: ENS_SEPOLIA_V2.ETHRegistrar,
      abi: ETHRegistrarAbi,
      functionName: 'makeCommitment',
      args: [rootLabel, owner.address, secret, userRegistry, '0x0000000000000000000000000000000000000000', duration, zero32],
    })) as Hex
    await send('commit', ENS_SEPOLIA_V2.ETHRegistrar, ETHRegistrarAbi, 'commit', [commitment])
    const [base, premium] = (await pub.readContract({ address: ENS_SEPOLIA_V2.ETHRegistrar, abi: ETHRegistrarAbi, functionName: 'getRegisterPrice', args: [rootLabel, duration, ENS_SEPOLIA_V2.MockUSDC] })) as [bigint, bigint]
    const erc20 = parseAbi(['function mint(address,uint256)', 'function approve(address,uint256) returns (bool)'])
    await send('MockUSDC.mint', ENS_SEPOLIA_V2.MockUSDC, erc20, 'mint', [owner.address, base + premium])
    await send('MockUSDC.approve', ENS_SEPOLIA_V2.MockUSDC, erc20, 'approve', [ENS_SEPOLIA_V2.ETHRegistrar, base + premium])
    console.log('waiting 65s (MIN_COMMITMENT_AGE)...')
    await new Promise((r) => setTimeout(r, 65_000))
    await send(`register ${root}`, ENS_SEPOLIA_V2.ETHRegistrar, ETHRegistrarAbi, 'register', [rootLabel, owner.address, secret, userRegistry, '0x0000000000000000000000000000000000000000', duration, ENS_SEPOLIA_V2.MockUSDC, zero32])
  } else {
    console.log(`${root} is not available; assuming we own it (set ENS_USER_REGISTRY if already configured)`)
  }
}
if (!userRegistry) throw new Error('ENS_USER_REGISTRY unknown')
out.userRegistry = userRegistry

// ---------------------------------------------------------------- 2+3. agents
interface AgentSpec {
  label: string
  hederaAccount?: string
  context: string
  description: string
  endpoints: Record<string, string>
  ownedKeys?: Hex[]
  erc8004Id?: string
}
const auditorUrl = process.env.AUDITOR_PUBLIC_URL ?? ''
const webUrl = process.env.WEB_PUBLIC_URL ?? ''
const agents: AgentSpec[] = [
  {
    label: 'audit',
    hederaAccount: process.env.AUDITOR_ACCOUNT_ID,
    description: 'Provenue Auditor: Proof-of-Real-Revenue audits for AI agent businesses.',
    context: [
      'I sell Proof-of-Real-Revenue audits for AI agents on Hedera.',
      `Quick audit: GET ${auditorUrl}/v1/audit/quick?account=0.0.x|name=foo.eth, ${process.env.PRICE_QUICK_USD ?? '0.10'} USD via x402 (exact, USDC or HBAR, Blocky402).`,
      `Deep audit: POST ${auditorUrl}/v1/audit/deep, ${process.env.PRICE_DEEP_USD ?? '0.50'} USD.`,
      'Output: verified external revenue, authenticity score, flags; attested on HCS.',
    ].join('\n'),
    // only endpoints that actually exist are published (no MCP endpoint yet)
    endpoints: { x402: auditorUrl, ...(webUrl ? { web: `${webUrl}/audit` } : {}) },
    ownedKeys: (process.env.AUDITOR_OWNED_ACCOUNT_KEYS ?? '').split(',').filter(Boolean) as Hex[],
    erc8004Id: process.env.AUDITOR_ERC8004_ID,
  },
  {
    label: 'holdco',
    hederaAccount: process.env.HOLDCO_ACCOUNT_ID,
    description: 'Provenue Holdco: an AI acquirer that only buys agent revenue it has verified.',
    context: 'I acquire AI-agent businesses listed on Provenue after buying an x402 audit. Decisions and reasoning are logged on HCS; deeds sit in a Bloxchain governed vault.',
    endpoints: webUrl ? { web: `${webUrl}/agents/holdco.${root}` } : {},
    erc8004Id: process.env.HOLDCO_ERC8004_ID,
  },
  {
    label: 'market',
    description: 'Provenue market: buy and sell running AI-agent businesses with ENS-routed earn-outs.',
    context: `Listings are HCS messages on topic ${process.env.HCS_MARKET_TOPIC ?? '(unset)'}; escrows are ProvenueEarnout contracts on Hedera; names sit in ProvenueCustody on Sepolia during the earn-out.`,
    endpoints: webUrl ? { web: `${webUrl}/market` } : {},
  },
]

const expiry = BigInt(Math.floor(Date.now() / 1000) + 364 * 86400)
for (const a of agents) {
  const name = `${a.label}.${root}`
  const dns = dnsEncode(name)
  console.log(`\n${name}`)
  let resolver = process.env[`ENS_RESOLVER_${a.label.toUpperCase()}`] as Address | undefined
  if (!resolver) {
    resolver = await deployResolver(name)
    console.log(`  resolver ${resolver}`)
    const exists = (await pub.readContract({ address: userRegistry, abi: UserRegistryImplAbi, functionName: 'getStatus' as never, args: [BigInt(keccak256(toHex(a.label)))] as never }).catch(() => 0)) as number
    if (Number(exists) === 2) await send(`setResolver ${name}`, userRegistry, UserRegistryImplAbi, 'setResolver', [BigInt(keccak256(toHex(a.label))), resolver])
    else await send(`register ${name}`, userRegistry, UserRegistryImplAbi, 'register', [a.label, owner.address, '0x0000000000000000000000000000000000000000', resolver, NAME_OWNER_ROLES, expiry])
  }
  out[name] = { resolver }
  const calls: Hex[] = []
  const t = (k: string, v: string) => calls.push(encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setText', args: [dns, k, v] }))
  t(AGENT_CONTEXT, a.context)
  t('description', a.description)
  t('alias', a.label)
  for (const [p, url] of Object.entries(a.endpoints)) if (url) t(agentEndpointKey(p), url)
  // clear endpoints this agent does not (or no longer) serve, so ENS never advertises a dead URL
  for (const p of ['x402', 'mcp', 'a2a', 'web']) if (!a.endpoints[p]) t(agentEndpointKey(p), '')
  calls.push(
    encodeFunctionData({
      abi: PermissionedResolverImplAbi,
      functionName: 'setData',
      args: [
        dns,
        PAYMENT_PREFERENCE,
        encodePaymentPreference([
          { chainType: 0, chainId: BigInt(hederaChain), address: hederaLongZero(usdcId) },
          { chainType: 0, chainId: BigInt(hederaChain), address: null },
        ]),
      ],
    }),
  )
  if (a.hederaAccount) {
    const acc = await mirror.account(a.hederaAccount)
    const evm = (acc?.evm_address && acc.evm_address !== '0x' ? acc.evm_address : hederaLongZero(a.hederaAccount)) as Hex
    calls.push(encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setAddress', args: [dns, evmCoinType(hederaChain), evm] }))
  }
  if (a.ownedKeys?.length) {
    const accts = a.ownedKeys.map((k) => privateKeyToAccount(k))
    calls.push(encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setData', args: [dns, ownedAccountsKey(hederaChain), encodeOwnedAccounts(accts.map((x) => x.address))] }))
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400)
    for (const acct of accts) {
      const sig = await acct.signTypedData(ownedAccountConsent({ name, recordsChainId: sepolia.id, accountChainId: BigInt(hederaChain), account: acct.address, expiresAt }))
      calls.push(encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setData', args: [dns, ownedAccountProofKey(hederaChain, acct.address), encodeOwnedAccountProof(expiresAt, sig)] }))
    }
  }
  if (a.erc8004Id && process.env.ERC8004_REGISTRY && process.env.ERC8004_CHAIN_ID) {
    t(agentRegistrationKey({ chainId: BigInt(process.env.ERC8004_CHAIN_ID), address: process.env.ERC8004_REGISTRY as Hex }, a.erc8004Id), '1')
  }
  await send(`records ${name} (${calls.length})`, resolver, PermissionedResolverImplAbi, 'multicall', [calls])
}

// ---------------------------------------------------------------- verify through the Universal Resolver
const ens = new EnsReader(pub)
for (const a of agents) {
  const name = `${a.label}.${root}`
  console.log(`resolve ${name}: context=${(await ens.text(name, AGENT_CONTEXT))?.slice(0, 40)}... x402=${await ens.text(name, agentEndpointKey('x402'))}`)
}
writeFileSync(new URL('../deployments/ens-sepolia.json', import.meta.url), JSON.stringify(out, null, 2))
// persist registry + resolver addresses so `--records-only` reruns reuse them
{
  const envUrl = new URL('../.env', import.meta.url)
  let env = (await import('node:fs')).readFileSync(envUrl, 'utf8')
  const setEnv = (n: string, v: string) => {
    const re = new RegExp(`^${n}=.*$`, 'm')
    env = re.test(env) ? env.replace(re, `${n}=${v}`) : `${env.trimEnd()}\n${n}=${v}\n`
  }
  setEnv('ENS_USER_REGISTRY', userRegistry)
  for (const a of agents) setEnv(`ENS_RESOLVER_${a.label.toUpperCase()}`, (out[`${a.label}.${root}`] as { resolver: string }).resolver)
  writeFileSync(envUrl, env, { mode: 0o600 })
}
console.log('\nwrote deployments/ens-sepolia.json')
void ETHRegistryAbi
