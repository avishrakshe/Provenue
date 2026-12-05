import { describe, expect, it } from 'vitest'
import { auditSubject, type PostedListing } from '../src/market'

const listing = (o: Partial<PostedListing>): PostedListing => ({
  type: 'provenue.market.listing',
  v: 1,
  listingId: 'L1',
  ensName: 'weather.provenue.eth',
  escrow: '0.0.9000',
  escrowEvm: '0x0000000000000000000000000000000000002328',
  sellerAccount: '0.0.5000',
  askUsd: 20,
  windowSeconds: 3600,
  multipleBps: 120000,
  ensTokenIdAtListing: '1',
  postedAt: 0,
  hcsSequence: 1,
  postedBy: '0.0.5000',
  ...o,
})

describe('auditSubject', () => {
  it('audits the revenue account when that account signed the listing post', () => {
    expect(auditSubject(listing({ revenueAccount: '0.0.5000' }))).toEqual({ account: '0.0.5000' })
  })
  it('falls back to the seller account for older listings without revenueAccount', () => {
    expect(auditSubject(listing({}))).toEqual({ account: '0.0.5000' })
  })
  it('refuses a borrowed track record: someone else posted a listing claiming 0.0.7777', () => {
    expect(auditSubject(listing({ revenueAccount: '0.0.7777', postedBy: '0.0.6666' }))).toEqual({ name: 'weather.provenue.eth' })
  })
})
