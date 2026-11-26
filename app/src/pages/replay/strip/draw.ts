import { BONE, RISK, SIGNAL, rgba } from '@/ui/tokens'

type Ctx = CanvasRenderingContext2D

export interface Frame {
  /** Width of the whole strip. */
  width: number
  /** Width of one day. */
  pitch: number
  count: number
}

export interface Lane {
  /** Room above the track, where refused trades are marked on the limit line. */
  reach: number
  track: number
  /** Dollars at the top of the track. */
  scale: number
  limit: number
  lost: Float64Array
  risk: Float64Array
  /** The real history is drawn quieter than the replay. */
  quiet: boolean
  /** The scale ends below the largest days. Each day past it is marked above the track. */
  cut?: boolean
  /** Refused trades per day. */
  refused?: Uint32Array
  /** Spans of lock, in days from the start of the strip. */
  locks?: [number, number][]
}

/** Room under the track for the lock band. */
export const BELOW = 12

const HATCH = 6
const CUT_MARK = 3
const CUT_GAP = 2

/**
 * One lane of the history in the gauge's terms, a column to a day: lost is
 * solid from the floor, at risk is hatched on top of it, the limit is the
 * signal line. The hatching is fixed to the lane, not to the columns.
 */
export function drawLane(ctx: Ctx, frame: Frame, lane: Lane) {
  const { width, pitch, count } = frame
  const { reach, track, scale, lost, risk, quiet } = lane
  const floor = reach + track
  const gap = pitch >= 6 ? 1 : 0
  const edge = (day: number) => Math.round(day * pitch)
  const y = (value: number) => floor - Math.min(1, value / scale) * track
  const span = (day: number) => Math.max(1, edge(day + 1) - edge(day) - gap)

  ctx.clearRect(0, 0, width, floor + BELOW)

  ctx.fillStyle = rgba(BONE, quiet ? 0.42 : 1)
  for (let day = 0; day < count; day++) {
    if (lost[day] <= 0) continue
    const top = Math.min(y(lost[day]), floor - 1)
    ctx.fillRect(edge(day), top, span(day), floor - top)
  }

  ctx.save()
  ctx.beginPath()
  let hatched = false
  for (let day = 0; day < count; day++) {
    if (risk[day] <= 0) continue
    const top = y(lost[day] + risk[day])
    const bottom = y(lost[day])
    if (bottom - top < 0.5) continue
    ctx.rect(edge(day), top, span(day), bottom - top)
    hatched = true
  }
  if (hatched) {
    ctx.clip()
    ctx.strokeStyle = rgba(RISK, quiet ? 0.6 : 1)
    ctx.lineWidth = 1.25
    ctx.beginPath()
    for (let x = -track; x < width; x += HATCH) {
      ctx.moveTo(x, floor)
      ctx.lineTo(x + track, reach)
    }
    ctx.stroke()
  }
  ctx.restore()

  // each day's at risk is closed off along its top, as the gauge outlines its own
  ctx.fillStyle = rgba(RISK, quiet ? 0.6 : 1)
  for (let day = 0; day < count; day++) {
    if (risk[day] <= 0) continue
    ctx.fillRect(edge(day), Math.min(y(lost[day] + risk[day]), floor - 1), span(day), 1)
  }

  if (lane.cut) {
    // a piece of the column set above a gap: it goes on, and by more than is drawn
    ctx.fillStyle = rgba(BONE)
    for (let day = 0; day < count; day++) {
      if (lost[day] + risk[day] > scale) ctx.fillRect(edge(day), reach - CUT_GAP - CUT_MARK, span(day), CUT_MARK)
    }
  }

  ctx.fillStyle = rgba(BONE, 0.3)
  ctx.fillRect(0, floor, width, 1)

  const line = Math.round(y(lane.limit))
  ctx.fillStyle = rgba(SIGNAL)
  if (quiet) ctx.fillRect(0, Math.min(line, floor - 1), width, 1)
  else ctx.fillRect(0, line - 1, width, 2)

  if (lane.refused) {
    let most = 1
    for (let day = 0; day < count; day++) most = Math.max(most, lane.refused[day])
    for (let day = 0; day < count; day++) {
      const refused = lane.refused[day]
      if (refused === 0) continue
      // the taller the mark, the more were refused that day
      const height = 3 + Math.round((reach - 6) * Math.sqrt(refused / most))
      ctx.fillRect(edge(day), line - 2 - height, span(day), height)
    }
  }

  if (lane.locks) {
    for (const [from, to] of lane.locks) {
      const x = from * pitch
      ctx.fillRect(x, floor + 5, Math.max(1, Math.min(to * pitch, width) - x), 4)
    }
  }
}

/** The whole history squeezed into the width of the page, to steer the strip by. */
export function drawOverview(ctx: Ctx, width: number, height: number, lane: Pick<Lane, 'scale' | 'lost' | 'risk' | 'refused'>, count: number) {
  ctx.clearRect(0, 0, width, height)
  const used = new Float64Array(width)
  const refused = new Uint8Array(width)
  for (let day = 0; day < count; day++) {
    const x = Math.min(width - 1, Math.floor((day / count) * width))
    used[x] = Math.max(used[x], lane.lost[day] + lane.risk[day])
    if (lane.refused && lane.refused[day] > 0) refused[x] = 1
  }
  const track = height - 5
  for (let x = 0; x < width; x++) {
    if (used[x] > 0) {
      ctx.fillStyle = rgba(BONE, 0.42)
      const tall = Math.max(1, Math.min(1, used[x] / lane.scale) * track)
      ctx.fillRect(x, height - tall, 1, tall)
    }
    if (refused[x]) {
      ctx.fillStyle = rgba(SIGNAL)
      ctx.fillRect(x, 0, 1, 3)
    }
  }
}
