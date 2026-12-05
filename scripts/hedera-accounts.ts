/**
 * After the operator EVM address is funded with testnet HBAR: find the operator account (auto-created
 * from the EVM alias), then create one Hedera account per agent role (ECDSA key + EVM alias,
 * unlimited auto token associations so USDC can arrive), fund them, and write the ids into .env.
 *
 *   pnpm tsx scripts/hedera-accounts.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey } from '@hiero-ledger/sdk'
import { MirrorClient } from '@provenue/hedera'
import { privateKeyToAccount } from 'viem/accounts'
import { loadEnv } from './env'

loadEnv()
const envPath = new URL('../.env', import.meta.url)
const mirror = new MirrorClient('hedera:testnet')
const opKey = process.env.HEDERA_OPERATOR_PRIVATE_KEY as `0x${string}`
const opEvm = privateKeyToAccount(opKey).address
const opId = process.env.HEDERA_OPERATOR_ACCOUNT_ID || (await mirror.accountIdFor(opEvm.toLowerCase()))
if (!opId) throw new Error(`no Hedera account for ${opEvm} yet; fund it with testnet HBAR first`)
const bal = await mirror.get<{ balance: { balance: number } }>(`/api/v1/accounts/${opId}`)
console.log(`operator ${opId} (${opEvm}) balance ${(bal?.balance.balance ?? 0) / 1e8} HBAR`)

const client = Client.forTestnet().setOperator(AccountId.fromString(opId), PrivateKey.fromStringECDSA(opKey.slice(2)))
const roles: [idVar: string, keyVar: string, hbar: number][] = [
  ['AUDITOR_ACCOUNT_ID', 'AUDITOR_PRIVATE_KEY', 40],
  ['HOLDCO_ACCOUNT_ID', 'HOLDCO_PRIVATE_KEY', 40],
  ['HOLDCO_TREASURY_ACCOUNT_ID', 'HOLDCO_TREASURY_PRIVATE_KEY', 5],
  ['RELAYER_HEDERA_ACCOUNT_ID', 'RELAYER_HEDERA_PRIVATE_KEY', 15],
  ['SELLER_ACCOUNT_ID', 'SELLER_PRIVATE_KEY', 60],
]
// --small: bootstrap with ~1.5 HBAR each when the operator only got a faucet drip; top up later.
if (process.argv.includes('--small')) for (const r of roles) r[2] = 1.5
let env = readFileSync(envPath, 'utf8')
const set = (n: string, v: string) => {
  const re = new RegExp(`^${n}=.*$`, 'm')
  env = re.test(env) ? env.replace(re, `${n}=${v}`) : `${env.trimEnd()}\n${n}=${v}\n`
}
set('HEDERA_OPERATOR_ACCOUNT_ID', opId)
for (const [idVar, keyVar, hbar] of roles) {
  const existing = process.env[idVar]
  if (existing && existing !== '0.0.') {
    // top up to the target balance from the operator
    const cur = ((await mirror.get<{ balance: { balance: number } }>(`/api/v1/accounts/${existing}`))?.balance.balance ?? 0) / 1e8
    if (cur < hbar * 0.8) {
      const { TransferTransaction } = await import('@hiero-ledger/sdk')
      const add = Math.round((hbar - cur) * 1e8) / 1e8
      await (await new TransferTransaction().addHbarTransfer(opId, new Hbar(-add)).addHbarTransfer(existing, new Hbar(add)).execute(client)).getReceipt(client)
      console.log(`${idVar}=${existing} (kept; topped up +${add} HBAR)`)
    } else console.log(`${idVar}=${existing} (kept; ${cur} HBAR)`)
    continue
  }
  const key = PrivateKey.fromStringECDSA((process.env[keyVar] as string).slice(2))
  // The account may already exist: a transfer (e.g. USDC from a faucet) to its EVM address auto-creates
  // a "hollow" account. Reuse it and just top up HBAR; its first transaction signed by `key` completes it.
  const alias = privateKeyToAccount(process.env[keyVar] as `0x${string}`).address.toLowerCase()
  const hollow = await mirror.accountIdFor(alias)
  if (hollow) {
    set(idVar, hollow)
    writeFileSync(envPath, env, { mode: 0o600 })
    console.log(`${idVar}=${hollow}  (already exists via its EVM alias)  https://hashscan.io/testnet/account/${hollow}`)
    continue
  }
  const tx = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key)
    .setInitialBalance(new Hbar(hbar))
    .setMaxAutomaticTokenAssociations(-1)
    .execute(client)
  const id = (await tx.getReceipt(client)).accountId!.toString()
  set(idVar, id)
  writeFileSync(envPath, env, { mode: 0o600 }) // persist after every account, so a failure loses nothing
  console.log(`${idVar}=${id}  (${hbar} HBAR)  https://hashscan.io/testnet/account/${id}`)
}
// our own wallets: x402 payments from these are booked as TEST, never revenue
set('OWN_ACCOUNTS', [opId, ...roles.map(([idVar]) => env.match(new RegExp(`^${idVar}=(.*)$`, 'm'))?.[1] ?? '')].filter(Boolean).join(','))
writeFileSync(envPath, env, { mode: 0o600 })
console.log('\n.env updated. Next: get testnet USDC for HOLDCO / HOLDCO_TREASURY at https://faucet.circle.com (Hedera Testnet).')
client.close()
