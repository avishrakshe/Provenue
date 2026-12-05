'use client'
/**
 * The home page's single 3D figure, driven by scroll. `p` runs 0..6 across the seven chapters of the
 * story; every element below is a pure function of the (damped) progress, so scrolling back plays it
 * in reverse. Drawn as fine ink lines on paper: an engraving, not a render.
 */
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { type RefObject, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { BUSINESS, bezier, buildGraph, HOLDCO, SEG, SELLER, VAULT } from './graph'

export const CHAPTERS = 7

const PAPER = new THREE.Color('#ebe6da')
const FAINT = new THREE.Color('#8d8576')
const INK = new THREE.Color('#1b1915')
const REAL = new THREE.Color('#1d6a47')
const FLAG = new THREE.Color('#cc3d18')
const COBALT = new THREE.Color('#2a45c2')
const REAL_FUND = REAL.clone().lerp(PAPER, 0.35)

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const ramp = (p: number, a: number, b: number) => {
  const t = clamp01((p - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** camera [position, target] held through each chapter, eased across the boundary */
const KEYS: [THREE.Vector3, THREE.Vector3][] = (
  [
    [[0.6, 0.9, 10.8], [0, 0, 0]],
    [[3.4, 1.4, 7.0], [0, 0.1, 0]],
    [[-1.2, 5.4, 14.2], [0, -0.6, 0]],
    [[6.6, 1.0, 10.4], [1.6, -0.9, 0.4]],
    [[-3.4, 1.7, 7.8], [0, 0, 0]],
    [[2.2, 2.6, 9.2], [0.6, -0.8, 0]],
    [[5.2, 2.0, 11.6], [5.0, 0.5, 0]],
  ] as const
).map(([a, b]) => [new THREE.Vector3(...a), new THREE.Vector3(...b)])

export interface SceneProps {
  track: RefObject<HTMLElement | null>
  pointer: RefObject<{ x: number; y: number }>
  onChapter: (n: number) => void
  /** DOM labels (rendered by the page, outside the canvas); the scene places and fades them each frame */
  labels: RefObject<Record<string, HTMLDivElement | null>>
  reduced: boolean
}

/** where each label hangs in the figure (world space, before the figure's slow sway) */
const ANCHORS: Record<string, THREE.Vector3> = {
  seller: SELLER.clone().add(new THREE.Vector3(0.35, -0.3, 0)),
  roots: new THREE.Vector3(-6.2, 4.4, -3),
  holdco: HOLDCO.clone().add(new THREE.Vector3(0.42, 0.3, 0)),
  tape: new THREE.Vector3(-1.4, -3.6, 1.1),
  custody: new THREE.Vector3(-1.1, 1.25, 0.85),
  window: new THREE.Vector3(1.05, -1.25, 0),
  price: new THREE.Vector3(-2.3, -1.2, -0.6),
  refund: new THREE.Vector3(2.3, 0.2, 1.2),
  vault: VAULT.clone().add(new THREE.Vector3(0.8, -0.7, 0)),
}
const NAME_OFFSET = new THREE.Vector3(0.7, 0.62, 0)

export default function Scene(props: SceneProps) {
  return (
    <Canvas
      dpr={[1, 1.75]}
      camera={{ fov: 34, near: 0.1, far: 120, position: [0.6, 0.9, 10.8] }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      style={{ pointerEvents: 'none' }}
    >
      <Figure {...props} />
    </Canvas>
  )
}

function Figure({ track, pointer, onChapter, labels, reduced }: SceneProps) {
  const graph = useMemo(() => buildGraph(), [])
  const N = graph.length
  const { camera, size } = useThree()

  // shift the projection so the figure sits right of the text column on wide screens
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera
    if (size.width > 900) cam.setViewOffset(size.width, size.height, -size.width * 0.17, 0, size.width, size.height)
    // narrow screens: the text sits in the bottom half, so lift the figure into the top half
    else cam.setViewOffset(size.width, size.height, 0, size.height * 0.2, size.width, size.height)
    cam.updateProjectionMatrix()
  }, [camera, size])

  // ---- geometry -------------------------------------------------------------------------------
  const pay = useMemo(() => {
    const pos = new Float32Array(N * SEG * 6)
    graph.forEach((g, i) => {
      for (let k = 0; k < SEG; k++) {
        const o = (i * SEG + k) * 6
        g.pay[k]!.toArray(pos, o)
        g.pay[k + 1]!.toArray(pos, o + 3)
      }
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(N * SEG * 6), 3))
    return geo
  }, [graph, N])

  // funding lines, ordered segment-major so every curve grows outward from its payer at once
  const fund = useMemo(() => {
    const pos = new Float32Array(N * SEG * 6)
    const col = new Float32Array(N * SEG * 6)
    graph.forEach((g, i) => {
      const c = g.kind === 'real' ? REAL_FUND : FLAG
      for (let k = 0; k < SEG; k++) {
        const o = (k * N + i) * 6
        g.fund[k]!.toArray(pos, o)
        g.fund[k + 1]!.toArray(pos, o + 3)
        c.toArray(col, o)
        c.toArray(col, o + 3)
      }
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    geo.setDrawRange(0, 0)
    return geo
  }, [graph, N])

  const nodes = useMemo(() => {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(graph.flatMap((g) => g.pos.toArray())), 3))
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(N * 3), 3))
    return geo
  }, [graph, N])

  const roots = useMemo(() => {
    const real = graph.filter((g) => g.kind === 'real')
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(real.flatMap((g) => g.root.toArray())), 3))
    return geo
  }, [graph])

  // money in flight: particles riding the payment curves into the business
  const P = 460
  const parts = useMemo(() => {
    const r = mulberry(7)
    const curve = new Uint16Array(P)
    const phase = new Float32Array(P)
    const speed = new Float32Array(P)
    for (let j = 0; j < P; j++) {
      curve[j] = Math.floor(r() * N)
      phase[j] = r()
      speed[j] = 0.11 + r() * 0.09
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P * 3), 3))
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(P * 3), 3))
    return { geo, curve, phase, speed }
  }, [N])

  // settlement: price to the seller, refund to the buyer
  const out = useMemo(() => {
    const toSeller = bezier(BUSINESS, new THREE.Vector3(-1.9, -0.6, -0.4), SELLER, 40)
    const toBuyer = bezier(BUSINESS, new THREE.Vector3(2.2, 0.6, 1.2), HOLDCO, 40)
    const Q = 70
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Q * 3), 3))
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(Q * 3), 3))
    const lineGeo = (pts: THREE.Vector3[]) => new THREE.BufferGeometry().setFromPoints(pts)
    return { toSeller, toBuyer, Q, geo, sellerLine: lineGeo(toSeller), buyerLine: lineGeo(toBuyer) }
  }, [])

  const ring = useMemo(() => {
    const pts: THREE.Vector3[] = []
    for (let i = 0; i <= 160; i++) {
      const a = (i / 160) * Math.PI * 2 + Math.PI / 2
      pts.push(new THREE.Vector3(Math.cos(a) * 1.32, Math.sin(a) * 1.32, 0))
    }
    return new THREE.BufferGeometry().setFromPoints(pts)
  }, [])

  const handPath = useMemo(() => bezier(BUSINESS, new THREE.Vector3(3.2, 3.4, -0.4), VAULT, 60), [])
  // plain THREE.Line objects (the JSX <line> tag collides with SVG's)
  const lines = useMemo(() => {
    const mk = (geo: THREE.BufferGeometry, color: THREE.Color) => new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0 }))
    return {
      holdcoLink: mk(new THREE.BufferGeometry().setFromPoints(bezier(HOLDCO, new THREE.Vector3(1.8, -0.2, 1.1), BUSINESS, 30)), COBALT),
      ring: mk(ring, INK),
      toSeller: mk(out.sellerLine, REAL),
      toBuyer: mk(out.buyerLine, COBALT),
    }
  }, [ring, out])
  useEffect(() => {
    mats.current.holdcoLink = lines.holdcoLink.material
    mats.current.ring = lines.ring.material
    mats.current.toSeller = lines.toSeller.material
    mats.current.toBuyer = lines.toBuyer.material
  }, [lines])
  const tape = useMemo(() => Array.from({ length: 9 }, (_, i) => new THREE.Vector3(-1.2 + i * 0.62, -3.15, 1.1)), [])
  const box = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(1.7, 1.7, 1.7)), [])
  const square = useMemo(() => new THREE.EdgesGeometry(new THREE.PlaneGeometry(0.42, 0.42)), [])

  // ---- refs -------------------------------------------------------------------------------------
  const fig = useRef<THREE.Group>(null)
  const cube = useRef<THREE.LineSegments>(null)
  const token = useRef<THREE.Group>(null)
  const holdco = useRef<THREE.Group>(null)
  const vault = useRef<THREE.Group>(null)
  const seller = useRef<THREE.Group>(null)
  const tapeRefs = useRef<(THREE.LineSegments | null)[]>([])
  const mats = useRef<Record<string, THREE.Material>>({})
  const s = useRef({ p: 0, chapter: -1, lastColor: -1, look: new THREE.Vector3() })

  const tmp = new THREE.Vector3()
  const col = new THREE.Color()

  const sample = (pts: THREE.Vector3[], t: number, outV: THREE.Vector3) => {
    const f = clamp01(t) * (pts.length - 1)
    const i = Math.min(pts.length - 2, Math.floor(f))
    return outV.copy(pts[i]!).lerp(pts[i + 1]!, f - i)
  }
  const kindColor = (kind: string, recolor: number, settle: number, base: THREE.Color, target: THREE.Color) => {
    target.copy(base).lerp(kind === 'real' ? REAL : FLAG, recolor)
    if (kind !== 'real') target.lerp(PAPER, settle * 0.85)
    return target
  }
  const setOpacity = (key: string, v: number) => {
    const m = mats.current[key] as (THREE.Material & { opacity: number }) | undefined
    if (m) {
      m.opacity = v
      m.visible = v > 0.002
    }
  }
  // project a world anchor (inside the swaying figure) onto the canvas and park the label there
  const proj = new THREE.Vector3()
  const setLabel = (key: string, v: number, anchor = ANCHORS[key]) => {
    const el = labels.current?.[key]
    if (!el || !anchor) return
    if (v < 0.01) {
      el.style.opacity = '0'
      return
    }
    proj.copy(anchor)
    fig.current?.localToWorld(proj)
    proj.project(camera)
    const off = proj.z > 1 || Math.abs(proj.x) > 1.2 || Math.abs(proj.y) > 1.2
    const x = ((proj.x + 1) / 2) * size.width
    // keep clear of the chapter rail on the right (wide screens) and the screen edge (narrow)
    const edge = size.width > 900 ? size.width - 420 : size.width - 150
    const fade = Math.min(1, Math.max(0, (edge + 60 - x) / 60))
    el.style.opacity = off ? '0' : (v * fade).toFixed(3)
    el.style.transform = `translate3d(${x}px, ${((1 - proj.y) / 2) * size.height}px, 0)`
  }
  const mat = (key: string) => (m: THREE.Material | null) => {
    if (m) mats.current[key] = m
  }

  useFrame((state, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05)
    const st = s.current

    // scroll -> progress
    const el = track.current
    if (el) {
      const r = el.getBoundingClientRect()
      const sec = r.height / CHAPTERS
      const target = Math.min(CHAPTERS - 1, Math.max(0, (-r.top + window.innerHeight * 0.2) / sec))
      st.p = reduced ? target : THREE.MathUtils.damp(st.p, target, 5, dt)
      const ch = Math.min(CHAPTERS - 1, Math.floor(target + 0.25))
      if (ch !== st.chapter) {
        st.chapter = ch
        onChapter(ch)
      }
    }
    const p = st.p

    // camera: hold each chapter's framing, ease across boundaries, plus a little parallax
    const k = Math.min(CHAPTERS - 1, Math.floor(p))
    const f = ramp(p - k, 0.45, 1)
    const a = KEYS[k]!
    const b = KEYS[Math.min(CHAPTERS - 1, k + 1)]!
    const px = reduced ? 0 : (pointer.current?.x ?? 0)
    const py = reduced ? 0 : (pointer.current?.y ?? 0)
    tmp.copy(a[0]).lerp(b[0], f)
    tmp.x += px * 0.45
    tmp.y += -py * 0.3
    camera.position.lerp(tmp, reduced ? 1 : 1 - Math.exp(-6 * dt))
    st.look.lerp(tmp.copy(a[1]).lerp(b[1], f), reduced ? 1 : 1 - Math.exp(-6 * dt))
    camera.lookAt(st.look)

    if (fig.current && !reduced) fig.current.rotation.y = Math.sin(state.clock.elapsedTime * 0.07) * 0.12

    // story beats
    const audit = ramp(p, 1.7, 2.55)
    const recolor = ramp(p, 2.1, 2.75)
    const decide = ramp(p, 2.7, 3.35)
    const custody = ramp(p, 3.65, 4.15)
    const windowT = ramp(p, 4.05, 4.9)
    const settle = ramp(p, 4.75, 5.35)
    const hand = ramp(p, 5.7, 6.0)
    const vaultIn = ramp(p, 5.35, 5.8)

    // payment lines + payer nodes: recolor during the audit, flagged ones fade once they don't count
    const key = Math.round(recolor * 200) * 1000 + Math.round(settle * 200)
    if (key !== st.lastColor) {
      st.lastColor = key
      const pc = pay.getAttribute('color') as THREE.BufferAttribute
      const nc = nodes.getAttribute('color') as THREE.BufferAttribute
      graph.forEach((g, i) => {
        kindColor(g.kind, recolor, settle, FAINT, col)
        for (let j = 0; j < SEG * 2; j++) pc.setXYZ(i * SEG * 2 + j, col.r, col.g, col.b)
        kindColor(g.kind, recolor, settle, INK, col)
        nc.setXYZ(i, col.r, col.g, col.b)
      })
      pc.needsUpdate = true
      nc.needsUpdate = true
    }
    fund.setDrawRange(0, Math.floor(audit * SEG) * N * 2)
    setOpacity('fund', 1 - settle * 0.55)
    setOpacity('roots', ramp(p, 2.3, 2.6))

    // money in flight
    const pp = parts.geo.getAttribute('position') as THREE.BufferAttribute
    const pcol = parts.geo.getAttribute('color') as THREE.BufferAttribute
    const flow = reduced ? 0 : dt * (1 - hand * 0.7)
    for (let j = 0; j < P; j++) {
      parts.phase[j] = (parts.phase[j]! + flow * parts.speed[j]!) % 1
      const g = graph[parts.curve[j]!]!
      sample(g.pay, parts.phase[j]!, tmp)
      pp.setXYZ(j, tmp.x, tmp.y, tmp.z)
      kindColor(g.kind, recolor, settle, INK, col)
      pcol.setXYZ(j, col.r, col.g, col.b)
    }
    pp.needsUpdate = true
    pcol.needsUpdate = true

    // settlement outflows
    const op = out.geo.getAttribute('position') as THREE.BufferAttribute
    const oc = out.geo.getAttribute('color') as THREE.BufferAttribute
    const half = out.Q / 2
    for (let j = 0; j < out.Q; j++) {
      const toSeller = j < half
      const t = ((j % half) / half + state.clock.elapsedTime * (reduced ? 0 : 0.16)) % 1
      sample(toSeller ? out.toSeller : out.toBuyer, t, tmp)
      op.setXYZ(j, tmp.x, tmp.y, tmp.z)
      col.copy(PAPER).lerp(toSeller ? REAL : COBALT, settle * (1 - hand * 0.6))
      oc.setXYZ(j, col.r, col.g, col.b)
    }
    op.needsUpdate = true
    oc.needsUpdate = true
    setOpacity('toSeller', settle * (1 - hand * 0.6) * 0.6)
    setOpacity('toBuyer', settle * (1 - hand * 0.6) * 0.6)

    // custody frame closes in around the business; the window ring fills
    if (cube.current) cube.current.scale.setScalar(1 + (1 - custody) * 2.6)
    setOpacity('cube', custody * (1 - hand * 0.75))
    ring.setDrawRange(0, Math.floor(windowT * 161))
    setOpacity('ring', custody * (1 - hand))

    // holdco + its decision log
    if (holdco.current) holdco.current.scale.setScalar(0.001 + decide)
    if (holdco.current && !reduced) holdco.current.rotation.y += dt * 0.4
    setOpacity('holdcoLink', decide * (1 - settle * 0.5))
    tapeRefs.current.forEach((t, i) => {
      if (t) t.visible = decide > (i + 1) / 10
    })

    // the seller's wallet surfaces with the audit
    if (seller.current) seller.current.scale.setScalar(0.001 + recolor)

    // the name itself: a cobalt ring around the business that, at the end, changes hands
    if (token.current) {
      sample(handPath, hand, token.current.position)
      if (!reduced) token.current.rotation.z += dt * 0.25
    }
    if (vault.current) {
      vault.current.scale.setScalar(0.001 + vaultIn)
      if (!reduced) vault.current.rotation.y += dt * 0.3
    }

    if (token.current) setLabel('name', 1 - hand * 0.4, tmp.copy(token.current.position).add(NAME_OFFSET))
    setLabel('seller', recolor)
    setLabel('holdco', decide)
    setLabel('tape', decide)
    setLabel('custody', custody * (1 - hand))
    setLabel('window', windowT * (1 - settle))
    setLabel('price', settle * (1 - hand))
    setLabel('refund', settle * (1 - hand))
    setLabel('vault', vaultIn)
    setLabel('roots', ramp(p, 2.3, 2.6) * (1 - ramp(p, 2.9, 3.2)))
  })

  return (
    <group ref={fig}>
      <lineSegments geometry={pay}>
        <lineBasicMaterial vertexColors transparent opacity={0.55} />
      </lineSegments>
      <lineSegments geometry={fund}>
        <lineBasicMaterial ref={mat('fund')} vertexColors transparent opacity={1} />
      </lineSegments>
      <points geometry={nodes}>
        <pointsMaterial vertexColors size={0.11} sizeAttenuation />
      </points>
      <points geometry={roots}>
        <pointsMaterial ref={mat('roots')} color={REAL} size={0.13} sizeAttenuation transparent opacity={0} />
      </points>
      <points geometry={parts.geo}>
        <pointsMaterial vertexColors size={0.06} sizeAttenuation />
      </points>

      {/* the business */}
      <mesh position={BUSINESS}>
        <icosahedronGeometry args={[0.36, 1]} />
        <meshBasicMaterial color={INK} wireframe />
      </mesh>
      <mesh position={BUSINESS}>
        <sphereGeometry args={[0.12, 16, 16]} />
        <meshBasicMaterial color={INK} />
      </mesh>

      {/* its ENS name */}
      <group ref={token}>
        <mesh rotation={[1.15, 0.2, 0]}>
          <torusGeometry args={[0.62, 0.012, 8, 96]} />
          <meshBasicMaterial color={COBALT} />
        </mesh>
      </group>

      {/* the seller's own wallet, where flagged money comes from */}
      <group ref={seller} position={SELLER}>
        <mesh>
          <octahedronGeometry args={[0.26, 0]} />
          <meshBasicMaterial color={FLAG} wireframe />
        </mesh>
      </group>

      {/* holdco and its log */}
      <group ref={holdco} position={HOLDCO}>
        <mesh>
          <octahedronGeometry args={[0.34, 0]} />
          <meshBasicMaterial color={COBALT} wireframe />
        </mesh>
      </group>
      <primitive object={lines.holdcoLink} />
      {tape.map((v, i) => (
        <lineSegments key={i} ref={(r) => void (tapeRefs.current[i] = r)} geometry={square} position={v} visible={false}>
          <lineBasicMaterial color={i === tape.length - 1 ? COBALT : INK} />
        </lineSegments>
      ))}

      {/* custody + earn-out window */}
      <lineSegments ref={cube} geometry={box}>
        <lineBasicMaterial ref={mat('cube')} color={COBALT} transparent opacity={0} />
      </lineSegments>
      <primitive object={lines.ring} />

      {/* settlement */}
      <points geometry={out.geo}>
        <pointsMaterial vertexColors size={0.08} sizeAttenuation />
      </points>
      <primitive object={lines.toSeller} />
      <primitive object={lines.toBuyer} />

      {/* the buyer's vault */}
      <group ref={vault} position={VAULT}>
        <mesh>
          <dodecahedronGeometry args={[0.7, 0]} />
          <meshBasicMaterial color={INK} wireframe />
        </mesh>
      </group>
    </group>
  )
}
function mulberry(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
