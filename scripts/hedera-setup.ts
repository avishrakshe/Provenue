/**
 * One-time Hedera setup for an agent account:
 *   - associates USDC with the account (so it can receive x402 USDC),
 *   - creates the HCS topics Provenue writes to (books, attestations, decisions) with the account's
 *     key as submit key (only our agents can write; anyone can read).
 *
 *   pnpm tsx scripts/hedera-setup.ts            (reads AUDITOR_* / HOLDCO_* from ../.env)
 * Prints the env lines to add. Idempotent for association (TOKEN_ALREADY_ASSOCIATED is fine).
 */
import { AccountId, TokenAssociateTransaction, TokenId } from '@hiero-ledger/sdk'
import { createTopic, hederaClient, type HederaNetwork, parseKey } from '@provenue/hedera'
import { loadEnv } from './env'

loadEnv()
const network = (process.env.AUDITOR_NETWORK ?? 'hedera:mainnet') as HederaNetwork
const usdc = network === 'hedera:mainnet' ? '0.0.456858' : '0.0.429274'
const accountId = process.env.AUDITOR_ACCOUNT_ID!
const key = process.env.AUDITOR_PRIVATE_KEY!
if (!accountId || !key) throw new Error('set AUDITOR_ACCOUNT_ID and AUDITOR_PRIVATE_KEY in .env')

const client = hederaClient({ network, accountId, privateKey: key })
try {
  const r = await (
    await new TokenAssociateTransaction()
      .setAccountId(AccountId.fromString(accountId))
      .setTokenIds([TokenId.fromString(usdc)])
      .freezeWith(client)
      .sign(parseKey(key))
  ).execute(client)
  console.log(`USDC ${usdc} associated: ${(await r.getReceipt(client)).status}`)
} catch (e) {
  console.log(`association: ${(e as Error).message}`)
}

const submitKey = parseKey(key)
const out: string[] = []
for (const [env, memo] of [
  ['HCS_BOOKS_TOPIC', 'provenue: agent books (revenue/cost rows + Merkle anchors)'],
  ['HCS_ATTEST_TOPIC', 'provenue: proof-of-real-revenue audit attestations'],
  ['HCS_DECISIONS_TOPIC', 'provenue: holdco decision log'],
  ['HCS_RELAYER_TOPIC', 'provenue: relayer actions (hedera -> sepolia)'],
  ['HCS_MARKET_TOPIC', 'provenue: market listings (open: any seller may post)'],
] as const) {
  if (process.env[env]) {
    out.push(`${env}=${process.env[env]}  (kept)`)
    continue
  }
  // The market is open to every seller. Every other topic is writable only by the agent that writes it:
  // books + attestations by the Auditor, decisions by Holdco, relayer actions by the relayer.
  const owner =
    env === 'HCS_DECISIONS_TOPIC'
      ? { id: process.env.HOLDCO_ACCOUNT_ID!, key: process.env.HOLDCO_PRIVATE_KEY! }
      : env === 'HCS_RELAYER_TOPIC'
        ? { id: process.env.RELAYER_HEDERA_ACCOUNT_ID!, key: process.env.RELAYER_HEDERA_PRIVATE_KEY! }
        : null
  const c = owner ? hederaClient({ network, accountId: owner.id, privateKey: owner.key }) : client
  const id = await createTopic(c, memo, env === 'HCS_MARKET_TOPIC' ? undefined : owner ? parseKey(owner.key) : submitKey)
  if (owner) c.close()
  out.push(`${env}=${id}`)
}
console.log(`\nAdd to .env (${network}):\n${out.join('\n')}`)
client.close()
