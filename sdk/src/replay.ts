// Same values as constants.ts, repeated so that this file imports nothing.
const DAY = 86_400
const WINDOW = 8
const WIPEOUT_LOCK = 24 * 3_600
const WIPEOUT_DIVISOR = 10

// Sizes arrive rounded to cents, so a position that is gone can leave a few cents behind.
const DUST = 1
const CENT = 0.01
const EPSILON = 1e-6

export type TradeAction = 'increase' | 'decrease' | 'liquidation'

/** One fill on one position. Every amount is in dollars. */
export interface TradeEvent {
  /** Unix seconds. */
  time: number
  action: TradeAction
  /** Position account. The venue reuses one address per market, side and collateral token. */
  position: string
  market: string
  side: 'long' | 'short'
  /** Notional added or removed. Zero when only collateral moved. */
  size: number
  /** Paid in on an increase, paid out on a decrease. Never negative. */
  collateral: number
  /** Price this fill happened at. */
  price: number
  /** Before fees. Zero on an increase. */
  pnl: number
  fee: number
  signature: string
}

/** The fields of a row from perps-api.jup.ag/v1/trades that the replay reads. */
export interface JupiterTrade {
  action: string
  orderType: string
  side: string
  positionName: string
  positionPubkey: string
  size: string
  collateralUsdDelta: string
  price: string
  pnl: string | null
  fee: string
  createdTime: number
  txHash: string
}

/** Takes rows in the order the endpoint returns them, newest first. */
export function fromJupiterTrades(rows: JupiterTrade[]): TradeEvent[] {
  const seen = new Set<string>()
  const events: TradeEvent[] = []
  for (const row of rows) {
    // pages fetched while the wallet is trading overlap
    if (seen.has(row.txHash)) continue
    seen.add(row.txHash)
    events.push({
      time: row.createdTime,
      action: row.orderType === 'Liquidation' ? 'liquidation' : row.action === 'Increase' ? 'increase' : 'decrease',
      position: row.positionPubkey,
      market: row.positionName,
      side: row.side === 'short' ? 'short' : 'long',
      size: Number(row.size),
      collateral: Math.abs(Number(row.collateralUsdDelta)),
      price: Number(row.price),
      pnl: Number(row.pnl ?? 0),
      fee: Number(row.fee),
      signature: row.txHash,
    })
  }
  return events.reverse().sort((a, b) => a.time - b.time)
}

export interface ReplayRules {
  /** Most the account may lose in any seven days. */
  weeklyLoss: number
  /** As a multiple, so 20 is 20x. No cap when left out. */
  maxLeverage?: number
}

export type Refusal = 'limit' | 'lock' | 'leverage'

export interface ReplayedEvent {
  event: TradeEvent
  /** Opens and adds are allowed or refused. A close is never refused. A close or top-up of a position the replay holds none of is ignored. */
  verdict: 'allowed' | Refusal | 'ignored'
  /** How much of the event exists in the replay, from 0 to 1. */
  share: number
}

/** Where the account stood at the end of one UTC day. */
export interface DayPoint {
  /** Unix seconds at the start of the day. */
  day: number
  atRisk: number
  /** Losses booked in the eight daily buckets. */
  lost: number
  room: number
  /** The same books kept for the real history, with nothing refused. */
  realAtRisk: number
  realLost: number
}

/** Results are counted the way the account counts them: money back beyond what a position took in is a gain when it arrives, and what never came back is a loss when the position ends. */
export interface Totals {
  /** Opens, adds and collateral top-ups. */
  trades: number
  fees: number
  /** Money back less money put in, so after every fee. */
  net: number
  liquidations: number
  /** Lowest result over up to seven UTC days in a row. Zero if no stretch lost money. */
  worstSevenDays: number
}

export interface RefusedTrade {
  /** Position of the trade in `events`. */
  index: number
  event: TradeEvent
  reason: Refusal
  /** Room left under the limit when it was refused. */
  room: number
  lockedUntil: number | null
  /** What the trade went on to do in reality. */
  fate: 'closed' | 'liquidated' | 'open'
  endedAt: number | null
  /** What its own collateral made or lost after fees. For a trade still open, only gains already paid out. */
  result: number
}

