/** A lane is cut only when its largest day stands this many times above where the cut would fall. */
const FAR = 3
/** The share of the largest days that may be cut off: nine days in ten always fit. */
const SET_ASIDE = 0.1
/** With fewer days than this there is no "rest" for one day to flatten. */
const FEWEST = 8
const STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

function roundUp(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(value))
  return unit * (STEPS.find((step) => step * unit >= value) ?? 10)
}

export interface Ceiling {
  /** Dollars at the top of the track. */
  scale: number
  /** Days that go past it. None when the lane is drawn to its largest day. */
  over: number
}

/**
 * Where a lane's scale ends. It runs to the largest day, unless the largest
 * days stand so far above the rest that the rest could not be read. Then it
 * ends at a round figure just above the rest, and those days are cut off and
 * counted.
 */
export function ceiling(used: Float64Array, least: number): Ceiling {
  const values = Array.from(used)
    .filter((value) => value > 0)
    .sort((a, b) => a - b)
  const most = values.at(-1) ?? 0
  const whole = { scale: Math.max(least, most), over: 0 }
  if (values.length < FEWEST) return whole
  const aside = Math.max(1, Math.floor(values.length * SET_ASIDE))
  const end = roundUp(Math.max(least, values[values.length - 1 - aside]))
  if (most <= end * FAR) return whole
  return { scale: end, over: values.filter((value) => value > end).length }
}
