/**
 * Hedera -> Sepolia relayer. Trust model (see SECURITY.md): we run it; it acts ONLY on finalized
 * escrow events read from the Hedera mirror node, its key can do nothing on Sepolia but call
 * ProvenueCustody.release (the custody contract checks msg.sender == relayer), and every action it
 * takes is published to HCS before and after, so anyone can audit it. No funds are bridged.
 *
 *   pnpm --filter @provenue/relayer start          (loop)   |   ... start --once
 */
import { hederaClient, hashscanTopic, type HederaNetwork, MirrorClient, publish } from '@provenue/hedera'
import { canonical } from '@provenue/ledger'
import { createPublicClient, createWalletClient, decodeEventLog, type Hex, http, keccak256, parseAbi, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'

const env = (n: string) => {
  const v = process.env[n]?.trim()
  if (!v) throw new Error(`missing env ${n}`)
  return v
}
const network = (process.env.HOLDCO_NETWORK ?? 'hedera:testnet') as HederaNetwork
const mirror = new MirrorClient(network)
const client = hederaClient({ network, accountId: env('RELAYER_HEDERA_ACCOUNT_ID'), privateKey: env('RELAYER_HEDERA_PRIVATE_KEY') })
const topic = env('HCS_RELAYER_TOPIC')
const marketTopic = env('HCS_MARKET_TOPIC')
const custody = env('CUSTODY_ADDRESS') as `0x${string}`
const account = privateKeyToAccount(env('RELAYER_PRIVATE_KEY') as Hex)
const rpc = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com'
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) })
const wallet = createWalletClient({ chain: sepolia, account, transport: http(rpc) })

const ESCROW_EVENTS = parseAbi([
  'event Settled(address indexed buyer, address indexed seller, uint256 price, uint256 refund, uint256 windowRevenue, bytes32 reportHash)',
  'event Refunded(address indexed buyer, uint256 refund, uint256 windowRevenueToSeller)',
])
const CUSTODY = parseAbi([
  'function release(uint256 id, bool toBuyer, address buyerNameHolder, address buyerResolverAdmin, bytes32 hederaRef)',
  'function deal(uint256 id) view returns ((address seller,address sellerAgent,address registry,uint256 tokenId,address resolver,uint8 status,address newOwner,string hederaEscrow,bytes dnsName) d, string[] delegatedKeys)',
])

interface ListingMsg {
  type: string
  listingId: string
  ensName: string
  escrow: string
  escrowEvm?: `0x${string}`
  custodyDealId?: string
  /** Where the name goes on settlement (the buyer declares it when depositing; for holdco: its DeedHolder + vault). */
  buyerNameHolder?: `0x${string}`
  buyerResolverAdmin?: `0x${string}`
}
interface BuyerMsg {
  type: 'provenue.market.buyer'
  listingId: string
  buyerNameHolder: `0x${string}`
  buyerResolverAdmin: `0x${string}`
}

async function hcs(event: Record<string, unknown>) {
  const p = await publish(client, topic, canonical({ type: 'provenue.relayer', v: 1, relayer: account.address, ts: Math.floor(Date.now() / 1000), ...event }))
  return hashscanTopic(network, topic, p.sequence)
}

const hedRpc = network === 'hedera:mainnet' ? 'https://mainnet.hashio.io/api' : 'https://testnet.hashio.io/api'
const hed = createPublicClient({ transport: http(hedRpc) })
const ESCROW_BUYER = parseAbi(['function buyer() view returns (address)'])
const skipped = new Set<string>()

/**
 * The buyer's instructions for a listing (where the name goes). The market topic is open, so a message is
 * only trusted if the Hedera account that paid for it IS the escrow's buyer(): otherwise anyone could post
 * one and have a settled name released to themselves. Latest valid message wins.
 */
async function buyerFor(l: ListingMsg, msgs: { payer: string; body: ListingMsg | BuyerMsg | null }[]): Promise<BuyerMsg | null> {
  if (!l.escrowEvm) return null
  const buyerEvm = (await hed.readContract({ address: l.escrowEvm, abi: ESCROW_BUYER, functionName: 'buyer' })) as `0x${string}`
  const buyerId = await mirror.accountIdFor(buyerEvm)
  if (!buyerId) return null
  let found: BuyerMsg | null = null
  for (const m of msgs) {
    if (m.body?.type === 'provenue.market.buyer' && m.body.listingId === l.listingId && m.payer === buyerId) found = m.body as BuyerMsg
  }
  return found
}

async function tick() {
  const msgs = (await mirror.topicMessages(marketTopic)).map((m) => {
    try {
      return { payer: m.payer, body: JSON.parse(m.text) as ListingMsg | BuyerMsg }
    } catch {
      return { payer: m.payer, body: null }
    }
  })
  const listings = msgs.map((m) => m.body).filter((x): x is ListingMsg => x?.type === 'provenue.market.listing' && !!(x as ListingMsg).custodyDealId)
  for (const l of listings) {
    const d = (await pub.readContract({ address: custody, abi: CUSTODY, functionName: 'deal', args: [BigInt(l.custodyDealId!)] })) as unknown as [{ status: number }, string[]]
    if (d[0].status !== 1) continue // not IN_CUSTODY
    const logs = await mirror.get<{ logs: { data: string; topics: string[]; transaction_hash: string; timestamp: string }[] }>(
      `/api/v1/contracts/${l.escrow}/results/logs?order=desc&limit=25`,
    )
    let outcome: { toBuyer: boolean; ref: Hex; tx: string } | null = null
    for (const lg of logs?.logs ?? []) {
      try {
        const ev = decodeEventLog({ abi: ESCROW_EVENTS, data: lg.data as Hex, topics: lg.topics as [Hex, ...Hex[]] })
        outcome = { toBuyer: ev.eventName === 'Settled', ref: keccak256(toHex(lg.transaction_hash)), tx: lg.transaction_hash }
        break
      } catch {}
    }
    if (!outcome) continue
    const b = outcome.toBuyer ? await buyerFor(l, msgs) : null
    if (outcome.toBuyer && !b) {
      // log once per run, not every tick
      if (!skipped.has(l.listingId)) {
        skipped.add(l.listingId)
        await hcs({ action: 'skip', listingId: l.listingId, reason: "settled, but no name-holder message from the escrow's buyer account" })
      }
      continue
    }
    const before = await hcs({ action: 'release.intent', listingId: l.listingId, dealId: l.custodyDealId, toBuyer: outcome.toBuyer, hederaTx: outcome.tx })
    const hash = await wallet.writeContract({
      address: custody,
      abi: CUSTODY,
      functionName: 'release',
      args: [BigInt(l.custodyDealId!), outcome.toBuyer, b?.buyerNameHolder ?? account.address, b?.buyerResolverAdmin ?? account.address, outcome.ref],
    })
    const r = await pub.waitForTransactionReceipt({ hash })
    const after = await hcs({ action: 'release.done', listingId: l.listingId, sepoliaTx: hash, status: r.status })
    console.log(`[relayer] ${l.ensName}: ${outcome.toBuyer ? 'to buyer' : 'back to seller'} ${hash} (intent ${before}, done ${after})`)
  }
}

const once = process.argv.includes('--once')
do {
  await tick().catch((e) => console.error('[relayer] tick failed', e))
  if (!once) await new Promise((r) => setTimeout(r, 30_000))
} while (!once)
client.close()
