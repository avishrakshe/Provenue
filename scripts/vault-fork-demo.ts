/**
 * End-to-end Deed Vault flow. Runs against an anvil fork of Sepolia (default, throwaway anvil keys)
 * or live Sepolia (VAULT_LIVE=1, keys from .env).
 *   anvil --fork-url $SEPOLIA_RPC_URL --gas-limit 300000000 --code-size-limit 100000
 *   pnpm tsx scripts/vault-fork-demo.ts
 *
 * 1. mint a BasicAccount (Deed Vault) from the official BasicFactory
 * 2. the vault acquires a .eth name with its own PermissionedResolver (stands in for an acquired business)
 * 3. configure: allowlist + HOLDCO_REQUESTER (sign only)
 * 4. ALLOWED: holdco requests setText(agent-context) -> reviewer broadcasts -> executes
 * 5. REJECTED: holdco requests a name transfer to an unknown address -> NoPermission on-chain
 * 6. REJECTED: holdco requests setText on a non-allowlisted resolver -> TargetNotWhitelisted on-chain
 * 7. Delayed release: owner time-locks a name transfer -> PENDING
 */
import { ENS_SEPOLIA_V2 } from '@provenue/ens'
import { ETHRegistrarAbi } from '@provenue/ens/abi/ETHRegistrar'
import { PermissionedResolverImplAbi } from '@provenue/ens/abi/PermissionedResolverImpl'
import { VerifiableFactoryAbi } from '@provenue/ens/abi/VerifiableFactory'
import { dnsEncode, EnsReader, ETHRegistryAbi } from './ens-helpers'
import {
  bloxErrorName,
  broadcastApproved,
  pendingTimeLocks,
  configureVault,
  mintVault,
  requestCall,
  requestDelayedTransfer,
  SEL,
  toBloxmeta,
} from '@provenue/vault'
import {
  type Address,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeAbiParameters,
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
import { readFileSync } from 'node:fs'
import { loadEnv } from './env'

loadEnv()
const live = process.env.VAULT_LIVE === '1'
const rpc = live ? process.env.SEPOLIA_RPC_URL! : (process.env.ANVIL_URL ?? 'http://127.0.0.1:8545')
// anvil's well-known dev keys (fork only)
const K = {
  owner: (live ? process.env.VAULT_OWNER_PRIVATE_KEY : '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80') as Hex,
  broadcaster: (live ? process.env.VAULT_BROADCASTER_PRIVATE_KEY : '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d') as Hex,
  requester: (live ? process.env.HOLDCO_REQUESTER_PRIVATE_KEY : '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a') as Hex,
}
const recovery = (live ? process.env.VAULT_RECOVERY_ADDRESS : '0x90F79bf6EB2c4f870365E785982E1f101E93b906') as Address

const publicClient = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient
const wallet = (k: Hex) => createWalletClient({ account: privateKeyToAccount(k), chain: sepolia, transport: http(rpc) })
const owner = wallet(K.owner)
const broadcaster = wallet(K.broadcaster)
const requester = wallet(K.requester)
const tx = (h: Hex) => (live ? `https://sepolia.etherscan.io/tx/${h}` : h)
const log = (...a: unknown[]) => console.log(...a)

async function errorName(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'NO REVERT'
  } catch (e) {
    return bloxErrorName(e)
  }
}

// Resume a partially completed live run (the official factory mints one vault per owner):
//   RESUME_VAULT, RESUME_MINT_TX, RESUME_DEED_HOLDER, RESUME_LABEL, RESUME_RESOLVER
const resume = process.env.RESUME_VAULT
  ? {
      vault: process.env.RESUME_VAULT as Address,
      mintTx: (process.env.RESUME_MINT_TX ?? '0x') as Hex,
      deedHolder: process.env.RESUME_DEED_HOLDER as Address,
      label: process.env.RESUME_LABEL as string,
      resolver: process.env.RESUME_RESOLVER as Address,
    }
  : null

