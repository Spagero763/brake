import { replay, type TradeEvent } from 'brake-sdk/replay'

const DAY = 86_400
const START = 20_000 * DAY
const FEE = 0.0012

/** One random history after the engine has judged it, as the chart draws it. */
export interface Walk {
  /** The seed, so the same number always gives the same walk. */
  number: number
  limit: number
  /** Per UTC day, under the limit: losses still counted, and money at risk. */
  lost: number[]
  atRisk: number[]
  /** The same days with nothing refused. */
  free: number[]
  trades: number
  refused: number
  /** Highest the books stood under the limit, lost and at risk together. */
  peak: number
  /** Days on which they stood above it. The engine's rules say this stays zero. */
  above: number
}

function generator(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Open {
  id: string
  side: 'long' | 'short'
  size: number
  inside: number
  price: number
}

/**
 * A trader who opens, wins, loses and is liquidated at random. Every close
 * is priced from the open it closes, so the history is one a venue could
 * have produced.
 */
function history(seed: number, days: number): TradeEvent[] {
  const random = generator(seed)
  const events: TradeEvent[] = []
  const open: Open[] = []
  let time = START + random() * DAY
  let price = 150
  let made = 0
  const fill = (event: Omit<TradeEvent, 'time' | 'market' | 'signature'>) =>
    events.push({ ...event, time: Math.floor(time), market: 'SOL-PERP', signature: `walk-${seed}-${events.length}` })

  while (time < START + days * DAY) {
    time += (random() ** 2.2) * DAY * 0.9 + 600
    price *= 1 + (random() - 0.5) * 0.05

    // each open position either meets its liquidation price, is closed, or is left alone
    for (let i = open.length - 1; i >= 0; i--) {
      const position = open[i]
      const direction = position.side === 'long' ? 1 : -1
      const pnl = position.size * (price / position.price - 1) * direction
      const fee = position.size * FEE
      if (pnl <= -0.9 * position.inside) {
        fill({ action: 'liquidation', position: position.id, side: position.side, size: position.size, collateral: 0, price, pnl: -position.inside, fee })
        open.splice(i, 1)
      } else if (random() < 0.3) {
        fill({ action: 'decrease', position: position.id, side: position.side, size: position.size, collateral: Math.max(0, position.inside + pnl - fee), price, pnl, fee })
        open.splice(i, 1)
      }
    }

    if (open.length < 4 && random() < 0.8) {
      const collateral = Math.round((6 + random() ** 2 * 70) * 100) / 100
      const size = collateral * (4 + random() * 26)
      const fee = size * FEE
      const side = random() < 0.5 ? 'long' : 'short'
      const id = `walk-${seed}-position-${made++}`
      fill({ action: 'increase', position: id, side, size, collateral, price, pnl: 0, fee })
      open.push({ id, side, size, inside: collateral - fee, price })
    }
  }
  return events
}

/** Makes walk `number` and runs it through the replay engine under `limit`. */
export function walk(number: number, limit: number, days: number): Walk {
  const events = history(number, days)
  const result = replay(events, { weeklyLoss: limit })
  const lost = result.days.map((day) => day.lost)
  const atRisk = result.days.map((day) => day.atRisk)
  const stood = lost.map((value, i) => value + atRisk[i])
  return {
    number,
    limit,
    lost,
    atRisk,
    free: result.days.map((day) => day.realLost + day.realAtRisk),
    trades: events.filter((event) => event.action === 'increase').length,
    refused: result.refused.length,
    peak: Math.max(0, ...stood),
    // a cent of slack: the days are rounded to cents one figure at a time
    above: stood.filter((value) => value > limit + 0.011).length,
  }
}
