// Read-only: the market as holdco sees it (listings, escrow status, staleness). Spends nothing.
import { holdcoClient } from './chain'
import { loadConfig } from './config'
import { makeCapabilities } from './plugin'

const cfg = loadConfig()
const hiero = holdcoClient(cfg)
const caps = makeCapabilities(cfg, hiero)
for (const l of await caps.listListings()) {
  console.log(`${l.listingId.padEnd(22)} ${l.ensName.padEnd(24)} ${String(l.escrowStatus).padEnd(8)} ask $${l.askUsd} ${l.asset ?? 'USDC'} escrow ${l.escrow}`)
}
console.log(`holdco USDC ${Number(await caps.evm.usdcBalance()) / 1e6}, HBAR ${Number(await caps.evm.hbarBalanceTinybars()) / 1e8}`)
console.log(`LLM: ${process.env.AI_GATEWAY_API_KEY ? 'AI Gateway key set' : 'none'} (${cfg.model})`)
hiero.close()