// 1. mint
let vault: Address
let mintTx: Hex
let deedHolder: Address
if (resume) {
  ;({ vault, mintTx, deedHolder } = resume)
  log(`1. resuming vault ${vault} (deed holder ${deedHolder})`)
} else {
  log('1. minting Deed Vault (BasicAccount) via official BasicFactory...')
  const minted = await mintVault(publicClient, sepolia, owner, {
    broadcaster: broadcaster.account.address,
    recovery,
    timeLockPeriodSec: 86_400n, // Bloxchain allows 1 to 90 days
  })
  vault = minted.vault
  mintTx = minted.txHash
  log(`   vault ${vault}  mint ${tx(mintTx)}`)
  // BasicAccount rejects ERC-1155, so acquired names sit in a ProvenueDeedHolder that only obeys the vault.
  const holderArtifact = JSON.parse(
    readFileSync(new URL('../contracts/sepolia/out/ProvenueDeedHolder.sol/ProvenueDeedHolder.json', import.meta.url), 'utf8'),
  )
  const holderDeploy = await owner.deployContract({ abi: holderArtifact.abi, bytecode: holderArtifact.bytecode.object, args: [vault] })
  deedHolder = (await publicClient.waitForTransactionReceipt({ hash: holderDeploy })).contractAddress as Address
  log(`   deed holder ${deedHolder} (vault-controlled)  ${tx(holderDeploy)}`)
}
const ctx = { publicClient, chain: sepolia, vault }

// 2. vault acquires a name with its own resolver (on the fork; live uses the custody release instead)
const label = resume?.label ?? `deed-${Date.now().toString(36)}`
const name = `${label}.eth`
const dns = dnsEncode(name)
let resolver: { proxyAddress: Address }
if (resume) {
  resolver = { proxyAddress: resume.resolver }
  log(`2. resuming ${name} with resolver ${resolver.proxyAddress}`)
} else {
const resolverDeploy = await owner.writeContract({
  address: ENS_SEPOLIA_V2.VerifiableFactory,
  abi: VerifiableFactoryAbi,
  functionName: 'deployProxy',
  args: [
    ENS_SEPOLIA_V2.PermissionedResolverImpl,
    BigInt(keccak256(toHex(`provenue-deed-${label}`))),
    encodeFunctionData({
      abi: PermissionedResolverImplAbi,
      functionName: 'initialize',
      args: [[{ account: vault, roleBitmap: (0x1111_1111n | (0x1111_1111n << 128n)) }], []],
    }),
  ],
})
const rr = await publicClient.waitForTransactionReceipt({ hash: resolverDeploy })
resolver = rr.logs
  .map((l) => {
    try {
      return decodeEventLog({ abi: VerifiableFactoryAbi, data: l.data, topics: l.topics })
    } catch {
      return null
    }
  })
  .find((e) => e?.eventName === 'ProxyDeployed')?.args as unknown as { proxyAddress: Address }
log(`2. resolver for ${name}: ${resolver.proxyAddress}`)
const secret = keccak256(toHex('s'))
const duration = 31_536_000n
const commitment = (await publicClient.readContract({
  address: ENS_SEPOLIA_V2.ETHRegistrar,
  abi: ETHRegistrarAbi,
  functionName: 'makeCommitment',
  args: [label, deedHolder, secret, '0x0000000000000000000000000000000000000000', resolver.proxyAddress, duration, toHex(0, { size: 32 })],
})) as Hex
await publicClient.waitForTransactionReceipt({
  hash: await owner.writeContract({ address: ENS_SEPOLIA_V2.ETHRegistrar, abi: ETHRegistrarAbi, functionName: 'commit', args: [commitment] }),
})
if (!live) {
  await publicClient.request({ method: 'evm_increaseTime' as never, params: [61] as never })
  await publicClient.request({ method: 'evm_mine' as never, params: [] as never })
}
else await new Promise((r) => setTimeout(r, 65_000))
const [base, premium] = (await publicClient.readContract({
  address: ENS_SEPOLIA_V2.ETHRegistrar,
  abi: ETHRegistrarAbi,
  functionName: 'getRegisterPrice',
  args: [label, duration, ENS_SEPOLIA_V2.MockUSDC],
})) as [bigint, bigint]
const erc20 = parseAbi(['function mint(address,uint256)', 'function approve(address,uint256) returns (bool)'])
await publicClient.waitForTransactionReceipt({ hash: await owner.writeContract({ address: ENS_SEPOLIA_V2.MockUSDC, abi: erc20, functionName: 'mint', args: [owner.account.address, base + premium] }) })
await publicClient.waitForTransactionReceipt({ hash: await owner.writeContract({ address: ENS_SEPOLIA_V2.MockUSDC, abi: erc20, functionName: 'approve', args: [ENS_SEPOLIA_V2.ETHRegistrar, base + premium] }) })
const regTx = await owner.writeContract({
  address: ENS_SEPOLIA_V2.ETHRegistrar,
  abi: ETHRegistrarAbi,
  functionName: 'register',
  args: [label, deedHolder, secret, '0x0000000000000000000000000000000000000000', resolver.proxyAddress, duration, ENS_SEPOLIA_V2.MockUSDC, toHex(0, { size: 32 })],
})
await publicClient.waitForTransactionReceipt({ hash: regTx })
log(`   ${name} registered to the vault's deed holder  ${tx(regTx)}`)
}

