/**
 * Keyless dry run of the Proof-of-Real-Revenue analysis against live mirror-node data.
 *   pnpm tsx scripts/audit-dry-run.ts 0.0.12345 [days] [mainnet|testnet]
 * Nothing is paid, signed or published.
 */
import { analyze, collectSnapshot } from '@provenue/analysis'
import { MirrorClient } from '@provenue/hedera'

const account = process.argv[2]
const days = Number(process.argv[3] ?? 30)
const network = process.argv[4] === 'testnet' ? 'hedera:testnet' : 'hedera:mainnet'
if (!account) throw new Error('usage: audit-dry-run.ts 0.0.x [days] [mainnet|testnet]')
const usdc = network === 'hedera:mainnet' ? '0.0.456858' : '0.0.429274'

const mirror = new MirrorClient(network)
const now = Math.floor(Date.now() / 1000)
const t0 = Date.now()
const snapshot = await collectSnapshot(mirror, {
  network,
  subject: account,
  window: { from: now - days * 86400, to: now },
  usdTokens: [usdc],
  now,
})
const r = analyze(snapshot)
const usd = (m: bigint) => `$${(Number(m) / 1e6).toFixed(4)}`
console.log(`subject ${account} on ${network}, ${days}d window, collected in ${Date.now() - t0}ms`)
console.log(`accounts fetched: ${Object.keys(snapshot.accounts).length}; payments: ${r.paymentCount}; payers: ${r.payerCount}`)
console.log(`total ${usd(r.totalRevenueUsdMicros)}  verified ${usd(r.verifiedExternalRevenueUsdMicros)} (${r.verifiedShareBps / 100}%)`)
console.log(`score ${r.authenticityScore}  verdict ${r.verdict}  HHI ${r.concentration.hhiBps}bps  top payer ${r.concentration.topPayerShareBps / 100}%`)
console.log(`related set: ${r.relatedSet.join(', ')}`)
for (const p of r.payers.slice(0, 15)) {
  console.log(`  ${p.payer.padEnd(14)} ${String(p.payments).padStart(4)} pays ${usd(p.totalUsdMicros).padStart(10)}  ${p.verified ? 'OK ' : 'XX '} ${p.flags.map((f) => `${f.code}(${f.evidence})`).join('; ')}`)
}
