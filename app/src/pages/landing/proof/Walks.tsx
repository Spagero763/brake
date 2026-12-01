import { useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { count, dollars, usdNumber } from '@/lib/format'
import { useWidth } from '@/lib/useWidth'
import { INK, RISK, RISK_WASH, SIGNAL, rgba } from '@/ui/tokens'
import type { Walk } from './walk'
import type { WalkAsk } from './walk.worker'

const LIMIT = 100
const DAYS = 70
/** The chart reaches this many limits high, so what the free history did can be seen leaving it. */
const TOP = 3.8
const DRAW_MS = 2_600
const HOLD_MS = 1_700

function paint(ctx: CanvasRenderingContext2D, width: number, height: number, walk: Walk, shown: number) {
  const days = walk.lost.length
  const pitch = width / days
  const y = (value: number) => height - Math.min(value / (walk.limit * TOP), 1.02) * height
  const line = Math.round(y(walk.limit)) + 0.5
  ctx.clearRect(0, 0, width, height)

  // past the limit, hatched like the far side of the line in the hero
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, width, line)
  ctx.clip()
  ctx.strokeStyle = rgba(INK, 0.09)
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = -height; x < width; x += 9) {
    ctx.moveTo(x, line)
    ctx.lineTo(x + line, 0)
  }
  ctx.stroke()
  ctx.restore()

  const whole = Math.min(days, Math.floor(shown))
  for (let day = 0; day < whole; day++) {
    const x = day * pitch
    const lost = y(walk.lost[day])
    const top = y(walk.lost[day] + walk.atRisk[day])
    ctx.fillStyle = rgba(INK)
    ctx.fillRect(x, lost, pitch - 1, height - lost)
    if (lost - top > 0.5) {
      ctx.fillStyle = rgba(RISK_WASH)
      ctx.fillRect(x, top, pitch - 1, lost - top)
      ctx.fillStyle = rgba(RISK)
      ctx.fillRect(x, top, pitch - 1, 1.5)
    }
  }

  // the same history with nothing refused: where it leaves the limit it is drawn in the signal colour
  for (const over of [false, true]) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, over ? 0 : line, Math.min(width, shown * pitch), over ? line : height - line)
    ctx.clip()
    ctx.strokeStyle = over ? rgba(SIGNAL) : rgba(INK, 0.45)
    ctx.lineWidth = over ? 2 : 1.25
    ctx.beginPath()
    for (let day = 0; day < days; day++) {
      const level = y(walk.free[day])
      if (day === 0) ctx.moveTo(0, level)
      else ctx.lineTo(day * pitch, level)
      ctx.lineTo((day + 1) * pitch, level)
    }
    ctx.stroke()
    ctx.restore()
  }

  ctx.fillStyle = rgba(SIGNAL)
  ctx.fillRect(0, line - 1.5, width, 3)
  if (shown < days) {
    ctx.fillStyle = rgba(INK)
    ctx.fillRect(Math.min(width - 1, shown * pitch), 0, 1, height)
  }
}

function Figure({ label, value, tone = '' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <dt className="label">{label}</dt>
      <dd className={`num text-[1.125rem] leading-none ${tone}`}>{value}</dd>
    </div>
  )
}

/**
 * Random histories run through the replay engine in the reader's browser,
 * one after another. The bars are the books under the limit. The thin line
 * is the same history with nothing refused.
 */
