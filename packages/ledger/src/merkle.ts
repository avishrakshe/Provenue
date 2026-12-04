/**
 * RFC 6962 / RFC 9162 Merkle tree over canonical ledger entries (browser-safe).
 *
 *   MTH({})        = undefined (a batch is never empty)
 *   MTH({d0})      = SHA-256(0x00 || d0)
 *   MTH(D[n])      = SHA-256(0x01 || MTH(D[0:k]) || MTH(D[k:n]))   k = largest power of 2 < n
 *
 * Ordered (not sorted) pairs: an inclusion proof is checked against the leaf index and tree size.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { canonical } from './canonical'

const te = new TextEncoder()

export const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
export function unhex(h: string): Uint8Array {
  const s = h.startsWith('0x') ? h.slice(2) : h
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('bad hex')
  return Uint8Array.from({ length: s.length / 2 }, (_, i) => Number.parseInt(s.slice(i * 2, i * 2 + 2), 16))
}

function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

export function leafHash(entry: unknown): Uint8Array {
  return sha256(cat(Uint8Array.of(0), te.encode(canonical(entry))))
}
const nodeHash = (l: Uint8Array, r: Uint8Array) => sha256(cat(Uint8Array.of(1), l, r))

function split(n: number): number {
  let k = 1
  while (k * 2 < n) k *= 2
  return k
}

function mth(leaves: readonly Uint8Array[]): Uint8Array {
  if (leaves.length === 1) return leaves[0]!
  const k = split(leaves.length)
  return nodeHash(mth(leaves.slice(0, k)), mth(leaves.slice(k)))
}

export function merkleRoot(entries: readonly unknown[]): string {
  if (entries.length === 0) throw new Error('empty batch')
  return hex(mth(entries.map(leafHash)))
}

/** RFC 9162 §2.1.3.1 inclusion proof (audit path), leaf-to-root order. */
export function inclusionProof(entries: readonly unknown[], index: number): string[] {
  if (index < 0 || index >= entries.length) throw new RangeError('index out of range')
  const leaves = entries.map(leafHash)
  const path = (m: number, d: readonly Uint8Array[]): Uint8Array[] => {
    if (d.length === 1) return []
    const k = split(d.length)
    return m < k ? [...path(m, d.slice(0, k)), mth(d.slice(k))] : [...path(m - k, d.slice(k)), mth(d.slice(0, k))]
  }
  return path(index, leaves).map(hex)
}

/** RFC 9162 §2.1.3.2 verification. */
export function verifyInclusion(entry: unknown, index: number, size: number, proof: readonly string[], root: string): boolean {
  if (index >= size) return false
  let fn = index
  let sn = size - 1
  let r = leafHash(entry)
  for (const p of proof) {
    const pb = unhex(p)
    if (sn === 0) return false
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(pb, r)
      if (fn % 2 === 0) {
        while (fn % 2 === 0 && fn !== 0) {
          fn >>= 1
          sn >>= 1
        }
      }
    } else {
      r = nodeHash(r, pb)
    }
    fn >>= 1
    sn >>= 1
  }
  return sn === 0 && hex(r) === root.toLowerCase().replace(/^0x/, '')
}

export function sha256Hex(text: string): string {
  return hex(sha256(te.encode(text)))
}
