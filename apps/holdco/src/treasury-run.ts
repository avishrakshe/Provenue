// One treasury check from the command line. --dry-run decides and prints, but neither logs to HCS nor trades.
//   cd apps/holdco && pnpm exec tsx --env-file-if-exists=../../.env --env-file-if-exists=../../.env.local src/treasury-run.ts [--dry-run]
import { holdcoClient } from './chain'
import { loadConfig } from './config'
import { makeTreasury } from './treasury'

const cfg = loadConfig()
const hiero = holdcoClient(cfg)
try {
  const t = makeTreasury(cfg, hiero, cfg.network === 'hedera:mainnet' ? 'https://mainnet.mirrornode.hedera.com' : 'https://testnet.mirrornode.hedera.com')
  const r = await t.once(console.log, process.argv.includes('--dry-run'))
  console.log(JSON.stringify({ decision: r.decision, model: r.model, overridden: r.overridden }, null, 2))
} finally {
  hiero.close()
}
