import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { count as plural, usdNumber, utcDay } from '@/lib/format'
import { Button } from '@/ui/Button'
import { DAY, type Outcome } from './protocol'
import { useMedia } from './useWide'
import { BELOW, drawLane, drawOverview, type Frame, type Lane } from './strip/draw'
import { ceiling } from './strip/scale'

const MIN_PITCH = 3
/** A finger needs a wider day than a cursor does. The band reaches the periods this pushes off the screen. */
const TOUCH_PITCH = 7
const MAX_PITCH = 26
const REAL = { reach: 8, track: 64 }
const HELD = { reach: 22, track: 116 }
const OVERVIEW = { mouse: 22, touch: 40 }
/** The least room a date on the band needs. */
const BAND_LABEL = 52
const FLAG = 24
/** Browsers refuse a canvas much wider than this. */
const WIDEST = 16_000

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

interface Mark {
  day: number
  month: number
  year: number
}

/** The first day of every month inside the history. */
function monthStarts(start: number, days: number): Mark[] {
  const marks: Mark[] = []
  const first = new Date(start * 1_000)
  const end = start + days * DAY
  for (let month = first.getUTCMonth() + 1, year = first.getUTCFullYear(); ; month++) {
    const at = Date.UTC(year, month, 1) / 1_000
    if (at >= end) break
    const date = new Date(at * 1_000)
    marks.push({ day: (at - start) / DAY, month: date.getUTCMonth(), year: date.getUTCFullYear() })
  }
  return marks
}