export function Walks() {
  const [frame, width] = useWidth<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const seen = useInView(frame, { amount: 0.3 })
  // the engine is only loaded once the reader is about to reach the chart
  const near = useInView(frame, { once: true, margin: '200px' })
  const still = useReducedMotion()
  const [walk, setWalk] = useState<Walk | null>(null)
  const [tally, setTally] = useState({ walks: 0, days: 0, above: 0 })
  const worker = useRef<Worker | null>(null)
  const height = width < 520 ? 230 : 340

  useEffect(() => {
    if (!near) return
    const made = new Worker(new URL('./walk.worker.ts', import.meta.url), { type: 'module' })
    made.onmessage = (message: MessageEvent<Walk>) => {
      const next = message.data
      setWalk(next)
      setTally((was) => ({ walks: was.walks + 1, days: was.days + next.lost.length, above: was.above + next.above }))
    }
    worker.current = made
    made.postMessage({ number: 1, limit: LIMIT, days: DAYS } satisfies WalkAsk)
    return () => made.terminate()
  }, [near])

  useEffect(() => {
    const node = canvas.current
    const ctx = node?.getContext('2d')
    if (!node || !ctx || !walk || width === 0) return
    const ratio = window.devicePixelRatio || 1
    node.width = Math.round(width * ratio)
    node.height = Math.round(height * ratio)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    const days = walk.lost.length
    if (still || !seen) return paint(ctx, width, height, walk, days)

    const began = performance.now()
    let asked = false
    let frameId = requestAnimationFrame(function tick(time) {
      const elapsed = time - began
      paint(ctx, width, height, walk, Math.min(days, (elapsed / DRAW_MS) * days))
      if (elapsed > DRAW_MS + HOLD_MS && !asked) {
        asked = true
        worker.current?.postMessage({ number: walk.number + 1, limit: LIMIT, days: DAYS } satisfies WalkAsk)
      }
      if (!asked) frameId = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frameId)
  }, [walk, width, height, seen, still])

  const another = () => walk && worker.current?.postMessage({ number: walk.number + 1, limit: LIMIT, days: DAYS } satisfies WalkAsk)

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pb-3">
        <dl className="flex flex-wrap gap-x-[clamp(1.25rem,3vw,2.75rem)] gap-y-3">
          <Figure label="Walk" value={walk ? count(walk.number) : '0'} />
          <Figure label="Trades asked" value={walk ? count(walk.trades) : '0'} />
          <Figure label="Refused" value={walk ? count(walk.refused) : '0'} tone="text-signal-ink" />
          <Figure label="Highest the books stood" value={walk ? usdNumber(walk.peak) : '$0.00'} />
          <Figure label="Days above the limit" value={walk ? count(walk.above) : '0'} />
        </dl>
        {still && (
          <button type="button" onClick={another} className="h-9 rounded-[2px] border border-ink px-4 text-[0.9375rem] font-medium hover:bg-ink hover:text-plate">
            Another walk
          </button>
        )}
      </div>
      <div ref={frame} className="relative border-b border-l border-ink/50 bg-well" style={{ height }}>
        <canvas
          ref={canvas}
          className="block size-full"
          role="img"
          aria-label={
            walk
              ? `Walk ${walk.number}: ${walk.trades} trades asked, ${walk.refused} refused. Under a limit of ${dollars(LIMIT)} the books stood at ${usdNumber(walk.peak)} at most and were above the limit on ${walk.above} days.`
              : 'A random walk through the replay engine'
          }
        />
        <span className="num absolute left-2 bg-well px-1 text-[0.75rem] leading-tight text-signal-ink" style={{ bottom: `calc(${100 / TOP}% + 0.375rem)` }}>
          limit {dollars(LIMIT)}
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2 pt-3 text-[0.8125rem] text-ink-2">
        <span className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
          <span className="flex items-center gap-2">
            <span className="size-2.5 bg-ink" aria-hidden />
            lost in the last seven days
          </span>
          <span className="flex items-center gap-2">
            <span className="size-2.5 border-t-2 border-risk bg-risk-wash" aria-hidden />
            at risk
          </span>
          <span className="flex items-center gap-2">
            <span className="h-0.5 w-4 bg-signal" aria-hidden />
            the same walk with nothing refused
          </span>
        </span>
        <span className="num text-ink-3">
          {count(tally.walks)} walks, {count(tally.days)} days here so far, {count(tally.above)} above the limit
        </span>
      </div>
    </div>
  )
}
