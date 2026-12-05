/**
 * The Auditor's evaluator job: attests verified window revenue for every ACTIVE earn-out escrow so
 * holdco can settle it. Used by attest-cli.ts and by the scheduled cloud runner (apps/agents).
 */
import { EnsReader, sepoliaClient } from '@provenue/ens'
import { hederaClient, MirrorClient } from '@provenue/hedera'
import { makeAuditor } from './audit'
import { BookKeeper } from './books'
import { loadConfig } from './config'
import { makeBuyer } from './costs'
import { attestEarnouts } from './earnouts'

export async function attestOnce() {
  const cfg = loadConfig()
  const market = process.env.HCS_MARKET_TOPIC
  if (!market) throw new Error('HCS_MARKET_TOPIC not set')
  const mirror = new MirrorClient(cfg.network)
  const client = hederaClient({ network: cfg.network, accountId: cfg.accountId, privateKey: cfg.privateKey })
  try {
    const books = new BookKeeper(client, mirror, cfg.booksTopic, cfg.name)
    await books.load()
    const mirrorHbarUsdMicros = async () => {
      const r = await mirror.exchangeRate()
      return (BigInt(r.cent_equivalent) * 10_000n) / BigInt(r.hbar_equivalent)
    }
    const auditor = makeAuditor({ cfg, client, mirror, ens: new EnsReader(sepoliaClient(cfg.sepoliaRpc)), buyer: makeBuyer({ cfg, books, mirrorHbarUsdMicros }) })
    return await attestEarnouts(cfg, auditor, market)
  } finally {
    client.close()
  }
}