/** The months the band has room to name: every one, or each quarter, half year or year. */
function bandMarks(marks: Mark[], days: number, width: number): Mark[] {
  const step = [1, 3, 6, 12].find((months) => ((months * 30.44) / days) * width >= BAND_LABEL) ?? 12
  return marks.filter((mark) => mark.month % step === 0)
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
  cut: 'h-3 w-1.5 bg-[linear-gradient(var(--color-bone)_0_3px,transparent_3px_5px,rgba(232,227,214,0.42)_5px)]',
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

  const touch = useMedia('(pointer: coarse)')
  const pitch = Math.min(MAX_PITCH, Math.max(touch ? TOUCH_PITCH : MIN_PITCH, view / days.count))
  const band = touch ? OVERVIEW.touch : OVERVIEW.mouse
  const width = Math.max(view, Math.ceil(pitch * days.count))
  const overflows = width > view + 1

  const lanes = useMemo(() => {
    let realMost = 0
    let heldMost = 0
    const real = new Float64Array(days.count)
    const refused = new Uint32Array(days.count)
    for (let day = 0; day < days.count; day++) {
      real[day] = days.realLost[day] + days.realAtRisk[day]
      realMost = Math.max(realMost, real[day])
      heldMost = Math.max(heldMost, days.lost[day] + days.atRisk[day])
      refused[day] = days.byLimit[day] + days.byLock[day] + days.byLeverage[day]
    }
    const limit = rules.weeklyLoss
    // only the real lane may be cut: the lane under the limit stays to scale against its line
    const top = ceiling(real, limit)
    const before: Lane = { ...REAL, scale: top.scale, limit, lost: days.realLost, risk: days.realAtRisk, quiet: true, cut: top.over > 0 }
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
    return { before, after, realMost, cut: top.over > 0 ? top : null }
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
    const small = fit(overview.current, view, band)
    if (small) drawOverview(small, view, band, lanes.after, days.count)
  }, [lanes, width, pitch, view, band, days.count, overflows])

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
  const marks = useMemo(() => monthStarts(days.start, days.count), [days.start, days.count])
  const pinnedDate = utcDay(days.start + pinned * DAY)
  const times = Math.round(lanes.realMost / rules.weeklyLoss)
  const { cut } = lanes
  const firstInView = Math.min(days.count - 1, Math.floor(scroll / pitch))
  const lastInView = Math.min(days.count - 1, Math.max(firstInView, Math.ceil((scroll + view) / pitch) - 1))

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pb-5">
        <Key kind="lost">Lost in the window</Key>
        <Key kind="risk">At risk</Key>
        <Key kind="limit">The limit</Key>
        <Key kind="refused">Trades refused</Key>
        <Key kind="locked">Locked</Key>
        {cut && <Key kind="cut">Past the scale</Key>}
      </div>

      {overflows && (
        <div className="mb-5">
          <div className="flex items-baseline justify-between gap-4 pb-1.5">
            <span className="label">Whole history</span>
            <span className="label text-right">
              <span className="hidden sm:inline">In view </span>
              <span className="num normal-case tracking-normal text-bone">
                {utcDay(days.start + firstInView * DAY)} to {utcDay(days.start + lastInView * DAY)}
              </span>
            </span>
          </div>
          <div className="relative cursor-ew-resize touch-none border-b border-line" onPointerDown={steer} onPointerMove={steer} aria-hidden>
            <canvas ref={overview} className="block" />
            <div className="pointer-events-none absolute inset-y-0 border border-bone" style={{ left: (scroll / width) * view, width: (view / width) * view }} />
          </div>
          <div className="relative h-5" aria-hidden>
            {bandMarks(marks, days.count, view).map((mark) => (
              <span key={mark.day} className="label absolute top-0 border-l border-line-2 pl-1.5 pt-1" style={{ left: (mark.day / days.count) * view }}>
                {mark.month === 0 ? mark.year : MONTHS[mark.month]}
              </span>
            ))}
          </div>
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
            <span className="label shrink-0 bg-ground pr-2">What happened</span>
            <span className="label bg-ground pl-2 text-right">
              {cut && (
                <>
                  Cut at <span className="num normal-case tracking-normal text-bone">${plural(cut.scale)}</span>,{' '}
                </>
              )}
              {cut ? 'at' : 'At'} most <span className="num normal-case tracking-normal text-bone">{usdNumber(lanes.realMost)}</span>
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
            {marks.map((mark, i) => (
              <span key={mark.day} className="label absolute top-0 border-l border-line-2 pl-1.5 pt-1.5" style={{ left: edge(mark.day) }}>
                {MONTHS[mark.month]}
                {(mark.month === 0 || i === 0) && ` ${mark.year}`}
              </span>
            ))}
          </div>

          {hovered !== null && hovered !== pinned && <div className="pointer-events-none absolute bottom-6 border-x border-line-2" style={{ top: FLAG, ...column(hovered) }} />}
          <div className="pointer-events-none absolute bottom-6 top-0 border-x border-bone" style={column(pinned)}>
            <span className={`num absolute top-0 whitespace-nowrap bg-ground text-xs leading-none ${flagRight ? 'right-full pr-2' : 'left-full pl-2'}`}>{pinnedDate}</span>
          </div>
        </div>
      </div>
      {touch && (
        <div className="mt-1 flex gap-7">
          <Button look="text" onClick={() => pin(pinned - 1)} disabled={pinned === 0}>
            Day before
          </Button>
          <Button look="text" onClick={() => pin(pinned + 1)} disabled={pinned === days.count - 1}>
            Day after
          </Button>
        </div>
      )}
      <p className="mt-3 max-w-[52rem] text-sm leading-relaxed text-bone-2">
        {plural(days.count)} days, one column each, in UTC. {touch ? 'Tap a day to see it below.' : 'Point at a day or step with the arrow keys. Click to hold it.'}
        {overflows && (touch ? ' Tap or drag the band above to reach any period.' : ' Drag the band above the strip to move along the history.')}
        {cut &&
          ` The upper lane is cut at $${plural(cut.scale)} so that ordinary days can be read. ${plural(cut.over)} ${cut.over === 1 ? 'day goes' : 'days go'} past it and ${cut.over === 1 ? 'is' : 'are'} marked. The largest reached ${usdNumber(lanes.realMost)}, and each day's own figures are in the panel below.`}
      </p>
    </div>
  )
}
