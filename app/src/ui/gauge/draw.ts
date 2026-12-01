import { INK, RISK, RISK_WASH, SIGNAL, WAIT, WELL, mix, rgba } from '../tokens'
import type { Frame } from './motion'

export interface Layout {
  width: number
  /** Top of the track and its height. The limit line runs past both. */
  top: number
  track: number
  reach: number
}

/** Room right of the track for the limit line to thicken and be knocked into. */
export const EDGE = 10

const PITCH = 7
const BAR_PITCH = 12
const TIGHTEST = 3.4
const MINOR = 20
const MAJOR = 4

type Ctx = CanvasRenderingContext2D

function strokes(ctx: Ctx, xs: number[], top: number, height: number) {
  ctx.beginPath()
  for (const x of xs) {
    ctx.moveTo(x, top + height)
    ctx.lineTo(x + height, top)
  }
  ctx.stroke()
}

function clipped(ctx: Ctx, x0: number, x1: number, top: number, height: number, paint: () => void) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(x0, top, x1 - x0, height)
  ctx.clip()
  paint()
  ctx.restore()
}

/** Hatching fixed to the track, so a growing segment uncovers it instead of dragging it along. */
function evenHatch(x0: number, x1: number, height: number): number[] {
  const xs: number[] = []
  for (let x = Math.floor((x0 - height) / PITCH) * PITCH; x < x1; x += PITCH) xs.push(x)
  return xs
}

/** Wide stripes hung from the limit line, so the bars stand still while the room under them changes. */
function barHatch(x0: number, x1: number, height: number): number[] {
  const xs: number[] = []
  for (let x = x1 + height; x > x0; x -= BAR_PITCH) xs.push(x - height)
  return xs
}

/**
 * The strokes a ghost of `asked` pixels would have, fitted into the space it
 * was given. The harder it is squeezed, the more they crowd toward the line.
 */
function pressedHatch(x0: number, x1: number, height: number, asked: number, squeeze: number): number[] {
  const from = x0 - height
  // however much is asked, the strokes stay apart enough to be read as strokes
  const count = Math.max(2, Math.min(Math.round((asked + height) / PITCH), Math.floor((x1 - from) / TIGHTEST)))
  // part of the spacing stays even, so they crowd toward the line without merging
  const crowd = Math.min(0.6, 0.55 * squeeze)
  const xs: number[] = []
  for (let i = 0; i <= count; i++) {
    const t = i / count
    xs.push(from + (x1 - from) * ((1 - crowd) * t + crowd * (1 - (1 - t) ** 3)))
  }
  return xs
}

function scaleMarks(ctx: Ctx, limit: number, bottom: number) {
  ctx.strokeStyle = rgba(INK, 0.45)
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let i = 0; i <= MINOR; i++) {
    const x = Math.round((limit * i) / MINOR) + 0.5
    ctx.moveTo(x, bottom + 3)
    ctx.lineTo(x, bottom + (i % (MINOR / MAJOR) === 0 ? 9 : 6))
  }
  ctx.stroke()
}

export function draw(ctx: Ctx, layout: Layout, frame: Frame) {
  const { width, top, track, reach } = layout
  const span = width - EDGE
  const at = (value: number) => (value / frame.scale) * span
  const bottom = top + track
  const limit = at(frame.limit)

  ctx.clearRect(0, 0, width, top + track + reach + 12)
  ctx.lineCap = 'butt'

  // room is a sunk track; what fills it stands proud of the page
  ctx.fillStyle = rgba(WELL)
  ctx.fillRect(0, top, limit, track)

  // the rails of the track: firm up to the limit, faint past it
  ctx.lineWidth = 1
  ctx.strokeStyle = rgba(INK, 0.5)
  ctx.beginPath()
  ctx.moveTo(0.5, top)
  ctx.lineTo(0.5, bottom)
  ctx.moveTo(0, top + 0.5)
  ctx.lineTo(limit, top + 0.5)
  ctx.moveTo(0, bottom - 0.5)
  ctx.lineTo(limit, bottom - 0.5)
  ctx.stroke()
  scaleMarks(ctx, limit, bottom)

  if (frame.queued !== null && frame.queued > frame.limit) {
    const queued = at(frame.queued)
    ctx.strokeStyle = rgba(INK, 0.45)
    ctx.setLineDash([2, 4])
    ctx.beginPath()
    ctx.moveTo(limit, top + 0.5)
    ctx.lineTo(queued, top + 0.5)
    ctx.moveTo(limit, bottom - 0.5)
    ctx.lineTo(queued, bottom - 0.5)
    ctx.moveTo(Math.round(queued) - 0.5, top - reach)
    ctx.lineTo(Math.round(queued) - 0.5, bottom + reach)
    ctx.stroke()
    ctx.setLineDash([])
  }

  const lost = at(frame.lost)
  if (lost > 0) {
    ctx.fillStyle = rgba(INK)
    ctx.fillRect(0, top, lost, track)
  }

  const risk = at(frame.lost + frame.risk)
  if (risk - lost > 0.5) {
    ctx.fillStyle = rgba(RISK_WASH)
    ctx.fillRect(lost, top, risk - lost, track)
    ctx.strokeStyle = rgba(RISK)
    ctx.lineWidth = 1.5
    clipped(ctx, lost, risk, top, track, () => strokes(ctx, evenHatch(lost, risk, track), top, track))
    ctx.lineWidth = 1
    ctx.strokeRect(lost + 0.5, top + 0.5, risk - lost - 1, track - 1)
  }

  // a lock sweeps in from the limit line and bars whatever room is left
  if (frame.lock > 0.01 && limit - risk > 1) {
    const edge = limit - (limit - risk) * frame.lock
    ctx.strokeStyle = rgba(WAIT)
    ctx.lineWidth = 3
    clipped(ctx, edge, limit, top, track, () => strokes(ctx, barHatch(risk, limit, track), top, track))
    ctx.fillStyle = rgba(WAIT)
    ctx.fillRect(edge, top, 2, track)
  }

  const from = at(frame.ghostFrom)
  const to = at(frame.ghostTo)
  if (frame.presence > 0.01 && to - from > 0.5) {
    const colour = mix(INK, SIGNAL, frame.heat)
    ctx.strokeStyle = rgba(colour, frame.presence * (0.5 + 0.5 * frame.heat))
    ctx.lineWidth = 1.5 - 0.4 * Math.min(1, frame.squeeze)
    clipped(ctx, from, to, top, track, () => strokes(ctx, pressedHatch(from, to, track, at(frame.asked), frame.squeeze), top, track))
    ctx.lineWidth = 1
    ctx.strokeStyle = rgba(colour, frame.presence)
    if (frame.heat < 0.5) ctx.setLineDash([3, 3])
    ctx.strokeRect(from + 0.5, top + 0.5, to - from - 1, track - 1)
    ctx.setLineDash([])
  }

  const grip = Math.min(1, frame.squeeze)
  const thickness = 2 + 4 * grip
  ctx.fillStyle = rgba(SIGNAL)
  ctx.fillRect(limit + frame.jolt - 1, top - reach, thickness, track + reach * 2)
}
