// Local runner: a tick every 30s, or a single one with --once. In the cloud the same tick runs on a
// Vercel Schedule (apps/agents).   pnpm --filter @provenue/relayer start [--once]
import { makeRelayer } from './relayer'

const relayer = makeRelayer()
const once = process.argv.includes('--once')
do {
  await relayer.tick().catch((e) => console.error('[relayer] tick failed', e))
  if (!once) await new Promise((r) => setTimeout(r, 30_000))
} while (!once)
relayer.close()
