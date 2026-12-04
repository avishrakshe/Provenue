/** JSON round-trip for snapshots and results: bigints are written as `"123n"`-free decimal strings tagged by key. */
const BIG_KEYS = new Set([
  'amount',
  'usdMicrosPerUnitNum',
  'usdMicrosPerUnitDen',
  'totalUsdMicros',
  'totalRevenueUsdMicros',
  'verifiedExternalRevenueUsdMicros',
])

export function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
}

export function fromJson<T>(text: string): T {
  return JSON.parse(text, (k, v) => (BIG_KEYS.has(k) && typeof v === 'string' ? BigInt(v) : v)) as T
}
