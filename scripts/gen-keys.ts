/**
 * Generates fresh keys for every Provenue role and writes them into ../.env (git-ignored), starting
 * from .env.example. Prints ONLY public addresses. Refuses to overwrite an existing .env.
 *
 *   pnpm tsx scripts/gen-keys.ts
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const envPath = new URL('../.env', import.meta.url)
const examplePath = new URL('../.env.example', import.meta.url)
if (existsSync(envPath)) throw new Error('.env already exists; not overwriting')

const keys: Record<string, `0x${string}`> = {
  // Hedera testnet funding/operator key: the user funds its EVM address; scripts/hedera-accounts.ts
  // then creates the agent accounts from it.
  HEDERA_OPERATOR_PRIVATE_KEY: generatePrivateKey(),
  AUDITOR_PRIVATE_KEY: generatePrivateKey(),
  HOLDCO_PRIVATE_KEY: generatePrivateKey(),
  HOLDCO_TREASURY_PRIVATE_KEY: generatePrivateKey(),
  RELAYER_HEDERA_PRIVATE_KEY: generatePrivateKey(),
  SELLER_PRIVATE_KEY: generatePrivateKey(),
  // Sepolia
  ENS_OWNER_PRIVATE_KEY: generatePrivateKey(),
  RELAYER_PRIVATE_KEY: generatePrivateKey(),
  VAULT_OWNER_PRIVATE_KEY: generatePrivateKey(),
  VAULT_BROADCASTER_PRIVATE_KEY: generatePrivateKey(),
  VAULT_RECOVERY_PRIVATE_KEY: generatePrivateKey(),
  HOLDCO_REQUESTER_PRIVATE_KEY: generatePrivateKey(),
  SELLER_SEPOLIA_PRIVATE_KEY: generatePrivateKey(),
}

let env = readFileSync(examplePath, 'utf8')
const set = (name: string, value: string) => {
  const re = new RegExp(`^${name}=.*$`, 'm')
  env = re.test(env) ? env.replace(re, `${name}=${value}`) : `${env.trimEnd()}\n${name}=${value}\n`
}
for (const [k, v] of Object.entries(keys)) set(k, v)
set('VAULT_RECOVERY_ADDRESS', privateKeyToAccount(keys.VAULT_RECOVERY_PRIVATE_KEY!).address)
set('HEDERA_OPERATOR_ACCOUNT_ID', '')
writeFileSync(envPath, env, { mode: 0o600 })

const addr = (k: string) => privateKeyToAccount(keys[k]!).address
console.log('Wrote .env (git-ignored). Public addresses:\n')
console.log(`FUND (Sepolia, ~0.3 ETH)       ENS owner / deployer : ${addr('ENS_OWNER_PRIVATE_KEY')}`)
console.log(`FUND (Hedera testnet HBAR)     operator EVM address : ${addr('HEDERA_OPERATOR_PRIVATE_KEY')}`)
console.log('\nOther roles (funded from the above by scripts, no action needed):')
for (const k of Object.keys(keys).filter((k) => !['ENS_OWNER_PRIVATE_KEY', 'HEDERA_OPERATOR_PRIVATE_KEY'].includes(k))) {
  console.log(`  ${k.replace('_PRIVATE_KEY', '').padEnd(24)} ${addr(k)}`)
}
