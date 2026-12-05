/**
 * Moves testnet funds from the user's own wallet (FUNDER_PRIVATE_KEY) to Provenue's accounts.
 *   pnpm tsx scripts/funder.ts                      -> show the funder account and balances (read-only)
 *   pnpm tsx scripts/funder.ts --usdc HOLDCO_ACCOUNT_ID=60 HOLDCO_TREASURY_ACCOUNT_ID=40
 *   pnpm tsx scripts/funder.ts --hbar HEDERA_OPERATOR_ACCOUNT_ID=50
 * The funder is the builder's own wallet, so it must also be listed in OWN_ACCOUNTS (never revenue).
 */
import { AccountId, Client, Hbar, PrivateKey, TokenId, TransferTransaction } from '@hiero-ledger/sdk'
import { MirrorClient } from '@provenue/hedera'
import { privateKeyToAccount } from 'viem/accounts'
import { loadEnv } from './env'

loadEnv()
const USDC = '0.0.429274'
const key = process.env.FUNDER_PRIVATE_KEY as `0x${string}`
if (!key) throw new Error('FUNDER_PRIVATE_KEY not set')
const mirror = new MirrorClient('hedera:testnet')
const evm = privateKeyToAccount(key).address
let id = await mirror.accountIdFor(evm.toLowerCase())
let pk = PrivateKey.fromStringECDSA(key.slice(2))
if (!id) {
  // maybe an ED25519 account: look it up by public key
  pk = PrivateKey.fromStringED25519(key.slice(2))
  const r = await mirror.get<{ accounts: { account: string }[] }>(`/api/v1/accounts?account.publickey=${pk.publicKey.toStringRaw()}`)
  id = r?.accounts[0]?.account ?? null
}
if (!id) throw new Error(`no Hedera testnet account found for this key (EVM ${evm})`)
const a = await mirror.get<{ balance: { balance: number; tokens: { token_id: string; balance: number }[] } }>(`/api/v1/accounts/${id}`)
const usdc = (a?.balance.tokens.find((t) => t.token_id === USDC)?.balance ?? 0) / 1e6
console.log(`funder ${id}: ${(a?.balance.balance ?? 0) / 1e8} HBAR, ${usdc} USDC`)

const mode = process.argv.includes('--usdc') ? 'usdc' : process.argv.includes('--hbar') ? 'hbar' : null
if (!mode) process.exit(0)
const client = Client.forTestnet().setOperator(AccountId.fromString(id), pk)
for (const arg of process.argv.filter((x) => x.includes('='))) {
  const [envVar, amountStr] = arg.split('=')
  const to = process.env[envVar!]
  const amount = Number(amountStr)
  if (!to || !/^0\.0\.\d+$/.test(to) || !(amount > 0)) throw new Error(`bad target ${arg}`)
  const tx = new TransferTransaction()
  if (mode === 'usdc') {
    const units = Math.round(amount * 1e6)
    tx.addTokenTransfer(TokenId.fromString(USDC), AccountId.fromString(id), -units).addTokenTransfer(TokenId.fromString(USDC), AccountId.fromString(to), units)
  } else {
    tx.addHbarTransfer(AccountId.fromString(id), new Hbar(-amount)).addHbarTransfer(AccountId.fromString(to), new Hbar(amount))
  }
  const resp = await tx.execute(client)
  const rc = await resp.getReceipt(client)
  const txId = resp.transactionId.toString()
  console.log(`${amount} ${mode.toUpperCase()} -> ${envVar} ${to}: ${rc.status}  https://hashscan.io/testnet/transaction/${txId}`)
}
client.close()
