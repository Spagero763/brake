import { useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { draw, type Layout } from './draw'
import { GaugeMotion, type Reading } from './motion'

export type GaugeSize = 'hero' | 'full' | 'mini'

const TRACK: Record<GaugeSize, (width: number) => number> = {
  hero: (width: number) => Math.max(52, Math.min(92, width * 0.09)),
  full: (width: number) => Math.max(40, Math.min(64, width * 0.05)),
  mini: () => 30,
}

export const REACH: Record<GaugeSize, number> = { hero: 14, full: 12, mini: 10 }

/** Height of the track for a canvas of this width. */
export const trackHeight = (size: GaugeSize, width: number): number => TRACK[size](width)

const STEPS = 2

/** Draws the gauge on a canvas and moves it to each new reading. Give the canvas the ref it returns. */
export function useGaugeCanvas(reading: Reading, size: GaugeSize, tempo = 1) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const engine = useRef<GaugeMotion | null>(null)
  const layout = useRef<Layout>({ width: 0, top: REACH[size], track: TRACK[size](0), reach: REACH[size] })
  const frame = useRef(0)
  const still = useReducedMotion()

  const paint = () => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx || !engine.current || layout.current.width === 0) return
    const ratio = window.devicePixelRatio || 1
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    draw(ctx, layout.current, engine.current.frame())
  }

  const run = () => {
    cancelAnimationFrame(frame.current)
    let last = performance.now()
    const tick = (time: number) => {
      const dt = Math.min(0.032, (time - last) / 1_000) / STEPS
      last = time
      let active = false
      for (let i = 0; i < STEPS; i++) active = engine.current!.step(dt) || active
      paint()
      if (active) frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
  }

  useLayoutEffect(() => {
    const node = canvas.current
    if (!node) return
    const fit = () => {
      const width = node.clientWidth
      const track = TRACK[size](width)
      const reach = REACH[size]
      const height = track + reach * 2
      const ratio = window.devicePixelRatio || 1
      layout.current = { width, top: reach, track, reach }
      node.style.height = `${height}px`
      node.width = Math.round(width * ratio)
      node.height = Math.round(height * ratio)
      paint()
    }
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size])

  const { limit, lost, risk, ghost, queued, refused, floor, locked, knock } = reading
  useEffect(() => {
    const next = { limit, lost, risk, ghost, queued, refused, floor, locked, knock }
    if (!engine.current) {
      engine.current = new GaugeMotion(next, tempo)
      paint()
    } else {
      engine.current.set(next, Boolean(still))
      if (still) paint()
      else run()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limit, lost, risk, ghost, queued, refused, floor, locked, knock, still])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  return canvas
}
