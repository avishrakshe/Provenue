/** Replays mined, reverted Sepolia txs at their parent block and names the Bloxchain error. */
import { bloxErrorName } from '@provenue/vault'
import { createPublicClient, type Hex, http } from 'viem'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const pc = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) })
for (const hash of process.argv.slice(2) as Hex[]) {
  const tx = await pc.getTransaction({ hash })
  try {
    await pc.call({ account: tx.from, to: tx.to!, data: tx.input, gas: tx.gas, blockNumber: tx.blockNumber! - 1n })
    console.log(`${hash}: replay did not revert`)
  } catch (e) {
    const err = e as { shortMessage?: string; walk?: (fn: (x: unknown) => boolean) => unknown; cause?: unknown }
    const raw = (err.walk?.((x) => typeof (x as { data?: unknown }).data === 'string') as { data?: string } | undefined)?.data
    console.log(`${hash}: ${raw ? bloxErrorName(`signature: ${raw}`) : bloxErrorName(e)}`)
    console.log(`  short: ${err.shortMessage}`)
    console.log(`  raw revert data: ${raw ?? '(none)'}`)
  }
}
