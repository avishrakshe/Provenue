'use client'
import Lenis from 'lenis'
import { useEffect } from 'react'

/** Inertial scrolling across the site (skipped for people who ask for reduced motion). */
export default function SmoothScroll() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const lenis = new Lenis({ autoRaf: true, lerp: 0.09, anchors: { offset: -40 } })
    return () => lenis.destroy()
  }, [])
  return null
}
