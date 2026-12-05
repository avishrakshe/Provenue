/**
 * Deploys ProvenueCustody on Sepolia (ENSv2 VerifiableFactory + PermissionedResolverImpl from the
 * generated deployments config; relayer address from RELAYER_PRIVATE_KEY).
 *   (cd contracts/sepolia && forge build) && pnpm tsx scripts/deploy-sepolia.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { ENS_SEPOLIA_V2 } from '@provenue/ens'
import { createPublicClient, createWalletClient, type Hex, http } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const owner = privateKeyToAccount(process.env.ENS_OWNER_PRIVATE_KEY as Hex)
const relayer = privateKeyToAccount(process.env.RELAYER_PRIVATE_KEY as Hex).address
const rpc = process.env.SEPOLIA_RPC_URL
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) })
const wallet = createWalletClient({ chain: sepolia, account: owner, transport: http(rpc) })
const art = JSON.parse(readFileSync(new URL('../contracts/sepolia/out/ProvenueCustody.sol/ProvenueCustody.json', import.meta.url), 'utf8'))
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [ENS_SEPOLIA_V2.VerifiableFactory, ENS_SEPOLIA_V2.PermissionedResolverImpl, relayer] })
const custody = (await pub.waitForTransactionReceipt({ hash })).contractAddress
console.log(`ProvenueCustody ${custody}\n  https://sepolia.etherscan.io/tx/${hash}\n  set CUSTODY_ADDRESS=${custody}`)
writeFileSync(new URL('../deployments/custody-sepolia.json', import.meta.url), JSON.stringify({ custody, relayer, tx: hash }, null, 2))