/** What a replay cannot know. Show these wherever its numbers are shown. */
export interface ReplayCaveats {
  /** A refused trade is counted as never made. The trader might have waited, traded smaller or gone elsewhere, and none of that is modelled. */
  refusedTradesNeverMade: true
  /** What is left of a position after a refused add is assumed to close or be liquidated when the real one was. On its own it could have been liquidated sooner, or not at all. */
  sameExitAsRealPosition: true
  /** Positions still open when the history ends. Their collateral counts as at risk, not as lost. */
  stillOpen: number
  /** Closes of positions opened before the history starts. Their losses are booked without ever having counted as at risk. */
  closesWithoutOpen: number
}

export interface Replay {
  /** One entry per event, oldest first. */
  events: ReplayedEvent[]
  days: DayPoint[]
  real: Totals
  replayed: Totals
  refused: RefusedTrade[]
  caveats: ReplayCaveats
}

/** The vault's loss accounting from the program, in dollars. */
class Book {
  private day = 0
  private readonly losses = new Array<number>(WINDOW).fill(0)
  atRisk = 0
  lockedUntil = 0

  refresh(now: number) {
    const today = Math.floor(now / DAY)
    if (today <= this.day) return
    const gap = Math.min(today - this.day, WINDOW)
    for (let step = 1; step <= gap; step++) this.losses[(this.day + step) % WINDOW] = 0
    this.day = today
  }

  lost(): number {
    return this.losses.reduce((sum, day) => sum + day, 0)
  }

  room(limit: number): number {
    return Math.max(0, limit - (this.lost() + this.atRisk))
  }

  locked(now: number): boolean {
    return now < this.lockedUntil
  }

  release(amount: number) {
    this.atRisk = Math.max(0, this.atRisk - amount)
  }

  bookLoss(loss: number) {
    this.losses[this.day % WINDOW] += loss
  }

  writeOff(amount: number) {
    this.bookLoss(amount)
    this.release(amount)
  }

  lock(now: number) {
    this.lockedUntil = Math.max(this.lockedUntil, now + WIPEOUT_LOCK)
  }
}

class Ledger {
  trades = 0
  fees = 0
  liquidations = 0
  private readonly daily = new Map<number, number>()

  result(time: number, amount: number) {
    const day = Math.floor(time / DAY)
    this.daily.set(day, (this.daily.get(day) ?? 0) + amount)
  }

  totals(): Totals {
    const days = [...this.daily.keys()].sort((a, b) => a - b)
    let net = 0
    let worst = 0
    for (let to = 0; to < days.length; to++) {
      net += this.daily.get(days[to])!
      let run = 0
      for (let from = to; from >= 0 && days[to] - days[from] < 7; from--) {
        run += this.daily.get(days[from])!
        worst = Math.min(worst, run)
      }
    }
    return {
      trades: this.trades,
      fees: cents(this.fees),
      net: cents(net),
      liquidations: this.liquidations,
      worstSevenDays: cents(worst),
    }
  }
}

/** Opens, adds and top-ups. The venue pools them into a single position. The replay keeps what it refused apart. */
interface Lot {
  /** Notional still open. */
  size: number
  /** The same in units of the asset, which fixes the price it was bought or sold at. */
  tokens: number
  /** Still inside the position: what was paid in less the opening fee, less what has been released since. */
  collateral: number
  /** Money the lot has paid back so far. */
  back: number
  kept: boolean
  /** Set when a rule refused the lot. */
  trade?: RefusedTrade
}

interface Held {
  lots: Lot[]
  /** Collateral put in and not yet returned, which is what the program counts as at risk. */
  cost: number
  /** The same for the lots the replay let in. */
  kept: number
}

const cents = (value: number) => Math.round(value * 100) / 100
const sum = <T>(items: T[], of: (item: T) => number) => items.reduce((total, item) => total + of(item), 0)

