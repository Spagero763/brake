import type { Study } from '@/data/shapes'
import { dollars, usdNumber } from '@/lib/format'
import { INK, SIGNAL, WAIT, rgba, type Rgb } from '@/ui/tokens'

const DAY = 86_400

export const STAGES = 5

/** Share of a stage's scroll in which its change happens. The rest of it is held still. */
const TRAVEL = 0.8

// the chart sits on a plate, and a label on it needs the plate behind its letters
const PLATE: Rgb = [244, 242, 237]

export interface Prepared {
  study: Study
  /** Dollars that make the tallest mark. A few very large opens are held to it. */
  cap: number
  /** The most ever counted as lost in the window, and the day it stood. */
  peak: number
  peakDay: number
}

/** What the chart has shown so far, for the figure beside it. */
export interface Readout {
  opens: number
  liquidations: number
  soon: number
  worst: number
  refused: number
}

export function prepare(study: Study): Prepared {
  const sizes = study.opens.map((open) => open[1]).sort((a, b) => a - b)
  let peak = 0
  let peakDay = 0
  study.days.realLost.forEach((lost, day) => {
    if (lost > peak) {
      peak = lost
      peakDay = day
    }
  })
  return { study, cap: sizes[Math.floor(sizes.length * 0.97)] || 1, peak: peak || 1, peakDay }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const unit = (value: number) => Math.max(0, Math.min(1, value))
const smooth = (t: number) => t * t * (3 - 2 * t)

type Ctx = CanvasRenderingContext2D

function label(ctx: Ctx, text: string, x: number, y: number, align: 'left' | 'right', colour: string) {
  ctx.textAlign = align
  const width = ctx.measureText(text).width
  ctx.fillStyle = rgba(PLATE, 0.92)
  ctx.fillRect(align === 'left' ? x - 4 : x - width - 4, y - 12, width + 8, 17)
  ctx.fillStyle = colour
  ctx.fillText(text, x, y)
}

/**
 * Draws the history at one point of the scroll. `at` runs from 0 to 5: the
 * whole part is the stage, the fraction how far through it the reader is.
 */
export function draw(ctx: Ctx, width: number, height: number, { study, cap, peak, peakDay }: Prepared, at: number): Readout {
  const stage = Math.min(STAGES - 1, Math.floor(at))
  const within = unit((at - stage) / TRAVEL)
  /** How far stage `s` has run: 0 before it, 1 after it. */
  const part = (s: number) => (stage > s ? 1 : stage < s ? 0 : within)
  const span = Math.max(1, study.last - study.first)
  const x = (time: number) => 1 + ((time - study.first) / span) * (width - 2)
  const narrow = width < 640

  // the marks have the whole plate until the series needs the lower half of it
  const fold = smooth(unit(part(3) / 0.3))
  const base = Math.round(lerp(height * 0.72, height * 0.3, fold))
  const tall = lerp(height * 0.64, height * 0.24, fold)
  const drop = lerp(height * 0.1, height * 0.055, fold)
  const sweep = within < 1 ? within * width : null
  const judged = part(4) * width

  ctx.clearRect(0, 0, width, height)
  const readout: Readout = { opens: 0, liquidations: 0, soon: 0, worst: 0, refused: 0 }

  // money put in: one mark for each open or add
  const drawn = part(0) * (width + 30)
  const rest = stage === 0 ? 0.92 : stage < 3 ? 0.5 : 0.32
  const mark = narrow ? 1 : 1.5
  for (const [time, put, verdict] of study.opens) {
    const px = x(time)
    if (px > drawn) break
    readout.opens += 1
    const grown = unit((drawn - px) / 30)
    const size = (0.14 + 0.86 * Math.min(1, put / cap)) * tall * grown
    const reached = stage === 4 && px <= judged
    if (reached && verdict >= 1 && verdict <= 3) {
      readout.refused += 1
      ctx.fillStyle = rgba(SIGNAL, 0.78)
    } else {
      ctx.fillStyle = rgba(INK, reached ? (verdict === 0 ? 0.92 : 0.16) : rest)
    }
    ctx.fillRect(Math.round(px), base - size, mark, size)
  }

  ctx.fillStyle = rgba(INK, 0.7)
  ctx.fillRect(0, base, Math.min(width, drawn), 1)

  // a liquidation hangs below the line
  const dropped = part(1) * (width + 24)
  const lit = part(2) * width
  for (const [time, soon, kept] of study.liquidations) {
    const px = x(time)
    if (px > dropped) break
    readout.liquidations += 1
    const grown = unit((dropped - px) / 24)
    const back = soon === 1 && (stage > 2 || (stage === 2 && px <= lit))
    if (back) readout.soon += 1
    const gone = kept === 0 && stage === 4 && px <= judged
    ctx.fillStyle = rgba(back ? WAIT : INK, gone ? 0.2 : back || stage < 3 ? 1 : 0.6)
    ctx.fillRect(Math.round(px) - (back ? 1 : 0), base + 1, back ? 3 : narrow ? 1.5 : 2, drop * grown * (back ? 1.5 : 1))
  }

  // losses counted in the window, day by day
  if (fold > 0) {
    const top = base + drop * 1.5 + (narrow ? 12 : 22)
    const bottom = height - 1
    const band = bottom - top
    const y = (lost: number) => bottom - (lost / peak) * band
    const day = (i: number) => x(study.days.start + i * DAY + DAY / 2)
    const count = study.days.realLost.length
    const series = (values: number[]) => {
      ctx.beginPath()
      ctx.moveTo(day(0), bottom)
      for (let i = 0; i < count; i++) ctx.lineTo(day(i), y(values[i]))
      ctx.lineTo(day(count - 1), bottom)
      ctx.closePath()
    }
    const told = part(3) * width
    const held = unit(part(4) / 0.25)

    ctx.save()
    ctx.beginPath()
    ctx.rect(0, top - 2, told, band + 4)
    ctx.clip()
    series(study.days.realLost)
    ctx.fillStyle = rgba(INK, lerp(0.86, 0.13, held) * fold)
    ctx.fill()
    ctx.restore()

    for (let i = 0; i < count && day(i) <= told; i++) readout.worst = Math.max(readout.worst, study.days.realLost[i])

    if (stage === 4) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, top - 2, judged, band + 4)
      ctx.clip()
      series(study.days.lost)
      ctx.fillStyle = rgba(INK, 0.94)
      ctx.fill()
      ctx.restore()
    }

    const line = Math.round(y(study.limit))
    ctx.strokeStyle = rgba(SIGNAL, fold)
    ctx.lineWidth = stage === 4 ? 2 : 1
    if (stage < 4) ctx.setLineDash([5, 4])
    ctx.beginPath()
    ctx.moveTo(0, line - 0.5)
    ctx.lineTo(width, line - 0.5)
    ctx.stroke()
    ctx.setLineDash([])

    ctx.font = `500 ${narrow ? 11 : 13}px "Sofia Sans Variable", system-ui, sans-serif`
    ctx.textBaseline = 'alphabetic'
    if (fold > 0.9) {
      label(ctx, stage === 4 ? `The ${dollars(study.limit)} limit` : `Where a ${dollars(study.limit)} limit would stand`, width - 6, line - 8, 'right', rgba([184, 19, 10]))
    }
    const summit = day(peakDay)
    if (told >= summit) {
      const left = summit < width * 0.55
      label(ctx, `${usdNumber(peak)} of losses counted at once`, left ? summit + 10 : summit - 10, top + 14, left ? 'left' : 'right', rgba(INK, lerp(1, 0.6, held)))
    }
  }

  // where the reader has got to in this stage
  if (sweep !== null && sweep > 0) {
    ctx.fillStyle = rgba(INK, 0.4)
    ctx.fillRect(Math.min(width - 1, Math.round(sweep)), 0, 1, height)
  }
  return readout
}
