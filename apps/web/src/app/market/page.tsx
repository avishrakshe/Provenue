import { mirror, settings, topicJson } from '@/lib/data'
import { hashscanContract, hashscanTopic } from '@provenue/hedera'
import { createPublicClient, defineChain, http, keccak256, parseAbi, toHex } from 'viem'

export const revalidate = 30

interface Listing {
  listingId: string
  ensName: string
  escrow: string
  escrowEvm: `0x${string}`
  askUsd: number
  /** 'HBAR' for a native escrow (amounts in tinybars), else the USDC token id (6 decimals). */
  asset?: string
  askUnits?: string
  windowSeconds: number
  multipleBps: number
  ensTokenIdAtListing: string
  registry?: `0x${string}`
  custodyDealId?: string
}
const ESCROW = parseAbi([
  'function status() view returns (uint8)',
  'function windowEnd() view returns (uint64)',
  'function windowRevenue() view returns (uint256)',
  'function price() view returns (uint256)',
  'function verifiedRevenue() view returns (uint256)',
])
const STATUS = ['LISTED', 'ACTIVE', 'SETTLED', 'REFUNDED', 'CANCELLED', 'STALE']
/** Escrow amounts are in the escrow's own unit: tinybars for a native-HBAR escrow, USDC micros otherwise. */
const amount = (l: Listing, units: number, dp: number) => (l.asset === 'HBAR' ? `${(units / 1e8).toFixed(dp)} ℏ` : `$${(units / 1e6).toFixed(dp)}`)

export default async function Market() {
  const listings = await topicJson<Listing>(settings.marketTopic, 'provenue.market.listing')
  const rpc = settings.network === 'hedera:mainnet' ? 'https://mainnet.hashio.io/api' : 'https://testnet.hashio.io/api'
  const hed = createPublicClient({ chain: defineChain({ id: settings.network === 'hedera:mainnet' ? 295 : 296, name: 'hedera', nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } }), transport: http(rpc) })
  const sep = createPublicClient({ transport: http(settings.sepoliaRpc) })
  const rows = await Promise.all(
    listings.map(async (l) => {
      const r = (fn: string) => hed.readContract({ address: l.escrowEvm, abi: ESCROW, functionName: fn as never }).catch(() => null)
      const [status, end, revenue, price, verified] = await Promise.all([r('status'), r('windowEnd'), r('windowRevenue'), r('price'), r('verifiedRevenue')])
      let liveTokenId: string | null = null
      if (l.registry) {
        liveTokenId = (
          (await sep
            .readContract({ address: l.registry, abi: parseAbi(['function getTokenId(uint256) view returns (uint256)']), functionName: 'getTokenId', args: [BigInt(keccak256(toHex(l.ensName.split('.')[0]!)))] })
            .catch(() => null)) as bigint | null
        )?.toString() ?? null
      }
      const stale = liveTokenId !== null && liveTokenId !== l.ensTokenIdAtListing && Number(status) === 0
      return { l, status: stale ? 'STALE' : STATUS[Number(status)] ?? '?', end: Number(end ?? 0), revenue: Number(revenue ?? 0), price: Number(price ?? 0), verified: Number(verified ?? 0) }
    }),
  )
  void mirror
  return (
    <>
      <h1>Market</h1>
      <p className="lead">
        Listings are HCS messages{settings.marketTopic && (<> on <a href={hashscanTopic(settings.network, settings.marketTopic)}>{settings.marketTopic} ↗</a></>)}. During the
        earn-out, customers keep paying the business&apos;s ENS name and the money lands in the escrow. A listing turns STALE if its ENSv2 token
        id changed after listing, which happens whenever someone&apos;s roles on the name change.
      </p>
      <table>
        <thead>
          <tr><th>Business</th><th>Status</th><th className="num">Ask</th><th className="num">Multiple</th><th className="num">Window revenue</th><th className="num">Verified</th><th className="num">Price</th><th>Escrow</th></tr>
        </thead>
        <tbody>
          {rows.map(({ l, status, end, revenue, price, verified }) => (
            <tr key={l.listingId}>
              <td><a href={`/agents/${l.ensName}`}>{l.ensName}</a></td>
              <td><span className={`pill ${status === 'SETTLED' ? 'ok' : status === 'STALE' || status === 'REFUNDED' ? 'bad' : 'warn'}`}>{status}</span>{status === 'ACTIVE' && <div className="muted">ends {new Date(end * 1000).toISOString().slice(0, 16)}Z</div>}</td>
              <td className="num">
                {l.asset === 'HBAR' && l.askUnits ? <>{amount(l, Number(l.askUnits), 2)}<div className="muted">≈ ${l.askUsd}</div></> : `$${l.askUsd}`}
              </td>
              <td className="num">{(l.multipleBps / 10000).toFixed(1)}×</td>
              <td className="num">{amount(l, revenue, 4)}</td>
              <td className="num">{amount(l, verified, 4)}</td>
              <td className="num">{price ? amount(l, price, 2) : '–'}</td>
              <td><a href={hashscanContract(settings.network, l.escrow)}>{l.escrow} ↗</a></td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={8} className="muted">No listings yet.</td></tr>}
        </tbody>
      </table>
    </>
  )
}
