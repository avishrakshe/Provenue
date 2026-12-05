/**
 * Live end-to-end test of a NATIVE-HBAR ProvenueEarnout on Hedera testnet. Not a market listing: the
 * escrow is not posted to HCS and no ENS name goes into custody. It exercises what forge cannot:
 *   deploy with a gas reserve -> payable deposit -> HSS (HIP-1215) schedules finalize -> a customer pays
 *   with a plain CryptoTransfer -> evaluator-signed attest -> finalize -> HBAR payouts to EVM aliases.
 * Roles: seller = funder account, buyer = operator account, evaluator = a throwaway key (signature
 * submitted by the buyer), customer = funder via the Hedera SDK.
 *   pnpm tsx scripts/native-escrow-livetest.ts --check      (read-only: aliases + balances)
 *   pnpm tsx scripts/native-escrow-livetest.ts [--ask 3] [--window 90] [--grace 60]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { AccountId, Client, ContractId, Hbar, PrivateKey, TransferTransaction } from '@hiero-ledger/sdk'
import { createPublicClient, createWalletClient, defineChain, type Hex, http, parseAbi } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { loadEnv } from './env'

loadEnv()
const MIRROR = 'https://testnet.mirrornode.hedera.com'
const RPC = 'https://testnet.hashio.io/api'
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`)
  return i > 0 ? process.argv[i + 1]! : d
}
const hex = (k: string) => {
  const v = process.env[k]!.trim()
  return (v.startsWith('0x') ? v : `0x${v}`) as Hex
}
const SELLER = { id: '0.0.11726613', key: hex('FUNDER_PRIVATE_KEY') }
const BUYER = { id: process.env.HEDERA_OPERATOR_ACCOUNT_ID!.trim(), key: hex('HEDERA_OPERATOR_PRIVATE_KEY') }

type MirrorAcct = { evm_address: string; balance: { balance: number }; receiver_sig_required: boolean }
const acct = async (id: string) => (await (await fetch(`${MIRROR}/api/v1/accounts/${id}`)).json()) as MirrorAcct
const hbar = (tinybars: bigint | number) => `${(Number(tinybars) / 1e8).toFixed(4)} HBAR`

for (const [n, r] of [['seller', SELLER], ['buyer', BUYER]] as const) {
  const a = await acct(r.id)
  const addr = privateKeyToAccount(r.key).address.toLowerCase()
  console.log(`${n} ${r.id}: alias ${a.evm_address} ${addr === a.evm_address ? 'matches key' : `!= key ${addr}`}, ${hbar(a.balance.balance)}, receiverSigRequired ${a.receiver_sig_required}`)
  if (addr !== a.evm_address) throw new Error(`${n} key does not control ${r.id} over JSON-RPC`)
}
if (process.argv.includes('--check')) process.exit(0)

const askTinybars = BigInt(Math.round(Number(arg('ask', '3')) * 1e8))
const windowSeconds = BigInt(arg('window', '90'))
const grace = BigInt(arg('grace', '60'))
const chain = defineChain({ id: 296, name: 'hedera-testnet', nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } })
const pub = createPublicClient({ chain, transport: http(RPC) })
const sellerAcc = privateKeyToAccount(SELLER.key)
const buyerAcc = privateKeyToAccount(BUYER.key)
const sellerW = createWalletClient({ chain, account: sellerAcc, transport: http(RPC) })
const buyerW = createWalletClient({ chain, account: buyerAcc, transport: http(RPC) })
const evaluator = privateKeyToAccount(generatePrivateKey())
const art = JSON.parse(readFileSync(new URL('../contracts/hedera/out/ProvenueEarnout.sol/ProvenueEarnout.json', import.meta.url), 'utf8'))
const abi = art.abi
const view = parseAbi(['function status() view returns (uint8)', 'function windowRevenue() view returns (uint256)', 'function gasReserve() view returns (uint256)', 'function windowEnd() view returns (uint64)', 'function finalizeSchedule() view returns (address)', 'function price() view returns (uint256)', 'function keeper() view returns (address)'])
const STATUS = ['LISTED', 'ACTIVE', 'SETTLED', 'REFUNDED', 'CANCELLED', 'STALE']
const log: Record<string, unknown> = { askTinybars: askTinybars.toString(), windowSeconds: windowSeconds.toString(), grace: grace.toString(), evaluator: evaluator.address }
const ok = async (hash: Hex, what: string) => {
  const r = await pub.waitForTransactionReceipt({ hash })
  console.log(`${what}: ${r.status} https://hashscan.io/testnet/transaction/${hash}`)
  log[what] = hash
  if (r.status !== 'success') throw new Error(`${what} reverted`)
  return r
}

// 1. deploy (seller), 2 HBAR gas reserve
const deployTx = await sellerW.deployContract({
  abi,
  bytecode: art.bytecode.object,
  args: ['0x0000000000000000000000000000000000000000', sellerAcc.address, evaluator.address, askTinybars, windowSeconds, 120000, grace, 'livetest.provenue.eth', 1n],
  value: 2n * 10n ** 18n,
  gas: 3_000_000n,
})
const escrow = (await ok(deployTx, 'deploy')).contractAddress!
await new Promise((r) => setTimeout(r, 5000))
const escrowId = ((await (await fetch(`${MIRROR}/api/v1/contracts/${escrow}`)).json()) as { contract_id: string }).contract_id
log.escrow = escrowId
log.escrowEvm = escrow
const read = (fn: 'status' | 'windowRevenue' | 'gasReserve' | 'windowEnd' | 'finalizeSchedule' | 'price' | 'keeper') => pub.readContract({ address: escrow, abi: view, functionName: fn })
const keeper = (await read('keeper')) as `0x${string}`
log.keeper = keeper
console.log(`escrow ${escrowId} (${escrow}); keeper ${keeper} holds ${hbar((await read('gasReserve')) as bigint)}; escrow holds ${hbar((await pub.getBalance({ address: escrow })) / 10_000_000_000n)}`)

// 2. deposit (buyer) — exact ask, in weibars
const b0 = await pub.getBalance({ address: buyerAcc.address })
const s0 = await pub.getBalance({ address: sellerAcc.address })
const depositGas = BigInt(arg('deposit-gas', '2200000'))
const dep = await ok(await buyerW.writeContract({ address: escrow, abi, functionName: 'deposit', args: [1n], value: askTinybars * 10_000_000_000n, gas: depositGas }), 'deposit')
const sched = await read('finalizeSchedule')
console.log(`status ${STATUS[Number(await read('status'))]}, HSS finalize schedule ${sched}; deposit gas used ${dep.gasUsed} of ${depositGas}`)
log.depositGasUsed = dep.gasUsed.toString()
log.finalizeSchedule = sched

// 3. a customer pays the business: plain CryptoTransfer of 0.5 HBAR into the escrow
const client = Client.forTestnet().setOperator(AccountId.fromString(SELLER.id), PrivateKey.fromStringECDSA(SELLER.key.slice(2)))
const resp = await new TransferTransaction()
  .addHbarTransfer(AccountId.fromString(SELLER.id), new Hbar(-0.5))
  .addHbarTransfer(AccountId.fromString(ContractId.fromString(escrowId).toString()), new Hbar(0.5))
  .execute(client)
console.log(`customer payment: ${(await resp.getReceipt(client)).status} https://hashscan.io/testnet/transaction/${resp.transactionId}`)
client.close()
log.customerPayment = resp.transactionId.toString()
const rev = await read('windowRevenue')
console.log(`windowRevenue ${hbar(rev)} (expect 0.5)`)
log.windowRevenueTinybars = rev.toString()

// 4. wait for window end, then attest 0.1 HBAR verified (price = min(ask, 12 x 0.1) = 1.2 HBAR)
const end = Number(await read('windowEnd'))
const waitMs = Math.max(0, (end + 5) * 1000 - Date.now())
console.log(`waiting ${Math.round(waitMs / 1000)}s for window end`)
await new Promise((r) => setTimeout(r, waitMs))
const verified = 10_000_000n
const reportHash = `0x${'ab'.repeat(32)}` as Hex
const digest = (await pub.readContract({ address: escrow, abi, functionName: 'attestationDigest', args: [verified, reportHash] })) as Hex
// the contract prefixes the EIP-191 header itself, so sign the inner hash's prefixed form: recompute inner
const inner = (await import('viem')).keccak256((await import('viem')).encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }], [296n, escrow, verified, reportHash]))
const sig = await evaluator.signMessage({ message: { raw: inner } })
if ((await import('viem')).hashMessage({ raw: inner }) !== digest) throw new Error('digest mismatch')
await ok(await buyerW.writeContract({ address: escrow, abi, functionName: 'attest', args: [verified, reportHash, sig], gas: 300_000n }), 'attest')

// 5. let HSS run finalize at windowEnd + grace + 1; fall back to a manual call if it has not after 90s more
const due = (end + Number(grace) + 1) * 1000
console.log(`waiting for the scheduled finalize (due ${new Date(due).toISOString()})`)
let st = Number(await read('status'))
while (st === 1 && Date.now() < due + 90_000) {
  await new Promise((r) => setTimeout(r, 10_000))
  st = Number(await read('status'))
}
log.finalizedBy = st === 1 ? 'manual' : 'HSS schedule'
if (st === 1) {
  console.log('scheduled finalize did not run; calling finalize() manually')
  await ok(await buyerW.writeContract({ address: escrow, abi, functionName: 'finalize', args: [], gas: 400_000n }), 'finalize')
  st = Number(await read('status'))
}
const price = await read('price')
const b1 = await pub.getBalance({ address: buyerAcc.address })
const s1 = await pub.getBalance({ address: sellerAcc.address })
const left = await pub.getBalance({ address: escrow })
const keeperLeft = await pub.getBalance({ address: keeper })
console.log(`status ${STATUS[st]} via ${log.finalizedBy}; price ${hbar(price as bigint)}`)
console.log(`seller delta ${hbar((s1 - s0) / 10_000_000_000n)} (its 0.5 customer payment + fees included), buyer delta ${hbar((b1 - b0) / 10_000_000_000n)} (fees included)`)
console.log(`left in escrow ${hbar(left / 10_000_000_000n)} (expect 0); keeper ${hbar(keeperLeft / 10_000_000_000n)} (2 minus the scheduled call's fee)`)
Object.assign(log, { status: STATUS[st], priceTinybars: String(price), escrowLeftTinybars: (left / 10_000_000_000n).toString(), keeperLeftTinybars: (keeperLeft / 10_000_000_000n).toString() })

// 6. the unused reserve goes back to the seller
const kab = parseAbi(['function reclaim()'])
await ok(await buyerW.writeContract({ address: keeper, abi: kab, functionName: 'reclaim', gas: 200_000n }), 'reclaim')
console.log(`keeper after reclaim ${hbar((await pub.getBalance({ address: keeper })) / 10_000_000_000n)} (expect 0)`)
writeFileSync(new URL(`../deployments/native-escrow-livetest-${Date.now().toString(36)}.json`, import.meta.url), JSON.stringify(log, null, 2))
