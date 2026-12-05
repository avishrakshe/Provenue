/**
 * ENSIP-28: each agent name declares the Hedera account it operates, with that account's own EIP-712
 * consent. Writes `accounts[<hedera chain>]` and `accounts[<chain>][<account>]` on the agent's resolver,
 * then reads them back through the Universal Resolver and verifies the signatures.
 *
 * The consent is signed by the agent's Hedera ECDSA key, and only after the mirror node confirms that key's
 * EVM address IS the agent's account, so a name can never claim an account that didn't consent.
 *
 *   pnpm tsx scripts/ens-owned-accounts.ts [--dry-run]
 */
import {
  dnsEncode,
  encodeOwnedAccountProof,
  encodeOwnedAccounts,
  EnsReader,
  ownedAccountConsent,
  ownedAccountProofKey,
  ownedAccountsKey,
  resolveAgent,
} from '@provenue/ens'
import { PermissionedResolverImplAbi } from '@provenue/ens/abi/PermissionedResolverImpl'
import { MirrorClient } from '@provenue/hedera'
import { type Address, createPublicClient, createWalletClient, encodeFunctionData, type Hex, http, type PublicClient } from 'viem'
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
const network = (process.env.AUDITOR_NETWORK ?? 'hedera:testnet') as 'hedera:testnet' | 'hedera:mainnet'
const hederaChain = network === 'hedera:mainnet' ? 295n : 296n
const rpc = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com'
const owner = privateKeyToAccount(need('ENS_OWNER_PRIVATE_KEY') as Hex)
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient
const wallet = createWalletClient({ chain: sepolia, account: owner, transport: http(rpc) })
const mirror = new MirrorClient(network)
const ens = new EnsReader(pub)

const agents = [
  { label: 'audit', accountId: need('AUDITOR_ACCOUNT_ID'), key: need('AUDITOR_PRIVATE_KEY'), resolver: need('ENS_RESOLVER_AUDIT') },
  { label: 'holdco', accountId: need('HOLDCO_ACCOUNT_ID'), key: need('HOLDCO_PRIVATE_KEY'), resolver: need('ENS_RESOLVER_HOLDCO') },
]

const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400)
for (const a of agents) {
  const name = `${a.label}.${root}`
  const signer = privateKeyToAccount((a.key.startsWith('0x') ? a.key : `0x${a.key}`) as Hex)
  const acc = await mirror.account(a.accountId)
  const evm = acc?.evm_address?.toLowerCase()
  if (!evm || evm !== signer.address.toLowerCase()) {
    throw new Error(`${name}: key address ${signer.address} is not the EVM address of ${a.accountId} (${evm ?? 'none'}); refusing to sign consent`)
  }
  const sig = await signer.signTypedData(ownedAccountConsent({ name, recordsChainId: sepolia.id, accountChainId: hederaChain, account: signer.address, expiresAt }))
  const dns = dnsEncode(name)
  const calls: Hex[] = [
    encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setData', args: [dns, ownedAccountsKey(hederaChain), encodeOwnedAccounts([signer.address])] }),
    encodeFunctionData({ abi: PermissionedResolverImplAbi, functionName: 'setData', args: [dns, ownedAccountProofKey(hederaChain, signer.address), encodeOwnedAccountProof(expiresAt, sig)] }),
  ]
  console.log(`${name}: declares ${a.accountId} (${signer.address}), consent until ${new Date(Number(expiresAt) * 1000).toISOString().slice(0, 10)}`)
  if (dry) continue
  const resolver = a.resolver as Address
  await pub.simulateContract({ account: owner, address: resolver, abi: PermissionedResolverImplAbi, functionName: 'multicall', args: [calls] } as never)
  const h = await wallet.writeContract({ address: resolver, abi: PermissionedResolverImplAbi, functionName: 'multicall', args: [calls] } as never)
  const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 600_000 })
  if (r.status !== 'success') throw new Error(`${name}: multicall reverted ${h}`)
  console.log(`  tx https://sepolia.etherscan.io/tx/${h}`)
}

// read back through the Universal Resolver, exactly as other agents and the web app do
for (const a of agents) {
  const name = `${a.label}.${root}`
  const p = await resolveAgent(ens, name, Number(hederaChain) as 295 | 296)
  for (const acct of p.ownedAccounts) console.log(`resolve ${name}: ${acct} consent ${p.ownedAccountConsent[acct]?.status}`)
  if (!p.ownedAccounts.length) console.log(`resolve ${name}: no owned accounts`)
}
