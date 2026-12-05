// Local runner: one cycle every HOLDCO_CYCLE_SECONDS (default 120), or a single one with --once.
// In the cloud the same cycle runs on a Vercel Schedule (apps/agents).
import { makeHoldco } from './run'

const holdco = makeHoldco()
const once = process.argv.includes('--once')
const everySec = Number(process.env.HOLDCO_CYCLE_SECONDS ?? 120)
do {
  await holdco.once().catch((e) => console.error('[holdco] cycle failed', e))
  if (!once) await new Promise((r) => setTimeout(r, everySec * 1000))
} while (!once)
holdco.close()
