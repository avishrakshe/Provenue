/**
 * The illustrative "provenance graph" behind the home page: one business, the customers that pay it,
 * and where each customer's money came from. Deterministic (seeded) so every visit draws the same figure.
 *
 *   real payer  : funded from its own independent root (an exchange, a salary, another business)
 *   flagged     : funded, one way or another, by the seller's own wallet (the loop the Auditor looks for)
 */
import * as THREE from 'three'

export const SEG = 28 // segments per curve

export type Kind = 'real' | 'self' | 'fresh' | 'roundtrip'
export interface Payer {
  pos: THREE.Vector3
  kind: Kind
  /** payer -> business, SEG+1 samples */
  pay: THREE.Vector3[]
  /** payer -> funding root, SEG+1 samples (grows outward from the payer during the audit) */
  fund: THREE.Vector3[]
  root: THREE.Vector3
}

export const BUSINESS = new THREE.Vector3(0, 0, 0)
export const SELLER = new THREE.Vector3(-0.6, -2.5, -1.4)
export const HOLDCO = new THREE.Vector3(3.3, -1.5, 1.4)
export const VAULT = new THREE.Vector3(6.4, 0.9, -0.6)

function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function bezier(a: THREE.Vector3, c: THREE.Vector3, b: THREE.Vector3, n = SEG): THREE.Vector3[] {
  const out: THREE.Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    out.push(new THREE.Vector3(u * u * a.x + 2 * u * t * c.x + t * t * b.x, u * u * a.y + 2 * u * t * c.y + t * t * b.y, u * u * a.z + 2 * u * t * c.z + t * t * b.z))
  }
  return out
}

export function buildGraph(n = 66): Payer[] {
  const r = rng(20261205)
  const out: Payer[] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    // fibonacci sphere, flattened and pushed back a little so the figure reads as a fan
    const y = 1 - (i / (n - 1)) * 2
    const rad = Math.sqrt(1 - y * y)
    const th = golden * i
    const dir = new THREE.Vector3(Math.cos(th) * rad, y * 0.62, Math.sin(th) * rad * 0.8).normalize()
    const dist = 3.1 + r() * 1.1
    const pos = dir.clone().multiplyScalar(dist)
    const roll = r()
    const kind: Kind = roll < 0.66 ? 'real' : roll < 0.8 ? 'self' : roll < 0.91 ? 'fresh' : 'roundtrip'

    const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize()
    const payCtrl = pos.clone().multiplyScalar(0.5).add(side.clone().multiplyScalar((r() - 0.5) * 1.8)).add(new THREE.Vector3(0, (r() - 0.5) * 0.8, 0))
    const pay = bezier(pos, payCtrl, BUSINESS)

    let root: THREE.Vector3
    let fundCtrl: THREE.Vector3
    if (kind === 'real') {
      root = dir.clone().multiplyScalar(dist + 2.4 + r() * 1.4).add(new THREE.Vector3((r() - 0.5) * 0.9, (r() - 0.5) * 0.9, (r() - 0.5) * 0.9))
      fundCtrl = pos.clone().lerp(root, 0.5).add(side.clone().multiplyScalar((r() - 0.5) * 0.9))
    } else {
      // every flagged payer's money traces back to one place: the seller
      root = SELLER.clone()
      fundCtrl = pos.clone().lerp(SELLER, 0.5).add(new THREE.Vector3(0, -1.2 - r() * 0.8, 0)).add(side.clone().multiplyScalar((r() - 0.5) * 1.2))
    }
    const fund = bezier(pos, fundCtrl, root)
    out.push({ pos, kind, pay, fund, root })
  }
  return out
}
