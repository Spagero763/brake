import { useAnimate, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { dollars, usdNumber } from '@/lib/format'
import { BRAKE } from '@/lib/motion'
import { reason } from '@/lib/reasons'
import { useWidth } from '@/lib/useWidth'
import { EDGE } from '@/ui/gauge/draw'
import { REACH, trackHeight, useGaugeCanvas } from '@/ui/gauge/useGaugeCanvas'
import { Refusal } from '@/ui/Refusal'
import { Readout } from './parts'

const SCALE = 1_000
const STEP = 10
const LOST = 120
const RISK = 180
const ASK = 150
const USED = LOST + RISK
const LEAST = USED + 20
const FIRST = 700
const MARKS = [0, 250, 500, 750, 1_000]
const OVER = reason('OverLimit')

const KEYS: Record<string, (value: number) => number> = {
  ArrowLeft: (v) => v - STEP,
  ArrowDown: (v) => v - STEP,
  ArrowRight: (v) => v + STEP,
  ArrowUp: (v) => v + STEP,
  PageDown: (v) => v - 100,
  PageUp: (v) => v + 100,
  Home: () => LEAST,
  End: () => SCALE,
}

const settle = (value: number) => Math.max(LEAST, Math.min(SCALE, Math.round(value / STEP) * STEP))

/** Where the line is taken while nobody has touched it: in over the trade, then back out. */
const TOUR = [
  { after: 900, to: 380, over: 1_100 },
  { after: 2_600, to: 640, over: 900 },
]

/**
 * The limit line is the control. A trade waits against the money already
 * counted; pull the line in over it and the line throws it out.
 */
export function LimitDemo() {
  const [frame, width] = useWidth<HTMLDivElement>()
  const [scope, animate] = useAnimate<HTMLDivElement>()
  const seen = useInView(scope, { once: true, amount: 0.6 })
  const still = useReducedMotion()
  const [limit, setLimit] = useState(FIRST)
  const [knock, setKnock] = useState(0)
  const touched = useRef(false)
  const held = useRef(FIRST)

  const span = Math.max(0, width - EDGE)
  const at = (value: number) => (value / SCALE) * span
  const fits = limit >= USED + ASK
  const room = Math.max(0, limit - USED)
  const canvas = useGaugeCanvas({ limit, lost: LOST, risk: RISK, ghost: 0, queued: null, refused: false, floor: SCALE, knock }, 'full', 9)

  const move = (next: number) => {
    if (held.current >= USED + ASK && next < USED + ASK) setKnock((count) => count + 1)
    held.current = next
    setLimit(next)
  }

  useEffect(() => {
    if (!seen || still) return
    let frameId = 0
    const timers = TOUR.map(({ after, to, over }) =>
      setTimeout(() => {
        const from = held.current
        const began = performance.now()
        frameId = requestAnimationFrame(function glide(time) {
          if (touched.current) return
          const t = Math.min(1, (time - began) / over)
          move(settle(from + (to - from) * (t * t * (3 - 2 * t))))
          if (t < 1) frameId = requestAnimationFrame(glide)
        })
      }, after),
    )
    return () => {
      timers.forEach(clearTimeout)
      cancelAnimationFrame(frameId)
    }
  }, [seen, still])

  useEffect(() => {
    if (span === 0 || !seen) return
    const block = at(ASK)
    const quick = still ? { duration: 0 } : null
    if (fits) {
      void animate('[data-out]', { opacity: 0 }, { duration: 0 })
      const from = knock === 0 ? -block - 24 : at(limit) + 16
      void animate('[data-fit]', { x: [from, at(USED), at(USED)], scaleX: [1, 0.96, 1], opacity: 1 }, quick ?? { duration: 0.55, times: [0, 0.55, 1], ease: [BRAKE, 'easeOut'] })
    } else {
      void animate('[data-fit]', { opacity: 0 }, { duration: 0 })
      const from = at(USED) - at(limit)
      void animate(
        '[data-out]',
        { x: [from, from - 10, 4, 16], y: [0, 0, -34, 0], rotate: [0, 0, 9, 0], opacity: 1 },
        quick ?? { duration: 0.6, times: [0, 0.2, 0.6, 1], ease: 'easeOut' },
      )
    }
    // the block answers to the verdict changing, not to every pixel the line moves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fits, seen, span])

  const pick = (event: PointerEvent<HTMLDivElement>) => {
    if (event.type === 'pointermove' && event.buttons === 0) return
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture(event.pointerId)
    touched.current = true
    const box = event.currentTarget.getBoundingClientRect()
    move(settle(((event.clientX - box.left) / (box.width - EDGE)) * SCALE))
  }
  const step = (event: KeyboardEvent) => {
    const next = KEYS[event.key]
    if (!next) return
    event.preventDefault()
    touched.current = true
    move(settle(next(limit)))
  }

  const track = { top: REACH.full, height: trackHeight('full', width) }
  return (
    <div ref={scope}>
      <dl className="flex flex-wrap gap-x-8 gap-y-4">
        <Readout kind="lost" label="Lost" value={usdNumber(LOST)} />
        <Readout kind="risk" label="At risk" value={usdNumber(RISK)} />
        <Readout kind="room" label="Room" value={usdNumber(room)} />
        <Readout kind="ask" label="A trade asks" value={usdNumber(ASK)} />
        <Readout kind="limit" label="Limit, 7 days" value={usdNumber(limit)} />
      </dl>

      <div
        ref={frame}
        role="slider"
        tabIndex={0}
        aria-label="Weekly limit"
        aria-valuemin={LEAST}
        aria-valuemax={SCALE}
        aria-valuenow={limit}
        aria-valuetext={`${usdNumber(limit)} in any seven days. The trade ${fits ? 'fits' : 'is refused'}.`}
        className="relative mt-5 cursor-ew-resize touch-pan-y select-none pt-9"
        onPointerDown={pick}
        onPointerMove={pick}
        onKeyDown={step}
      >
        <div className="absolute inset-x-0 top-0 h-4" aria-hidden>
          {MARKS.map((mark) => (
            <span
              key={mark}
              className={`num absolute top-0 text-[0.6875rem] text-ink-3 ${mark === 0 ? '' : mark === SCALE ? '-translate-x-full' : '-translate-x-1/2'}`}
              style={{ left: at(mark) }}
            >
              {dollars(mark)}
            </span>
          ))}
        </div>
        <div className="relative">
          <canvas ref={canvas} className="block w-full" />
          <div className="pointer-events-none absolute left-0" style={{ ...track, width: span }} aria-hidden>
            <div className="hatch-out absolute inset-y-0 right-0 border-y border-r border-rule" style={{ left: at(limit) }} />
            <div data-fit className="hatch-risk absolute left-0 top-0 h-full origin-right bg-plate opacity-0 outline-dashed outline-[1.5px] -outline-offset-1 outline-risk" style={{ width: at(ASK) }} />
            <div className="absolute inset-y-0" style={{ left: at(limit) }}>
              <div data-out className="hatch-refused absolute left-0 top-0 h-full bg-signal-wash opacity-0 outline outline-2 -outline-offset-1 outline-signal" style={{ width: at(ASK) }} />
              <span className="absolute -top-[1.5rem] left-[-10px] grid h-[16px] w-[22px] place-items-center rounded-[2px] bg-signal">
                <span className="h-[8px] w-[6px] border-x border-ground" />
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-3 min-h-[6.5rem] sm:min-h-[5.25rem]">
        {fits ? (
          <p className="max-w-[34rem] leading-snug">
            The trade fits. It would leave <span className="num text-[0.9375rem]">{usdNumber(room - ASK)}</span> of room. Drag the red line in to tighten the limit.
          </p>
        ) : (
          <Refusal verdict="Refused" by="Brake" name={OVER.name} code={OVER.code} message={OVER.message}>
            <span className="num text-[0.8125rem]">
              {usdNumber(ASK)} asked, {usdNumber(room)} of room
            </span>
          </Refusal>
        )}
      </div>
    </div>
  )
}
