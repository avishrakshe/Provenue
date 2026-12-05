/**
 * Serverless entry (Vercel detects Hono and serves the default export). Same app as main.ts; the
 * books are loaded lazily from HCS on the first write, so cold starts stay cheap.
 */
import { EnsReader, sepoliaClient } from '@provenue/ens'
import { hederaClient, MirrorClient } from '@provenue/hedera'
import { buildApp } from './app'
import { makeAuditor } from './audit'
import { BookKeeper } from './books'
import { loadConfig } from './config'
import { makeBuyer } from './costs'

const cfg = loadConfig()
const mirror = new MirrorClient(cfg.network)
const client = hederaClient({ network: cfg.network, accountId: cfg.accountId, privateKey: cfg.privateKey })
const books = new BookKeeper(client, mirror, cfg.booksTopic, cfg.name)

let rate: { at: number; v: bigint } | null = null
const mirrorHbarUsdMicros = async () => {
  if (rate && Date.now() - rate.at < 60_000) return rate.v
  const r = await mirror.exchangeRate()
  rate = { at: Date.now(), v: (BigInt(r.cent_equivalent) * 10_000n) / BigInt(r.hbar_equivalent) }
  return rate.v
}

const buyer = makeBuyer({ cfg, books, mirrorHbarUsdMicros })
const auditor = makeAuditor({ cfg, client, mirror, ens: new EnsReader(sepoliaClient(cfg.sepoliaRpc)), buyer })
const app = buildApp({ cfg, auditor, books, mirror, hbarUsdMicros: mirrorHbarUsdMicros })

export default app