/** Walks one wallet's history under the account's rules and reports what they would have let through. */
export function replay(events: TradeEvent[], rules: ReplayRules): Replay {
  const limit = rules.weeklyLoss
  const cap = rules.maxLeverage
  if (!(limit > 0)) throw new Error('the weekly limit must be above zero')
  if (cap !== undefined && !(cap >= 1)) throw new Error('the leverage cap must be at least 1')

  const ordered = [...events].sort((a, b) => a.time - b.time)
  const book = new Book()
  const unlimited = new Book()
  const replayed = new Ledger()
  const real = new Ledger()
  const held = new Map<string, Held>()
  const out: ReplayedEvent[] = []
  const refused: RefusedTrade[] = []
  const days: DayPoint[] = []
  let closesWithoutOpen = 0
  let cursor = ordered.length > 0 ? Math.floor(ordered[0].time / DAY) : 0

  const closeDaysBefore = (day: number) => {
    for (; cursor < day; cursor++) {
      const end = (cursor + 1) * DAY - 1
      book.refresh(end)
      unlimited.refresh(end)
      days.push({
        day: cursor * DAY,
        atRisk: cents(book.atRisk),
        lost: cents(book.lost()),
        room: cents(book.room(limit)),
        realAtRisk: cents(unlimited.atRisk),
        realLost: cents(unlimited.lost()),
      })
    }
  }

  for (const event of ordered) {
    const now = event.time
    closeDaysBefore(Math.floor(now / DAY))
    book.refresh(now)
    unlimited.refresh(now)
    let verdict: ReplayedEvent['verdict'] = 'allowed'
    let share = 1
    real.fees += event.fee

    if (event.action === 'increase') {
      let position = held.get(event.position)
      if (!position) {
        position = { lots: [], cost: 0, kept: 0 }
        held.set(event.position, position)
      }
      const lot: Lot = {
        size: event.size,
        tokens: event.price > 0 ? event.size / event.price : 0,
        collateral: Math.max(0, event.collateral - event.fee),
        back: 0,
        kept: false,
      }
      const kept = position.lots.filter((other) => other.kept)
      if (event.size === 0 && position.lots.length > 0 && kept.length === 0) {
        // A top-up for a position the replay holds none of has nothing to top up.
        verdict = 'ignored'
      } else {
        const room = book.room(limit)
        // Leverage is judged on collateral put in and not yet returned. A top-up cannot raise it. The program is
        // stricter on an add: it takes the lesser of that and what the position is worth, net of the way in.
        const overCap =
          cap !== undefined &&
          event.size > 0 &&
          sum(kept, (other) => other.size) + event.size > (position.kept + event.collateral) * cap + EPSILON
        const reason: Refusal | null = book.locked(now)
          ? 'lock'
          : event.collateral > room + EPSILON
            ? 'limit'
            : overCap
              ? 'leverage'
              : null
        if (reason) {
          verdict = reason
          lot.trade = {
            index: out.length,
            event,
            reason,
            room: cents(room),
            lockedUntil: reason === 'lock' ? book.lockedUntil : null,
            fate: 'open',
            endedAt: null,
            result: 0,
          }
          refused.push(lot.trade)
        } else {
          lot.kept = true
          position.kept += event.collateral
          book.atRisk += event.collateral
          replayed.trades += 1
          replayed.fees += event.fee
        }
      }
      if (!lot.kept) share = 0
      // Lots that share a fate are pooled. Refused ones stay apart so that each can be reported.
      const pool = lot.trade ? undefined : position.lots.find((other) => !other.trade && other.kept === lot.kept)
      if (pool) {
        pool.size += lot.size
        pool.tokens += lot.tokens
        pool.collateral += lot.collateral
      } else {
        position.lots.push(lot)
      }
      position.cost += event.collateral
      unlimited.atRisk += event.collateral
      real.trades += 1
    } else {
      const position = held.get(event.position)
      const liquidated = event.action === 'liquidation'
      if (liquidated) real.liquidations += 1
      if (!position) {
        // Opened before the history starts, so nothing was at risk for it. Its result is taken as it lands.
        const net = event.pnl - event.fee
        closesWithoutOpen += 1
        book.bookLoss(Math.max(0, -net))
        unlimited.bookLoss(Math.max(0, -net))
        if (liquidated) book.lock(now)
        replayed.fees += event.fee
        replayed.liquidations += liquidated ? 1 : 0
        replayed.result(now, net)
        real.result(now, net)
      } else {
        const lots = position.lots
        const size = sum(lots, (lot) => lot.size)
        const inside = sum(lots, (lot) => lot.collateral)
        const part = size > 0 ? Math.min(1, event.size / size) : 0
        const ends = liquidated || size - event.size < DUST
        const direction = event.side === 'long' ? 1 : -1
        // Each lot makes or loses on the move from its own fill price, which is how the venue arrives at the total.
        const moves = lots.map((lot) => (lot.tokens > 0 ? part * (lot.tokens * event.price - lot.size) * direction : 0))
        // What the prices leave unexplained is rounding. It is shared out like the fee, by size.
        const unexplained = event.pnl - sum(moves, (move) => move)
        // The venue pays out released collateral plus profit less fees, so this is the collateral that left the position.
        const released = Math.min(inside, Math.max(0, event.collateral - event.pnl + event.fee))

        let keptBack = 0
        share = 0
        lots.forEach((lot, at) => {
          const ofCollateral = inside > 0 ? lot.collateral / inside : 0
          const weight = event.size > 0 && size > 0 ? lot.size / size : ofCollateral
          const freed = ends ? lot.collateral : released * ofCollateral
          // A liquidation writes off everything that was put in, whatever it happened to pay back.
          const back = liquidated ? 0 : freed + moves[at] + (unexplained - event.fee) * weight
          lot.collateral -= freed
          lot.size *= 1 - part
          lot.tokens *= 1 - part
          lot.back += back
          if (lot.kept) {
            keptBack += back
            share += weight
          }
          if (lot.trade && (ends || (lot.size < CENT && lot.collateral < CENT))) {
            lot.trade.fate = liquidated ? 'liquidated' : 'closed'
            lot.trade.endedAt = now
            lot.trade.result = cents(Math.max(0, lot.back) - lot.trade.event.collateral)
          }
        })
        position.lots = lots.filter((lot) => !lot.trade || lot.trade.endedAt === null)
        const holds = lots.some((lot) => lot.kept)
        if (!holds) verdict = 'ignored'
        if (holds && liquidated) replayed.liquidations += 1
        replayed.fees += event.fee * share

        // On their own the kept lots cannot pay back less than nothing.
        const returned = Math.max(0, keptBack)
        const outstanding = position.kept
        // A partial close pays down what was put in. What is still owed when the position is gone is the loss.
        // Fees come out of collateral, so the limit sees them as money that did not come back.
        const recovered = Math.min(returned, position.kept)
        position.kept -= recovered
        book.release(recovered)
        replayed.result(now, returned - recovered)
        const realReturned = liquidated ? 0 : event.collateral
        const realRecovered = Math.min(realReturned, position.cost)
        position.cost -= realRecovered
        unlimited.release(realRecovered)
        real.result(now, realReturned - realRecovered)

        if (ends) {
          replayed.result(now, -position.kept)
          real.result(now, -position.cost)
          book.writeOff(position.kept)
          unlimited.writeOff(position.cost)
          // A refused position cannot be liquidated, so it starts no lock.
          if (holds && (liquidated || returned < outstanding / WIPEOUT_DIVISOR)) book.lock(now)
          held.delete(event.position)
        }
      }
    }
    out.push({ event, verdict, share })
  }
  if (ordered.length > 0) closeDaysBefore(Math.floor(ordered[ordered.length - 1].time / DAY) + 1)

  for (const position of held.values()) {
    for (const lot of position.lots) {
      if (lot.trade) lot.trade.result = cents(Math.max(0, lot.back - lot.trade.event.collateral))
    }
  }
  return {
    events: out,
    days,
    real: real.totals(),
    replayed: replayed.totals(),
    refused,
    caveats: {
      refusedTradesNeverMade: true,
      sameExitAsRealPosition: true,
      stillOpen: held.size,
      closesWithoutOpen,
    },
  }
}
