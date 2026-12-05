/**
 * Splits the funded Sepolia deployer (ENS owner) balance across the roles that send transactions.
 * The HOLDCO_REQUESTER key only signs requests and gets nothing.
 *   pnpm tsx scripts/fund-sepolia.ts
 */
import { createPublicClient, createWalletClient, formatEther, type Hex, http, parseEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const rpc = process.env.SEPOLIA_RPC_URL
const from = privateKeyToAccount(process.env.ENS_OWNER_PRIVATE_KEY as Hex)
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) })
const wallet = createWalletClient({ chain: sepolia, account: from, transport: http(rpc) })
console.log(`deployer ${from.address}: ${formatEther(await pub.getBalance({ address: from.address }))} ETH`)
const plan: [string, string][] = [
  // Sized for a few gwei of headroom; Sepolia was ~0.0005 gwei on 2026-12-05.
  ['VAULT_OWNER_PRIVATE_KEY', '0.012'], // ~77M-gas BasicAccount mint + config
  ['VAULT_BROADCASTER_PRIVATE_KEY', '0.008'],
  ['RELAYER_PRIVATE_KEY', '0.006'],
  ['SELLER_SEPOLIA_PRIVATE_KEY', '0.008'],
]
for (const [k, eth] of plan) {
  const to = privateKeyToAccount(process.env[k] as Hex).address
  const have = await pub.getBalance({ address: to })
  if (have >= parseEther(eth) / 2n) {
    console.log(`${k}: already ${formatEther(have)} ETH`)
    continue
  }
  const hash = await wallet.sendTransaction({ to, value: parseEther(eth) })
  await pub.waitForTransactionReceipt({ hash })
  console.log(`${k} ${to}: +${eth} ETH  https://sepolia.etherscan.io/tx/${hash}`)
}
