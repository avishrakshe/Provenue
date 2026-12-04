/**
 * ERC-7930 Interoperable Addresses, version 1:
 *
 *   Version(2, 0x0001) | ChainType(2) | ChainRefLen(1) | ChainRef | AddrLen(1) | Address
 *
 * ChainType 0x0000 = eip155 (CASA). Chain references for eip155 are minimal big-endian integers.
 * Hedera is addressed as eip155:295 (mainnet) / eip155:296 (testnet); HTS tokens by their long-zero
 * EVM address. A Chain Identifier (AddrLen 0) denotes the chain's native asset (ENSIP-31).
 */

export const CHAIN_TYPE_EIP155 = 0x0000

export interface InteropAddress {
  readonly chainType: number
  /** For eip155: the chain id. null when the address carries no chain reference. */
  readonly chainId: bigint | null
  /** Raw address bytes as lowercase 0x-hex; null for a Chain Identifier (native asset). */
  readonly address: `0x${string}` | null
}

const toHex = (b: Uint8Array) => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}` as `0x${string}`

function fromHex(h: string): Uint8Array {
  const s = h.startsWith('0x') ? h.slice(2) : h
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('ERC-7930: bad hex')
  return Uint8Array.from({ length: s.length / 2 }, (_, i) => Number.parseInt(s.slice(i * 2, i * 2 + 2), 16))
}

function minimalBigEndian(n: bigint): Uint8Array {
  if (n < 0n) throw new Error('ERC-7930: negative chain id')
  if (n === 0n) return Uint8Array.of(0)
  const out: number[] = []
  let v = n
  while (v > 0n) {
    out.unshift(Number(v & 0xffn))
    v >>= 8n
  }
  return Uint8Array.from(out)
}

export function encodeInterop(a: InteropAddress): `0x${string}` {
  const ref = a.chainId === null ? new Uint8Array() : minimalBigEndian(a.chainId)
  const addr = a.address === null ? new Uint8Array() : fromHex(a.address)
  if (ref.length === 0 && addr.length === 0) throw new Error('ERC-7930: needs a chain reference or an address')
  if (ref.length > 255 || addr.length > 255) throw new Error('ERC-7930: field too long')
  const out = new Uint8Array(2 + 2 + 1 + ref.length + 1 + addr.length)
  out.set([0x00, 0x01, (a.chainType >> 8) & 0xff, a.chainType & 0xff, ref.length], 0)
  out.set(ref, 5)
  out[5 + ref.length] = addr.length
  out.set(addr, 6 + ref.length)
  return toHex(out)
}

/** Decodes one entry starting at `offset`; returns it and the offset just past it. */
export function decodeInteropAt(bytes: Uint8Array, offset = 0): { value: InteropAddress; next: number } {
  const need = (n: number) => {
    if (offset + n > bytes.length) throw new Error('ERC-7930: truncated')
  }
  need(5)
  if (bytes[offset] !== 0x00 || bytes[offset + 1] !== 0x01) throw new Error('ERC-7930: unsupported version')
  const chainType = (bytes[offset + 2]! << 8) | bytes[offset + 3]!
  const refLen = bytes[offset + 4]!
  need(5 + refLen + 1)
  const ref = bytes.slice(offset + 5, offset + 5 + refLen)
  const addrLen = bytes[offset + 5 + refLen]!
  if (refLen === 0 && addrLen === 0) throw new Error('ERC-7930: empty address')
  need(6 + refLen + addrLen)
  const addr = bytes.slice(offset + 6 + refLen, offset + 6 + refLen + addrLen)
  let chainId: bigint | null = null
  if (refLen > 0) chainId = ref.reduce((acc, b) => (acc << 8n) | BigInt(b), 0n)
  return {
    value: { chainType, chainId, address: addrLen === 0 ? null : toHex(addr) },
    next: offset + 6 + refLen + addrLen,
  }
}

export function decodeInterop(hex: string): InteropAddress {
  const bytes = fromHex(hex)
  const { value, next } = decodeInteropAt(bytes)
  if (next !== bytes.length) throw new Error('ERC-7930: trailing bytes')
  return value
}

/** ENSIP-31 `payment-preference`: concatenated entries; any malformed entry voids the whole record. */
export function encodePaymentPreference(entries: readonly InteropAddress[]): `0x${string}` {
  return `0x${entries.map((e) => encodeInterop(e).slice(2)).join('')}` as `0x${string}`
}

export function decodePaymentPreference(hex: string): InteropAddress[] | null {
  try {
    const bytes = fromHex(hex)
    const out: InteropAddress[] = []
    let o = 0
    while (o < bytes.length) {
      const { value, next } = decodeInteropAt(bytes, o)
      out.push(value)
      o = next
    }
    return out
  } catch {
    return null
  }
}

/** Hedera `0.0.N` -> long-zero EVM address (20 bytes, shard/realm 0). */
export function hederaLongZero(id: string): `0x${string}` {
  const m = /^0\.0\.(\d+)$/.exec(id)
  if (!m) throw new Error(`not a 0.0.x id: ${id}`)
  return `0x${BigInt(m[1]!).toString(16).padStart(40, '0')}` as `0x${string}`
}

export function longZeroToHedera(addr: string): string | null {
  const s = addr.toLowerCase().replace(/^0x/, '')
  if (s.length !== 40 || !/^0{24}/.test(s)) return null
  return `0.0.${BigInt(`0x${s}`)}`
}

export const HEDERA_CHAIN_ID = { 'hedera:mainnet': 295n, 'hedera:testnet': 296n } as const
