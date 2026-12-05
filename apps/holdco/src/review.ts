/**
 * The human side of holdco's Deed Vault: review the record changes holdco has asked for.
 *
 *   pnpm vault:review                  list requests and their status
 *   pnpm vault:review approve <seq>    check it, then submit it to the vault as its broadcaster
 *   pnpm vault:review reject <seq> [note]
 *
 * Approve checks that the signed payload is exactly the change described (target, function, name, key,
 * value) before anything is sent; the vault then enforces role, function and target allowlist on-chain.
 * Every verdict is written to the HCS decision topic from the reviewer's own Hedera account, which is
 * how holdco learns the outcome (and stops asking after a rejection).
 */
import { decodeAbiParameters, type Hex, http, createWalletClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { dnsEncode, EnsReader, sepoliaClient } from '@provenue/ens'
import { hashscanTopic, hederaClient, type HederaNetwork, MirrorClient, publish } from '@provenue/hedera'
import { canonical } from '@provenue/ledger'
import { bloxErrorName, broadcastApproved, metaFromWire, SEL, signerNonce, simulateApproval } from '@provenue/vault'
import { readQueue, requestStatus, type VaultRequest, type VaultReview } from './deeds'

const env = (k: string, d = '') => process.env[k]?.trim() || d
const need = (k: string) => env(k) || (() => { throw new Error(`missing env ${k}`) })()

const network = env('HOLDCO_NETWORK', 'hedera:testnet') as HederaNetwork
const topic = need('HCS_DECISIONS_TOPIC')
const holdco = need('HOLDCO_ACCOUNT_ID')
const reviewerId = env('VAULT_REVIEWER_ACCOUNT_ID') || need('HOLDCO_TREASURY_ACCOUNT_ID')
const reviewerKey = env('VAULT_REVIEWER_PRIVATE_KEY') || env('HOLDCO_TREASURY_PRIVATE_KEY')
/** Verdicts go to their own topic: only the reviewer's key can write there (the decision topic is holdco's). */
const reviewTopic = need('HCS_VAULT_REVIEW_TOPIC')
const vault = need('VAULT_ADDRESS') as `0x${string}`
const pc = sepoliaClient(env('SEPOLIA_RPC_URL') || undefined)
const ens = new EnsReader(pc)
const mirror = new MirrorClient(network)
const ctx = { publicClient: pc, chain: sepolia, vault }

/** True when the signed meta-transaction does exactly what the queued message says. */
function matches(r: VaultRequest): string | null {
  const m = metaFromWire(r.signed)
  const p = m.txRecord.params
  if (p.target.toLowerCase() !== r.resolver.toLowerCase()) return `signed target ${p.target} is not the stated resolver ${r.resolver}`
  if (p.executionSelector.toLowerCase() !== SEL.ensSetText.toLowerCase()) return `signed function ${p.executionSelector} is not setText`
  const [dns, key, value] = decodeAbiParameters([{ type: 'bytes' }, { type: 'string' }, { type: 'string' }], p.executionParams as Hex)
  if (dns.toLowerCase() !== dnsEncode(r.name).toLowerCase()) return `signed name does not match ${r.name}`
  if (key !== r.call.key || value !== r.call.value) return 'signed key/value differ from the stated change'
  if (m.params.signer.toLowerCase() !== r.signer.toLowerCase()) return 'signer differs'
  return null
}

async function verdict(v: Omit<VaultReview, 'type' | 'v'>) {
  if (!reviewerKey) throw new Error('missing VAULT_REVIEWER_PRIVATE_KEY (or HOLDCO_TREASURY_PRIVATE_KEY): the verdict is signed by the reviewer account')
  const client = hederaClient({ network, accountId: reviewerId, privateKey: reviewerKey })
  try {
    const p = await publish(client as never, reviewTopic, canonical({ type: 'provenue.vault.review', v: 1, ...v }))
    console.log(`verdict logged: ${hashscanTopic(network, reviewTopic, p.sequence)}`)
  } finally {
    client.close()
  }
}

const [cmd = 'list', seqArg, ...noteParts] = process.argv.slice(2)
const { requests, reviews } = await readQueue(mirror, { decisions: topic, reviews: reviewTopic }, holdco, reviewerId)
const signer = requests.at(-1)?.req.signer
const reader = createWalletClient({ account: privateKeyToAccount(need('VAULT_BROADCASTER_PRIVATE_KEY') as Hex), chain: sepolia, transport: http(env('SEPOLIA_RPC_URL') || undefined) })
const nonce = signer ? await signerNonce(ctx, reader, signer) : 0n
const now = Math.floor(Date.now() / 1000)
const rows = requests.map(({ seq, req }) => ({ seq, req, status: requestStatus(req, reviews.get(seq), nonce, now) }))

if (cmd === 'list') {
  if (rows.length === 0) console.log('no vault requests yet')
  for (const { seq, req, status } of rows) {
    const live = await ens.text(req.name, req.call.key)
    console.log(`\n#${seq}  ${status.toUpperCase()}  ${req.name}  ${req.call.fn}(${req.call.key})  expires ${new Date(req.deadline * 1000).toISOString()}`)
    console.log(`  now:  ${JSON.stringify(live)}`)
    console.log(`  to:   ${JSON.stringify(req.call.value)}`)
    console.log(`  why:  ${req.reason}`)
    const bad = matches(req)
    console.log(`  payload: ${bad ? `DOES NOT MATCH (${bad})` : 'matches the stated change'}`)
    if (status === 'pending' && !bad) {
      const err = await simulateApproval(ctx, reader.account.address, metaFromWire(req.signed))
      console.log(`  dry run: ${err ? `the vault would REFUSE it: ${err}` : 'the vault would execute it'}`)
    }
  }
} else if (cmd === 'approve' || cmd === 'reject') {
  const row = rows.find((r) => r.seq === Number(seqArg))
  if (!row) throw new Error(`no request #${seqArg}`)
  if (row.status !== 'pending') throw new Error(`request #${row.seq} is ${row.status}, not pending`)
  if (cmd === 'reject') {
    await verdict({ request: row.seq, verdict: 'rejected', note: noteParts.join(' ') || undefined })
  } else {
    const bad = matches(row.req)
    if (bad) throw new Error(`refusing to approve #${row.seq}: ${bad}`)
    let hash: string
    try {
      hash = (await broadcastApproved(ctx, reader, metaFromWire(row.req.signed))).hash
    } catch (e) {
      const error = bloxErrorName(e)
      console.error(`the vault refused it: ${error}`)
      await verdict({ request: row.seq, verdict: 'failed', error })
      process.exit(1)
    }
    console.log(`executed by the vault: https://sepolia.etherscan.io/tx/${hash}`)
    console.log(`${row.req.name} ${row.req.call.key} now: ${JSON.stringify(await ens.text(row.req.name, row.req.call.key))}`)
    await verdict({ request: row.seq, verdict: 'approved', tx: hash })
  }
} else if (cmd === 'record' && seqArg && noteParts[0]) {
  // log the verdict for a request already executed on-chain (e.g. if logging failed after the broadcast)
  const row = requests.find((r) => r.seq === Number(seqArg))
  if (!row) throw new Error(`no request #${seqArg}`)
  if (reviews.has(row.seq)) throw new Error(`#${row.seq} already has a verdict`)
  const receipt = await pc.getTransactionReceipt({ hash: noteParts[0] as Hex })
  if (receipt.status !== 'success' || receipt.to?.toLowerCase() !== vault.toLowerCase()) throw new Error('that tx is not a successful call to the vault')
  await verdict({ request: row.seq, verdict: 'approved', tx: noteParts[0] })
} else {
  console.log('usage: pnpm vault:review [list | approve <seq> | reject <seq> [note] | record <seq> <sepoliaTx>]')
}
