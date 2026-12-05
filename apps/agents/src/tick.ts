/**
 * Provenue's always-on agents, as one private scheduled Vercel Function (no public URL: only Vercel's
 * scheduler can invoke it). Every tick runs, in order:
 *   1. the Auditor's evaluator job  - attests verified revenue for ACTIVE earn-out escrows
 *   2. one holdco acquisition cycle - audits new listings, decides, deposits / settles, logs to HCS
 *   3. one relayer tick             - releases ENS names from custody once an escrow has finalized
 * Each step is idempotent against chain state (escrow status, custody deal status, holdco's and the
 * relayer's own HCS logs), so a late, repeated or overlapping tick does no harm. A step that fails is
 * logged and the next one still runs.
 */
import { handleSchedule } from '@vercel/schedules'
import { attestOnce } from '../../auditor/src/attest-run'
import { makeHoldco } from '../../holdco/src/run'
import { makeRelayer } from '../../relayer/src/relayer'

const log = (...a: unknown[]) => console.log(...a)

async function step(name: string, fn: () => Promise<unknown>) {
  const t0 = Date.now()
  try {
    const r = await fn()
    log(`[agents] ${name} ok in ${Date.now() - t0}ms`, r === undefined ? '' : JSON.stringify(r).slice(0, 2000))
    return true
  } catch (e) {
    console.error(`[agents] ${name} FAILED after ${Date.now() - t0}ms:`, (e as Error).stack ?? e)
    return false
  }
}

export async function tickAll() {
  const ok = [
    await step('evaluator (attest earn-outs)', () => attestOnce()),
    await step('holdco cycle', async () => {
      const h = makeHoldco(log)
      try {
        await h.once()
      } finally {
        h.close()
      }
    }),
    await step('relayer tick', async () => {
      const r = makeRelayer(log)
      try {
        await r.tick()
      } finally {
        r.close()
      }
    }),
  ]
  return ok.every(Boolean)
}

export const POST = handleSchedule(async (meta) => {
  log(`[agents] ${meta.name} run ${meta.executionId} scheduled ${meta.scheduledAt.toISOString()}`)
  // runs that piled up during an outage: only the latest is worth doing (all state is re-read anyway)
  if (Date.now() - meta.scheduledAt.getTime() > 20 * 60_000) {
    log('[agents] stale occurrence, skipping')
    return
  }
  if (!(await tickAll())) throw new Error('one or more agent steps failed (see log above)')
})
