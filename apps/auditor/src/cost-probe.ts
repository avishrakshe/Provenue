// Runs the auditor's own purchase path once (price feed, then inference) and prints what happened.
import { hederaClient, MirrorClient } from '@provenue/hedera'
import { BookKeeper } from './books'
import { loadConfig } from './config'
import { makeBuyer } from './costs'

const cfg = loadConfig()
const mirror = new MirrorClient(cfg.network)
const client = hederaClient({ network: cfg.network, accountId: cfg.accountId, privateKey: cfg.privateKey })
const books = new BookKeeper(client, mirror, cfg.booksTopic, cfg.name)
await books.load()
const mirrorHbarUsdMicros = async () => {
  const r = await mirror.exchangeRate()
  return (BigInt(r.cent_equivalent) * 10_000n) / BigInt(r.hbar_equivalent)
}
const buyer = makeBuyer({ cfg, books, mirrorHbarUsdMicros })
console.log('price:', await buyer.hbarPrice())
if (process.argv.includes('--inference')) console.log('inference:', await buyer.complete('Reply with one word.', 'ping'))
console.log('cost rows:', books.entries().filter((e) => e.kind === 'cost').map((e) => `${e.usdMicros} ${e.counterparty} ${e.memo}`))
client.close()
