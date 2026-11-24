import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { count as plural, usdNumber, utcDay } from '@/lib/format'
import { DAY, type Outcome } from './protocol'
import { useMedia } from './useWide'
import { BELOW, drawLane, drawOverview, type Frame, type Lane } from './strip/draw'

const MIN_PITCH = 3
const MAX_PITCH = 26
const REAL = { reach: 6, track: 64 }
const HELD = { reach: 22, track: 116 }
const OVERVIEW = 22
const FLAG = 24
/** Browsers refuse a canvas much wider than this. */
const WIDEST = 16_000

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function monthMarks(start: number, days: number): { day: number; label: string }[] {
  const marks: { day: number; label: string }[] = []
  const first = new Date(start * 1_000)
  const end = start + days * DAY
  for (let month = first.getUTCMonth() + 1, year = first.getUTCFullYear(); ; month++) {
    const at = Date.UTC(year, month, 1) / 1_000
    if (at >= end) break
    const date = new Date(at * 1_000)
    const name = MONTHS[date.getUTCMonth()]
    marks.push({ day: (at - start) / DAY, label: date.getUTCMonth() === 0 || marks.length === 0 ? `${name} ${date.getUTCFullYear()}` : name })
  }
  return marks
}

function fit(canvas: HTMLCanvasElement | null, width: number, height: number): CanvasRenderingContext2D | null {
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx || width === 0) return null
  const ratio = Math.min(window.devicePixelRatio || 1, WIDEST / width)
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  return ctx
}

const SWATCH = {
  lost: 'size-2.5 bg-bone',
  risk: 'size-2.5 hatch-risk outline outline-1 -outline-offset-1 outline-risk',
  refused: 'h-2.5 w-1 bg-signal',
  locked: 'h-1 w-4 bg-signal',
  limit: 'h-0.5 w-4 bg-signal',
}

function Key({ kind, children }: { kind: keyof typeof SWATCH; children: string }) {
  return (
    <span className="label flex items-center gap-2 whitespace-nowrap">
      <span className={SWATCH[kind]} aria-hidden />
      {children}
    </span>
  )
}

interface StripProps {
  outcome: Outcome
  /** The day the panel below is held on. */
  pinned: number
  hovered: number | null
  onPin(day: number): void
  onHover(day: number | null): void
}

/**
 * The history, a column to a day, in two lanes on one time axis: what the
 * real account carried, and what it would have carried under the limit.
 */
