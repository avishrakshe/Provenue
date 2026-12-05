/**
 * Evaluator job: for every ACTIVE earn-out escrow whose window has ended and that is not yet attested,
 * audit the ESCROW's own inbound payments over the window (customers paid the business's ENS name,
 * which pointed at the escrow), with the seller's account(s) declared as related, then attest the
 * verified revenue on-chain as the escrow's evaluator. The report itself is on HCS.
 *
 *   pnpm --filter @provenue/auditor attest-earnouts
 */
import { MirrorClient } from '@provenue/hedera'
import { createPublicClient, createWalletClient, defineChain, type Hex, http, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { Auditor } from './audit'
import type { AuditorConfig } from './config'

const ESCROW = parseAbi([
  'function status() view returns (uint8)',
  'function windowStart() view returns (uint64)',
  'function windowEnd() view returns (uint64)',
  'function attested() view returns (bool)',
  'function seller() view returns (address)',
  'function buyer() view returns (address)',
  'function evaluator() view returns (address)',
  'function native() view returns (bool)',
  'function attest(uint256 verifiedRevenue, bytes32 reportHash, bytes sig)',
])

interface ListingMsg {
  type: string
  listingId: string
  ensName: string
  escrow: string
  escrowEvm: `0x${string}`
  sellerAccount: string
}

export async function attestEarnouts(cfg: AuditorConfig, auditor: Auditor, marketTopic: string, log = console.log) {
  const mirror = new MirrorClient(cfg.network)
  const rpc = cfg.network === 'hedera:mainnet' ? 'https://mainnet.hashio.io/api' : 'https://testnet.hashio.io/api'
  const chain = defineChain({ id: cfg.network === 'hedera:mainnet' ? 295 : 296, name: cfg.network, nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } })
  const account = privateKeyToAccount((cfg.privateKey.startsWith('0x') ? cfg.privateKey : `0x${cfg.privateKey}`) as Hex)
  const pub = createPublicClient({ chain, transport: http(rpc) })
  const wallet = createWalletClient({ chain, account, transport: http(rpc) })
  const listings = (await mirror.topicMessages(marketTopic))
    .map((m) => {
      try {
        return JSON.parse(m.text) as ListingMsg
      } catch {
        return null
      }
    })
    .filter((x): x is ListingMsg => x?.type === 'provenue.market.listing')

  const out: { listingId: string; verifiedUsdMicros: string; tx: string; hcs: string }[] = []
  for (const l of listings) {
    const read = <T>(fn: string) => pub.readContract({ address: l.escrowEvm, abi: ESCROW, functionName: fn as never }) as Promise<T>
    const [status, start, end, attested, evaluator] = await Promise.all([
      read<number>('status'), read<bigint>('windowStart'), read<bigint>('windowEnd'), read<boolean>('attested'), read<`0x${string}`>('evaluator'),
    ]).catch(() => [255, 0n, 0n, true, '0x'] as const)
    if (status !== 1 || attested || Date.now() / 1000 < Number(end)) continue
    if (evaluator.toLowerCase() !== account.address.toLowerCase()) {
      log(`[evaluator] ${l.listingId}: evaluator is ${evaluator}, not us`)
      continue
    }
    // the buyer's own deposit lands in the escrow too: it must never count as revenue
    const buyerEvm = await read<`0x${string}`>('buyer')
    const buyerId = await mirror.accountIdFor(buyerEvm)
    const a = await auditor.run({
      account: l.escrow,
      days: 0,
      tier: 'deep',
      window: { from: Number(start), to: Number(end) },
      extraRelated: [l.sellerAccount, ...(buyerId ? [buyerId] : [])],
    })
    const verifiedUsdMicros = BigInt(a.report.result.verifiedExternalRevenueUsdMicros)
    // the escrow settles in its own unit: USDC micros (1:1 with USD micros) or, for a native-HBAR escrow, tinybars
    const native = await read<boolean>('native').catch(() => false)
    const verified = native ? usdMicrosToTinybars(verifiedUsdMicros, await mirror.exchangeRate()) : verifiedUsdMicros
    const hash = await wallet.writeContract({ address: l.escrowEvm, abi: ESCROW, functionName: 'attest', args: [verified, a.reportHash as Hex, '0x'], gas: 300_000n })
    await pub.waitForTransactionReceipt({ hash })
    log(`[evaluator] ${l.ensName}: attested verified ${verified}${native ? ' tinybars' : ' USDC micros'} ($${Number(verifiedUsdMicros) / 1e6}) (score ${a.report.result.authenticityScore}) tx ${hash} report ${a.hcs.hashscan}`)
    out.push({ listingId: l.listingId, verifiedUsdMicros: verifiedUsdMicros.toString(), tx: hash, hcs: a.hcs.hashscan })
  }
  return out
}

/**
 * USD micros -> tinybars at the mirror rate (1 HBAR = cent_equivalent / hbar_equivalent cents), the same
 * rate the audit used to value HBAR payments. Rounds down: never attests more than was verified.
 */
export function usdMicrosToTinybars(usdMicros: bigint, rate: { cent_equivalent: number; hbar_equivalent: number }): bigint {
  // USD = usdMicros / 1e6; HBAR per USD = 100 x hbar_equivalent / cent_equivalent; tinybars = HBAR x 1e8
  return (usdMicros * BigInt(rate.hbar_equivalent) * 10_000n) / BigInt(rate.cent_equivalent)
}
