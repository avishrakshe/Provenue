/**
 * Listings live on an HCS "market" topic (anyone can read; sellers post). Each listing names the
 * Hedera earn-out escrow, the ENS name of the business and the ENSv2 token id at listing time.
 * Holdco re-checks the live token id on Sepolia before depositing: a mismatch marks the listing STALE.
 */
import type { MirrorClient } from '@provenue/hedera'

export interface Listing {
  readonly type: 'provenue.market.listing'
  readonly v: 1
  readonly listingId: string
  readonly ensName: string
  /** Hedera contract id of ProvenueEarnout, and its EVM address. */
  readonly escrow: string
  readonly escrowEvm: `0x${string}`
  readonly sellerAccount: string
  readonly askUsd: number
  /** 'HBAR' for a native escrow, else the HTS token id (USDC). Older listings omit it (= USDC). */
  readonly asset?: string
  /** Ask in the escrow's smallest unit (tinybars or token units). */
  readonly askUnits?: string
  readonly registry?: `0x${string}`
  readonly windowSeconds: number
  readonly multipleBps: number
  readonly ensTokenIdAtListing: string
  /** Sepolia custody deal id once the name is in custody. */
  readonly custodyDealId?: string
  readonly postedAt: number
}

export async function readListings(mirror: MirrorClient, topic: string): Promise<(Listing & { hcsSequence: number })[]> {
  const msgs = await mirror.topicMessages(topic)
  const out: (Listing & { hcsSequence: number })[] = []
  for (const m of msgs) {
    try {
      const j = JSON.parse(m.text) as Listing
      if (j.type === 'provenue.market.listing') out.push({ ...j, hcsSequence: m.sequence })
    } catch {}
  }
  return out
}