export function Strip({ outcome, pinned, hovered, onPin, onHover }: StripProps) {
  const { days, rules, locks } = outcome
  const scroller = useRef<HTMLDivElement>(null)
  const real = useRef<HTMLCanvasElement>(null)
  const held = useRef<HTMLCanvasElement>(null)
  const overview = useRef<HTMLCanvasElement>(null)
  const [view, setView] = useState(0)
  const [scroll, setScroll] = useState(0)

  const pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, view / days.count))
  const width = Math.max(view, Math.ceil(pitch * days.count))
  const overflows = width > view + 1

  const lanes = useMemo(() => {
    let realMost = 0
    let heldMost = 0
    const refused = new Uint32Array(days.count)
    for (let day = 0; day < days.count; day++) {
      realMost = Math.max(realMost, days.realLost[day] + days.realAtRisk[day])
      heldMost = Math.max(heldMost, days.lost[day] + days.atRisk[day])
      refused[day] = days.byLimit[day] + days.byLock[day] + days.byLeverage[day]
    }
    const limit = rules.weeklyLoss
    const before: Lane = { ...REAL, scale: Math.max(limit, realMost), limit, lost: days.realLost, risk: days.realAtRisk, quiet: true }
    const after: Lane = {
      ...HELD,
      scale: Math.max(limit, heldMost),
      limit,
      lost: days.lost,
      risk: days.atRisk,
      quiet: false,
      refused,
      locks: locks.map(([from, to]) => [(from - days.start) / DAY, (to - days.start) / DAY]),
    }
    return { before, after, realMost }
  }, [days, rules.weeklyLoss, locks])

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    const observer = new ResizeObserver(() => setView(node.clientWidth))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const frame: Frame = { width, pitch, count: days.count }
    const before = fit(real.current, width, REAL.reach + REAL.track + 1)
    if (before) drawLane(before, frame, lanes.before)
    const after = fit(held.current, width, HELD.reach + HELD.track + BELOW)
    if (after) drawLane(after, frame, lanes.after)
    const small = fit(overview.current, view, OVERVIEW)
    if (small) drawOverview(small, view, OVERVIEW, lanes.after, days.count)
  }, [lanes, width, pitch, view, days.count, overflows])

  // a new history opens with its pinned day in the middle of the view
  const settled = view > 0
  useLayoutEffect(() => {
    const node = scroller.current
    if (node && settled) node.scrollLeft = (pinned + 0.5) * pitch - node.clientWidth / 2
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome.wallet, settled])

  const dayAt = (clientX: number) => {
    const node = scroller.current!
    const x = clientX - node.getBoundingClientRect().left + node.scrollLeft
    return Math.max(0, Math.min(days.count - 1, Math.floor(x / pitch)))
  }

  const pin = (day: number) => {
    const next = Math.max(0, Math.min(days.count - 1, day))
    onPin(next)
    const node = scroller.current
    if (!node) return
    const x = next * pitch
    if (x < node.scrollLeft + 24) node.scrollLeft = x - 24
    else if (x + pitch > node.scrollLeft + node.clientWidth - 24) node.scrollLeft = x + pitch + 24 - node.clientWidth
  }

  const onKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -30, PageDown: 30, Home: -days.count, End: days.count }[event.key]
    if (step === undefined) return
    event.preventDefault()
    pin(pinned + step)
  }

  const steer = (event: PointerEvent<HTMLDivElement>) => {
    if (event.type === 'pointermove' && event.buttons === 0) return
    const node = scroller.current
    if (!node) return
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture(event.pointerId)
    const share = (event.clientX - event.currentTarget.getBoundingClientRect().left) / view
    node.scrollLeft = share * width - view / 2
  }

  const edge = (day: number) => Math.round(day * pitch)
  const column = (day: number) => ({ left: edge(day) - 1, width: Math.max(1, edge(day + 1) - edge(day) - (pitch >= 6 ? 1 : 0)) + 2 })
  const flagRight = edge(pinned) > width - 150
  const marks = useMemo(() => monthMarks(days.start, days.count), [days.start, days.count])
  const pinnedDate = utcDay(days.start + pinned * DAY)
  const times = Math.round(lanes.realMost / rules.weeklyLoss)
  const touch = useMedia('(pointer: coarse)')

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pb-5">
        <Key kind="lost">Lost in the window</Key>
        <Key kind="risk">At risk</Key>
        <Key kind="limit">The limit</Key>
        <Key kind="refused">Trades refused</Key>
        <Key kind="locked">Locked</Key>
      </div>

      {overflows && (
        <div className="relative mb-4 cursor-ew-resize touch-none border-b border-line" onPointerDown={steer} onPointerMove={steer} aria-hidden>
          <canvas ref={overview} className="block" />
          <div className="pointer-events-none absolute inset-y-0 border border-bone" style={{ left: (scroll / width) * view, width: (view / width) * view }} />
        </div>
      )}

      <div
        ref={scroller}
        className="strip-scroll overflow-x-auto overflow-y-hidden"
        tabIndex={0}
        role="slider"
        aria-label="Day of the history"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={days.count - 1}
        aria-valuenow={pinned}
        aria-valuetext={pinnedDate}
        onKeyDown={onKey}
        onScroll={(event) => setScroll(event.currentTarget.scrollLeft)}
      >
        <div
          className="relative cursor-crosshair"
          style={{ width }}
          onPointerMove={(event) => event.pointerType === 'mouse' && onHover(dayAt(event.clientX))}
          onPointerLeave={() => onHover(null)}
          onClick={(event) => pin(dayAt(event.clientX))}
        >
          <div style={{ height: FLAG }} />
          <div className="sticky left-0 z-10 flex items-baseline justify-between gap-4 pb-1.5" style={{ width: view }}>
            <span className="label bg-ground pr-2">What happened</span>
            <span className="label bg-ground pl-2 text-right">
              At most <span className="num normal-case tracking-normal text-bone">{usdNumber(lanes.realMost)}</span>
              {times >= 2 && <span className="hidden sm:inline">, {plural(times)} times the limit</span>}
            </span>
          </div>
          <canvas ref={real} className="block" />
          <div className="sticky left-0 z-10 flex items-baseline justify-between gap-4 pb-1 pt-5" style={{ width: view }}>
            <span className="label bg-ground pr-2">Under the limit</span>
            <span className="label bg-ground pl-2 text-right !text-signal">
              Limit, 7 days <span className="num normal-case tracking-normal">{usdNumber(rules.weeklyLoss)}</span>
            </span>
          </div>
          <canvas ref={held} className="block" />
          <div className="relative h-6">
            {marks.map((mark) => (
              <span key={mark.day} className="label absolute top-0 border-l border-line-2 pl-1.5 pt-1.5" style={{ left: edge(mark.day) }}>
                {mark.label}
              </span>
            ))}
          </div>

          {hovered !== null && hovered !== pinned && <div className="pointer-events-none absolute bottom-6 border-x border-line-2" style={{ top: FLAG, ...column(hovered) }} />}
          <div className="pointer-events-none absolute bottom-6 top-0 border-x border-bone" style={column(pinned)}>
            <span className={`num absolute top-0 whitespace-nowrap bg-ground text-xs leading-none ${flagRight ? 'right-full pr-2' : 'left-full pl-2'}`}>{pinnedDate}</span>
          </div>
        </div>
      </div>
      <p className="mt-3 text-sm text-bone-2">
        {plural(days.count)} days, one column each, in UTC. {touch ? 'Tap a day to see it below.' : 'Point at a day or step with the arrow keys. Click to hold it.'}
        {overflows ? ' Drag the band above the strip to move along the history.' : ''}
      </p>
    </div>
  )
}
