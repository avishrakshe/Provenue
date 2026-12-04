import { serve } from '@hono/node-server'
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
await books.load()

let rate: { at: number; v: bigint } | null = null
const mirrorHbarUsdMicros = async () => {
  if (rate && Date.now() - rate.at < 60_000) return rate.v
  const r = await mirror.exchangeRate()
  rate = { at: Date.now(), v: (BigInt(r.cent_equivalent) * 10_000n) / BigInt(r.hbar_equivalent) }
  return rate.v
}

const buyer = makeBuyer({ cfg, books, mirrorHbarUsdMicros })
const ens = new EnsReader(sepoliaClient(cfg.sepoliaRpc))
const auditor = makeAuditor({ cfg, client, mirror, ens, buyer })
const app = buildApp({ cfg, auditor, books, mirror, hbarUsdMicros: mirrorHbarUsdMicros })

serve({ fetch: app.fetch, port: cfg.port }, (i) =>
  console.log(`[auditor] ${cfg.name} on ${cfg.network} as ${cfg.accountId}, http://localhost:${i.port}`),
)