// 3. configure
log('3. configuring allowlist + HOLDCO_REQUESTER (sign-only)...')
const cfg = await configureVault(ctx, owner, broadcaster, requester.account.address, {
  resolvers: [resolver.proxyAddress],
  deedHolders: [deedHolder],
  routers: [],
  tokens: [],
})
log(`   guard batch ${tx(cfg.guardTx)}\n   role batch  ${tx(cfg.roleTx)}`)

// 4. allowed
const setTextParams = encodeAbiParameters(
  [{ type: 'bytes' }, { type: 'string' }, { type: 'string' }],
  [dns, 'agent-context', 'Acquired by holdco.provenue.eth. Repriced to 0.02 USDC/call.'],
)
const signedAllowed = await requestCall(ctx, requester, { target: resolver.proxyAddress, selector: SEL.ensSetText, params: setTextParams })
const exported = toBloxmeta(signedAllowed, ctx, { title: `setText agent-context on ${name}`, summary: 'holdco reprice' })
log(`4. ALLOWED: holdco signed setText; review queue file has ${Object.keys(exported.payload).length} payload fields`)
const ok = await broadcastApproved(ctx, broadcaster, signedAllowed)
const ens = new EnsReader(publicClient)
log(`   reviewer approved + broadcast ${tx(ok.hash)} -> agent-context = "${await ens.text(name, 'agent-context')}"`)

// 5. rejected: name transfer (holdco has no permission on transfers at all)
const thief = '0x000000000000000000000000000000000000bEEF' as Address
const tokenId = (await publicClient.readContract({ address: ENS_SEPOLIA_V2.ETHRegistry, abi: ETHRegistryAbi, functionName: 'getTokenId', args: [BigInt(keccak256(toHex(label)))] })) as bigint
const transferParams = encodeAbiParameters(
  [{ type: 'address' }, { type: 'uint256' }, { type: 'address' }],
  [ENS_SEPOLIA_V2.ETHRegistry, tokenId, thief],
)
const r5 = await errorName(
  requestCall(ctx, requester, { target: deedHolder, selector: SEL.nameTransfer, params: transferParams }).then((s) =>
    broadcastApproved(ctx, broadcaster, s),
  ),
)
log(`5. REJECTED: holdco name transfer to ${thief}: ${r5}`)

// 6. rejected: non-allowlisted target
const r6 = await errorName(
  requestCall(ctx, requester, { target: ENS_SEPOLIA_V2.PublicResolverV2, selector: SEL.ensSetText, params: setTextParams }).then((s) =>
    broadcastApproved(ctx, broadcaster, s),
  ),
)
log(`6. REJECTED: setText on non-allowlisted resolver ${ENS_SEPOLIA_V2.PublicResolverV2}: ${r6}`)

// 7. delayed release
const approvedBuyer = owner.account.address
const delayed = await requestDelayedTransfer(ctx, owner, {
  deedHolder,
  params: encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'address' }], [ENS_SEPOLIA_V2.ETHRegistry, tokenId, approvedBuyer]),
})
const pending = await pendingTimeLocks(ctx, owner)
const last = pending.at(-1)
log(`7. DELAYED RELEASE requested by owner ${tx(delayed.hash)} -> txId ${last?.txId} ${last?.status}, releases ${last ? new Date(last.releaseTime * 1000).toISOString() : '?'}`)
log(JSON.stringify({ vault, deedHolder, name, resolver: resolver.proxyAddress, mintTx, guardTx: cfg.guardTx, roleTx: cfg.roleTx, allowedTx: ok.hash, rejectedTransfer: r5, rejectedTarget: r6, delayedTx: delayed.hash }, null, 2))
if (live) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(new URL('../deployments/vault-sepolia.json', import.meta.url), JSON.stringify({ vault, deedHolder, name, resolver: resolver.proxyAddress, links: { mint: tx(mintTx), guardBatch: tx(cfg.guardTx), roleBatch: tx(cfg.roleTx), allowedSetText: tx(ok.hash), delayedRelease: tx(delayed.hash) }, rejected: { holdcoNameTransfer: r5, nonAllowlistedTarget: r6 }, pendingTimeLock: last }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
  log('wrote deployments/vault-sepolia.json')
}
