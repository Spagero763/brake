import { DAY, type Days } from '../protocol'
import type { Lane } from './draw'
import { ceiling, type Ceiling } from './scale'

export interface Size {
  reach: number
  track: number
}

export interface Lanes {
  before: Lane
  after: Lane
  /** The most the real account carried on any day. */
  realMost: number
  cut: Ceiling | null
}

/** The two lanes of a history: what the real account carried, and what it would have carried under the limit. */
export function lanesOf(days: Days, limit: number, locks: [number, number][], real: Size, held: Size): Lanes {
  let realMost = 0
  let heldMost = 0
  const used = new Float64Array(days.count)
  const refused = new Uint32Array(days.count)
  for (let day = 0; day < days.count; day++) {
    used[day] = days.realLost[day] + days.realAtRisk[day]
    realMost = Math.max(realMost, used[day])
    heldMost = Math.max(heldMost, days.lost[day] + days.atRisk[day])
    refused[day] = days.byLimit[day] + days.byLock[day] + days.byLeverage[day]
  }
  // only the real lane may be cut: the lane under the limit stays to scale against its line
  const top = ceiling(used, limit)
  const before: Lane = { ...real, scale: top.scale, limit, lost: days.realLost, risk: days.realAtRisk, quiet: true, cut: top.over > 0 }
  const after: Lane = {
    ...held,
    scale: Math.max(limit, heldMost),
    limit,
    lost: days.lost,
    risk: days.atRisk,
    quiet: false,
    refused,
    locks: locks.map(([from, to]) => [(from - days.start) / DAY, (to - days.start) / DAY]),
  }
  return { before, after, realMost, cut: top.over > 0 ? top : null }
}

/** Browsers refuse a canvas much wider than this. */
const WIDEST = 16_000

/** Sizes a canvas for the screen's pixel ratio and hands back its context, or null while it has no width. */
export function fit(canvas: HTMLCanvasElement | null, width: number, height: number): CanvasRenderingContext2D | null {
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
