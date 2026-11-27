import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { usdNumber } from '@/lib/format'
import { BRAKE } from '@/lib/motion'
import { plain } from '@/lib/reasons'
import { EDGE, draw, type Layout } from './gauge/draw'
import { GaugeMotion, type Reading } from './gauge/motion'
import { Roll } from './Roll'

export interface GaugeRefusal {
  name: string
  code: number
  message: string
  /** The figures behind the refusal. */
  detail?: string
  /** "Refused" unless it is only foreseen. */
  verdict?: string
}

export interface GaugeProps {
  limit: number
  lost: number
  risk: number
  /** What a trade being considered would add to the money at risk. */
  ghost?: number
  /** A looser limit waiting out its delay. The track grows to show where it will be. */
  queued?: number | null
  refusal?: GaugeRefusal | null
  /** Holds the track to a fixed value so the limit line can be seen to move along it. */
  scale?: number
  size?: 'hero' | 'full' | 'mini'
  legend?: boolean
  /** Sits under the track at its start, opposite the refusal. */
  note?: ReactNode
  /** Keeps room under the track for a refusal to arrive into. Off where none can. */
  reserve?: boolean
}

const TRACK = {
  hero: (width: number) => Math.max(48, Math.min(112, width * 0.075)),
  full: (width: number) => Math.max(40, Math.min(64, width * 0.05)),
  mini: () => 30,
}

const REACH = { hero: 14, full: 12, mini: 10 }

/** Room kept under the track so a refusal arriving does not move the page. */
const BELOW = { hero: 'min-h-[11rem] sm:min-h-[7rem]', full: 'min-h-[8.5rem] sm:min-h-[7rem]', mini: '' }

const STEPS = 2

function useGaugeCanvas(reading: Reading, size: keyof typeof TRACK) {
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

  const { limit, lost, risk, ghost, queued, refused, floor } = reading
  useEffect(() => {
    const next = { limit, lost, risk, ghost, queued, refused, floor }
    if (!engine.current) {
      engine.current = new GaugeMotion(next)
      paint()
    } else {
      engine.current.set(next, Boolean(still))
      if (still) paint()
      else run()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limit, lost, risk, ghost, queued, refused, floor, still])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  return canvas
}

const SWATCH = {
  lost: 'bg-bone',
  risk: 'hatch-risk outline outline-1 -outline-offset-1 outline-risk',
  room: 'outline outline-1 -outline-offset-1 outline-line-2',
  limit: '!w-0.5 bg-signal',
}

function Key({ kind, label, value }: { kind: keyof typeof SWATCH; label: string; value: number }) {
  return (
    <div className={`flex min-w-[5.75rem] flex-col gap-1.5 sm:min-w-[7rem] ${kind === 'limit' ? 'text-signal' : ''}`}>
      <dt className={`label flex items-center gap-2 ${kind === 'limit' ? '!text-signal' : ''}`}>
        <span className={`size-2.5 ${SWATCH[kind]}`} aria-hidden />
        {label}
      </dt>
      <dd className="num text-[clamp(1rem,1.5vw,1.375rem)] leading-none">
        <Roll value={usdNumber(value)} />
      </dd>
    </div>
  )
}

/**
 * The limit as one long track. Lost is solid, at risk is hatched, room is
 * empty. A trade being considered shows as a ghost; one that would cross the
 * limit is caught at the line, and the line says why.
 */
export function Gauge({ limit, lost, risk, ghost = 0, queued = null, refusal = null, scale = 0, size = 'full', legend = true, note, reserve = true }: GaugeProps) {
  const canvas = useGaugeCanvas({ limit, lost, risk, ghost, queued, refused: refusal !== null, floor: scale }, size)
  const room = Math.max(0, limit - lost - risk)
  const waiting = queued !== null && queued > limit
  // the refusal hangs from the limit line wherever the line stands; left of the middle it hangs on the line's far side
  const stands = limit / Math.max(limit, queued ?? 0, scale, 1e-9)
  const inward = stands < 0.6
  const hang: CSSProperties = inward
    ? { marginLeft: `calc((100% - ${EDGE}px) * ${stands} - 1px)`, transformOrigin: 'left center' }
    : { marginRight: `calc((100% - ${EDGE}px) * ${1 - stands} + ${EDGE - 1}px)`, transformOrigin: 'right center' }
  const summary = `Lost ${usdNumber(lost)}, at risk ${usdNumber(risk)}, room ${usdNumber(room)} of a limit of ${usdNumber(limit)} in seven days.`

  return (
    <div role="img" aria-label={refusal ? `${summary} Refused: ${refusal.message}.` : summary}>
      {legend && (
        <div className="flex items-end justify-between gap-6 pb-3" style={{ paddingRight: EDGE - 2 }}>
          <dl className="flex flex-wrap gap-x-[clamp(1.25rem,4vw,3.5rem)] gap-y-3">
            <Key kind="lost" label="Lost" value={lost} />
            <Key kind="risk" label="At risk" value={risk} />
            <Key kind="room" label="Room" value={room} />
            {waiting && <Key kind="limit" label="Limit" value={limit} />}
          </dl>
          {/* the corner names whatever stands at the end of the track */}
          <div className={`flex flex-col items-end gap-1.5 ${waiting ? 'text-bone-2' : 'text-signal'}`}>
            <span className={`label whitespace-nowrap ${waiting ? '' : '!text-signal'}`}>{waiting ? 'Queued limit' : 'Limit, 7 days'}</span>
            <span className="num text-[clamp(1rem,1.5vw,1.375rem)] leading-none">
              <Roll value={usdNumber(waiting ? queued : limit)} />
            </span>
          </div>
        </div>
      )}
      <canvas ref={canvas} className="block w-full" />
      <div className={`flex flex-col gap-x-8 gap-y-3 ${inward ? '' : 'sm:flex-row sm:items-start sm:justify-between'} ${reserve ? BELOW[size] : ''}`}>
        <div className={`order-2 min-w-0 pt-2 empty:hidden ${inward ? '' : 'sm:order-1'}`}>{note}</div>
        <AnimatePresence>
          {refusal && (
            <motion.div
              key={refusal.name}
              className={`order-1 max-w-[24rem] shrink-0 border-signal pt-1 ${inward ? 'border-l-2 pl-3' : 'ml-auto border-r-2 pr-3 text-right sm:order-2'}`}
              style={hang}
              initial={{ opacity: 0, x: -18 }}
              animate={{ opacity: [0, 1, 1], x: [-18, 0, 0], scaleX: [1, 0.975, 1] }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={{ duration: 0.44, times: [0, 0.5, 1], ease: [BRAKE, 'easeOut'], delay: 0.1 }}
            >
              <p className="label !text-signal">
                {refusal.verdict ?? 'Refused'}: {plain(refusal.name) ?? refusal.name}
              </p>
              <p className="mt-1.5 text-balance text-[0.9375rem] leading-snug text-bone first-letter:uppercase">{refusal.message}.</p>
              {refusal.detail && <p className="num mt-1.5 text-xs text-bone-2">{refusal.detail}</p>}
              <p className="num mt-1.5 text-[0.6875rem] text-bone-3">
                Brake / {refusal.name} {refusal.code}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}
