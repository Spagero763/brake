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
  /** Paid in on an increase, paid out on a decrease. Never negative. Zero on a venue that keeps margin on the account. */
  collateral: number
  /** Price this fill happened at. */
  price: number
  /** Before fees. Zero on an increase. */
  pnl: number
  fee: number
  signature: string
  /** The transaction the fill belongs to. One order can fill in several rows, and the program refuses a transaction, not a row. */
  order?: string
  /** Subaccount, on a venue that has them. */
  account?: number
  /** The fill came from a resting order. */
  maker?: boolean
  /** Stands in for an open made before the fetched history starts. */
  carried?: boolean
  /** The position is flat after this fill. */
  flat?: boolean
  /** The position's margin is kept apart from the main account, and the record shows how much. */
  isolated?: boolean
  /** The venue closed this against a counterparty on its own. To the program it is a change it did not make, like a liquidation. */
  forced?: boolean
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
  /** Hours locked after a liquidation. The program's 24 when left out. Zero is for checking a replay against the real history and nothing else. */
  lockHours?: number
  /** Positions open at once on a venue where the program caps them. Its four when left out. Not read for Jupiter. */
  maxPositions?: number
}

export type Refusal = 'limit' | 'lock' | 'leverage'

export interface ReplayedEvent {
  event: TradeEvent
  /** Opens and adds are allowed or refused. A close is never refused. A close or top-up of a position the replay holds none of is ignored. */
  verdict: 'allowed' | Refusal | 'ignored'
  /** How much of the event exists in the replay, from 0 to 1. */
  share: number
  /** What the event did to the replayed account, after fees. Only where margin is kept on the account. */
  result?: number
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
  /** Result booked on the day. */
  net: number
  realNet: number
  liquidations: number
  realLiquidations: number
  /** Cash in the venue account, counted by the books or not. Only where margin is kept on the account. */
  inside?: number
  realInside?: number
  /** Lost on the day without being booked on it: winnings not yet banked, or balance already written off. */
  unbooked?: number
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
  /** Funding received less funding paid, already inside `net`. Only where the venue charges it apart from the fills. */
  funding?: number
}

export interface RefusedTrade {
  /** Position of the trade in `events`. */
  index: number
  event: TradeEvent
  reason: Refusal
  /** Room left under the limit when it was refused. Where margin is kept on the account, the most the limit let the account hold. */
  room: number
  lockedUntil: number | null
  /** What the trade went on to do in reality. */
  fate: 'closed' | 'liquidated' | 'open'
  endedAt: number | null
  /** What its own collateral made or lost after fees. For a trade still open, only what it has realised so far. */
  result: number
  /** What the account would have had to hold to carry it. Only where margin is kept on the account. */
  needed?: number
  /** Refused for want of a free position slot, not for the weekly limit. The reason still reads `limit`. */
  slots?: boolean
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

export type CaveatCode =
  | 'refused-never-made'
  | 'same-exit'
  | 'still-open'
  | 'closes-without-open'
  | 'opens-outside-window'
  | 'collateral-rebuilt'
  | 'collateral-off-record'
  | 'collateral-unexplained'
  | 'close-calls'
  | 'deposits-kept-out'
  | 'thinner-than-real'
  | 'losses-capped'
  | 'winnings-given-back'
  | 'excess-moved-out'
  | 'liquidation-writes-off'
  | 'position-slots'
  | 'builder-fees-not-included'
  | 'funding-by-day'
  | 'funding-missing'
  | 'maker-fills'
  | 'liquidity-provider-markets'
  | 'partial-liquidations'
  | 'forced-reductions'

/** One thing the numbers rest on or leave out, with how often it applied to this history. */
export interface Caveat {
  code: CaveatCode
  count: number
  /** Dollars, where the caveat is about money. */
  amount?: number
  /** From 0 to 1, where the caveat is about a part of the whole. */
  share?: number
  markets?: string[]
}

export interface LockPeriod {
  from: number
  until: number
  cause: 'liquidation' | 'wipeout' | 'loss-capped'
}

/** A deposit or withdrawal at the edge of the venue account, or a transfer between its main and isolated subaccounts. */
export interface MoneyMove {
  /** Unix seconds. */
  time: number
  kind: 'deposit' | 'withdrawal' | 'transfer'
  /** Never negative on a deposit or withdrawal. On a transfer, positive goes to an isolated subaccount and negative comes back. */
  amount: number
  signature: string
  /** The deposit or withdrawal was made straight into or out of an isolated subaccount. */
  isolated?: boolean
  /** Cash in the main subaccount after the move, where the venue states it. */
  mainAfter?: number
  /** The whole account's cash after the move, where that can be known. */
  balanceAfter?: number
  /** A balance known to be held at least: by the isolated subaccounts when `isolated`, else by the account. */
  atLeast?: number
}

export interface FundingPayment {
  time: number
  /** Null when the venue only gives a figure for the whole account. */
  market: string | null
  /** Negative when paid. */
  amount: number
}

export type AccountStep = { fill: TradeEvent } | { move: MoneyMove } | { funding: FundingPayment }

export interface ReplayedMove {
  move: MoneyMove
  verdict: 'allowed' | 'limit' | 'lock'
  /** Dollars that moved in the replay. */
  amount: number
}

/** The cash side of a replay on a venue that keeps margin on the account. */
export interface AccountReport {
  moves: ReplayedMove[]
  deposited: number
  /** Deposits the limit or a lock kept out of the venue. */
  keptOut: number
  /** Value the real account must have held that no row records. */
  offRecord: number
  /** Share of the wallet's gross realised result that came from positions opened on such value. */
  offRecordShare: number
  /** The same positions as a share of opening notional. */
  offRecordNotional: number
  /** What those positions added to the replayed result. */
  offRecordNet: number
  /** Cash the rebuilt balance showed and the venue's own statement did not. */
  unexplained: number
  /** Losses that only ate winnings still inside, which the program does not book against the limit. */
  givenBack: number
  /** Winnings the trader is taken to have moved out so that an order could go through. */
  excessMovedOut: number
  /** Booked as lost when the venue closed a position on its own, which is everything reserved at that moment. */
  writtenOff: number
  /** What those closes themselves cost. The venue hands back the rest, and it returns as plain balance. */
  liquidationLoss: number
  /** Why the replayed result differs from the real one: `real.net - replayed.net = refused + closedOut + funding - capped`. */
  difference: {
    /** What the refused fills went on to make or lose. */
    refused: number
    /** What kept positions did after the replay had already closed them out. */
    closedOut: number
    /** Funding on positions the replay did not hold. */
    funding: number
    /** Losses beyond what the replayed account held. */
    capped: number
  }
}

export interface Replay {
  /** One entry per event, oldest first. */
  events: ReplayedEvent[]
  days: DayPoint[]
  real: Totals
  replayed: Totals
  refused: RefusedTrade[]
  caveats: ReplayCaveats
  /** Spans in which nothing that adds risk was let through, merged where they touch. */
  locks: LockPeriod[]
  /** Machine-readable caveats, only those that applied. */
  notes: Caveat[]
  account?: AccountReport
}

/** The vault's loss accounting from the program, in dollars. */
class Book {
  private day = 0
  private readonly losses = new Array<number>(WINDOW).fill(0)
  private readonly periods: LockPeriod[] = []
  private readonly lockFor: number
  atRisk = 0
  lockedUntil = 0
  /** Every loss booked so far, whether or not it is still in the window. */
  booked = 0

  constructor(lockFor = WIPEOUT_LOCK) {
    this.lockFor = lockFor
  }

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
    this.booked += loss
  }

  writeOff(amount: number) {
    this.bookLoss(amount)
    this.release(amount)
  }

  lock(now: number, cause: LockPeriod['cause'] = 'liquidation') {
    if (!(this.lockFor > 0)) return
    const until = now + this.lockFor
    const last = this.periods[this.periods.length - 1]
    if (last && now <= last.until) last.until = Math.max(last.until, until)
    else this.periods.push({ from: now, until, cause })
    this.lockedUntil = Math.max(this.lockedUntil, until)
  }

  locks(): LockPeriod[] {
    return this.periods.map((period) => ({ ...period }))
  }
}

class Ledger {
  trades = 0
  fees = 0
  funding = 0
  liquidations = 0
  private readonly daily = new Map<number, number>()
  private readonly forced = new Map<number, number>()

  result(time: number, amount: number) {
    const day = Math.floor(time / DAY)
    this.daily.set(day, (this.daily.get(day) ?? 0) + amount)
  }

  liquidation(time: number) {
    const day = Math.floor(time / DAY)
    this.liquidations += 1
    this.forced.set(day, (this.forced.get(day) ?? 0) + 1)
  }

  on(day: number): { net: number; liquidations: number } {
    return { net: cents(this.daily.get(day) ?? 0), liquidations: this.forced.get(day) ?? 0 }
  }

  totals(withFunding = false): Totals {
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
    const totals: Totals = {
      trades: this.trades,
      fees: cents(this.fees),
      net: cents(net),
      liquidations: this.liquidations,
      worstSevenDays: cents(worst),
    }
    if (withFunding) totals.funding = cents(this.funding)
    return totals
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

function checked(rules: ReplayRules) {
  if (!(rules.weeklyLoss > 0)) throw new Error('the weekly limit must be above zero')
  if (rules.maxLeverage !== undefined && !(rules.maxLeverage >= 1)) throw new Error('the leverage cap must be at least 1')
  if (rules.lockHours !== undefined && !(rules.lockHours >= 0)) throw new Error('the lock cannot be shorter than nothing')
  if (rules.maxPositions !== undefined && !(rules.maxPositions >= 1)) throw new Error('the account must be allowed one position')
}

const lockOf = (rules: ReplayRules) => (rules.lockHours === undefined ? WIPEOUT_LOCK : rules.lockHours * 3_600)

const noted = (notes: Caveat[]) => notes.filter((note) => note.count > 0)

/** Walks one wallet's history under the account's rules and reports what they would have let through. */
export function replay(events: TradeEvent[], rules: ReplayRules): Replay {
  const limit = rules.weeklyLoss
  const cap = rules.maxLeverage
  checked(rules)

  const ordered = [...events].sort((a, b) => a.time - b.time)
  const book = new Book(lockOf(rules))
  const unlimited = new Book()
  const replayed = new Ledger()
  const real = new Ledger()
  const held = new Map<string, Held>()
  const out: ReplayedEvent[] = []
  const refused: RefusedTrade[] = []
  const days: DayPoint[] = []
  let closesWithoutOpen = 0
  let refusedAdds = 0
  let cursor = ordered.length > 0 ? Math.floor(ordered[0].time / DAY) : 0

  const closeDaysBefore = (day: number) => {
    for (; cursor < day; cursor++) {
      const end = (cursor + 1) * DAY - 1
      book.refresh(end)
      unlimited.refresh(end)
      const mine = replayed.on(cursor)
      const theirs = real.on(cursor)
      days.push({
        day: cursor * DAY,
        atRisk: cents(book.atRisk),
        lost: cents(book.lost()),
        room: cents(book.room(limit)),
        realAtRisk: cents(unlimited.atRisk),
        realLost: cents(unlimited.lost()),
        net: mine.net,
        realNet: theirs.net,
        liquidations: mine.liquidations,
        realLiquidations: theirs.liquidations,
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
          if (kept.length > 0) refusedAdds += 1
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
      if (liquidated) real.liquidation(now)
      if (!position) {
        // Opened before the history starts, so nothing was at risk for it. Its result is taken as it lands.
        const net = event.pnl - event.fee
        closesWithoutOpen += 1
        book.bookLoss(Math.max(0, -net))
        unlimited.bookLoss(Math.max(0, -net))
        if (liquidated) {
          book.lock(now)
          replayed.liquidation(now)
        }
        replayed.fees += event.fee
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
        if (holds && liquidated) replayed.liquidation(now)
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
          if (holds && liquidated) book.lock(now, 'liquidation')
          else if (holds && returned < outstanding / WIPEOUT_DIVISOR) book.lock(now, 'wipeout')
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
    locks: book.locks(),
    notes: noted([
      { code: 'refused-never-made', count: refused.length },
      { code: 'same-exit', count: refusedAdds },
      { code: 'still-open', count: held.size },
      { code: 'closes-without-open', count: closesWithoutOpen },
    ]),
  }
}

// The highest leverage the venue lists on any market. An account cannot have opened with less cash than this implies.
const TOP_LEVERAGE = 40
// Positions the program lets one venue account hold at once.
const POSITIONS = 4

/** A fill, or part of one, inside a position on a venue that keeps margin on the account. */
interface Part {
  size: number
  tokens: number
  /** `gone` is a kept part the replay closed out before the real position ended. */
  state: 'kept' | 'refused' | 'gone'
  /** Result so far, after fees. */
  made: number
  /** Opened on value the record does not show. */
  guessed: boolean
  trade?: RefusedTrade
}

interface Carried {
  market: string
  isolated: boolean
  parts: Part[]
}

interface Decision {
  reason: Refusal | null
  slots: boolean
  needed: number
  room: number
  lockedUntil: number | null
  guessed: boolean
}

/** The program's two figures for its money inside a venue that keeps margin on the account. */
class Explained {
  /** Moved in and not yet returned or written off. This is what counts as at risk. */
  reserved = 0
  /** What can be explained of the cash inside: what was moved in, plus results and funding, less what was paid out. */
  book = 0
  private readonly ledger: Book

  constructor(ledger: Book) {
    this.ledger = ledger
  }

  moveIn(amount: number) {
    this.reserved += amount
    this.book += amount
    this.ledger.atRisk = this.reserved
  }

  /** After anything that adds risk, winnings left inside are reserved in full. The caller has checked that they fit. */
  cover() {
    this.reserved = this.book
    this.ledger.atRisk = this.reserved
  }

  /**
   * A loss that only eats winnings not yet taken out is no loss of what was moved in, and is not booked. Below that
   * it is. Returns the part that was winnings.
   */
  result(amount: number): number {
    const winnings = this.book - this.reserved
    this.book = Math.max(0, this.book + amount)
    if (this.book < this.reserved) {
      this.ledger.bookLoss(this.reserved - this.book)
      this.reserved = this.book
    }
    this.ledger.atRisk = this.reserved
    return amount < 0 ? Math.min(-amount, winnings) : 0
  }

  /** Money coming back first pays down what was moved in. */
  paidOut(amount: number) {
    const credit = Math.min(amount, this.book)
    this.book -= credit
    this.reserved -= Math.min(credit, this.reserved)
    this.ledger.atRisk = this.reserved
  }

  /** A position changed outside the account's own orders. Everything reserved is booked as lost, whatever the venue hands back. */
  writeOff(): number {
    const gone = this.reserved
    this.ledger.bookLoss(gone)
    this.reserved = 0
    this.book = 0
    this.ledger.atRisk = 0
    return gone
  }
}

const timeOf = (step: AccountStep) => ('fill' in step ? step.fill.time : 'move' in step ? step.move.time : step.funding.time)
const orderOf = (event: TradeEvent) => event.order ?? event.signature

/**
 * The same walk for a venue that keeps margin on the account and not on the position. Money at risk is what the
 * account moved into the venue and has not had back or written off. Steps are taken in the order given.
 */
export function replayAccount(steps: AccountStep[], rules: ReplayRules): Replay {
  const limit = rules.weeklyLoss
  const cap = rules.maxLeverage
  const slots = rules.maxPositions ?? POSITIONS
  checked(rules)

  const book = new Book(lockOf(rules))
  const unlimited = new Book()
  const mine = new Explained(book)
  const theirs = new Explained(unlimited)
  const replayed = new Ledger()
  const real = new Ledger()
  const held = new Map<string, Carried>()
  const out: ReplayedEvent[] = []
  const moves: ReplayedMove[] = []
  const refused: RefusedTrade[] = []
  const days: DayPoint[] = []
  const decided = new Map<string, Decision>()
  const forced = new Set<string>()

  // The program refuses a transaction, so every opening fill of one order is judged on their sum.
  const opening = new Map<string, { main: number; isolated: number }>()
  for (const step of steps) {
    if (!('fill' in step) || step.fill.action !== 'increase') continue
    const group = opening.get(orderOf(step.fill)) ?? { main: 0, isolated: 0 }
    opening.set(orderOf(step.fill), group)
    group[step.fill.isolated ? 'isolated' : 'main'] += step.fill.size
  }

  /** Cash in the real account, rebuilt, and the part of it set aside in isolated subaccounts. */
  let cash = 0
  let aside = 0
  /** The part of each that was inferred and that no statement from the venue has since confirmed. */
  let inferred = 0
  let inferredAside = 0
  /** Cash in the replayed account. What the book does not count of it is balance a write-off left behind. */
  let inside = 0
  /** Open notional at cost: all of it, the replay's part, and the same two for isolated positions alone. */
  let notional = 0
  let kept = 0
  let notionalAside = 0
  let keptAside = 0
  let lastShare = 1

  let deposited = 0
  let keptOut = 0
  let depositsCut = 0
  let offRecord = 0
  let offRecordFills = 0
  let offRecordNotional = 0
  let offRecordNet = 0
  let opened = 0
  let gross = 0
  let guessedGross = 0
  let unexplained = 0
  let restated = 0
  let thinner = 0
  let excessOut = 0
  let excessMoves = 0
  let givenBack = 0
  let giveBacks = 0
  let lostToday = 0
  let bookedBefore = 0
  let writtenOff = 0
  let writeOffs = 0
  let outsideLoss = 0
  let slotRefusals = 0
  let capped = 0
  let caps = 0
  let carried = 0
  let closesWithoutOpen = 0
  let judged = 0
  let closeCalls = 0
  const difference = { refused: 0, closedOut: 0, funding: 0 }

  const ceiling = () => limit - book.lost()
  const holds = (position: Carried | undefined) => position !== undefined && position.parts.some((part) => part.state === 'kept')
  const settled = () => {
    inside = Math.max(0, inside)
    aside = Math.min(Math.max(0, aside), Math.max(0, cash))
    inferredAside = Math.min(inferredAside, aside)
    inferred = Math.min(inferred, Math.max(0, cash - aside))
    // the book never explains more than is there
    if (mine.book > inside + EPSILON) mine.result(inside - mine.book)
    if (theirs.book > Math.max(0, cash) + EPSILON) theirs.result(Math.max(0, cash) - theirs.book)
  }

  /** Money goes in while the whole book, with it, still fits under the limit, and not at all during a lock. */
  const admit = (now: number, amount: number): number => {
    const entered = book.locked(now) ? 0 : Math.min(amount, Math.max(0, ceiling() - mine.book))
    if (entered > 0) {
      inside += entered
      mine.moveIn(entered)
      mine.cover()
    }
    if (entered < amount - EPSILON && kept > 0) thinner += 1
    return entered
  }

  const payOut = (amount: number) => {
    inside -= amount
    mine.paidOut(amount)
  }

  /** Value the real account must have held that no row shows. It is offered to the replay like a deposit. */
  const unrecorded = (now: number, amount: number, isolated = false) => {
    if (!(amount > EPSILON)) return
    cash += amount
    theirs.moveIn(amount)
    theirs.cover()
    if (isolated) {
      aside += amount
      inferredAside += amount
    } else {
      inferred += amount
    }
    offRecord += amount
    admit(now, amount)
  }

  /** The venue says the account holds this much. Less than rebuilt is treated as money taken out, more as money put in. */
  const restate = (now: number, balance: number) => {
    if (balance > cash + EPSILON) return unrecorded(now, balance - cash)
    if (!(cash - balance > EPSILON)) return
    if (cash - balance > CENT) restated += 1
    unexplained += cash - balance
    payOut(inside * (1 - balance / cash))
    theirs.paidOut(cash - balance)
    cash = balance
  }

  /** The program finds a position gone or changed that it did not change itself: the book goes to zero and the account locks. */
  const changedOutside = (now: number) => {
    const gone = mine.writeOff()
    if (gone > EPSILON) {
      writeOffs += 1
      writtenOff += gone
    }
    book.lock(now, 'liquidation')
  }

  const closeOut = (now: number, counted: boolean) => {
    for (const position of held.values()) {
      for (const part of position.parts) if (part.state === 'kept') part.state = 'gone'
    }
    kept = 0
    keptAside = 0
    mine.writeOff()
    if (counted) replayed.liquidation(now)
    book.lock(now, 'loss-capped')
  }

  const settleReal = (now: number, amount: number, isolated: boolean, outside: boolean) => {
    // a loss the recorded cash cannot cover was carried by something the record does not show
    if (cash + amount < 0) unrecorded(now, -(cash + amount), isolated)
    cash += amount
    if (isolated) aside += amount
    real.result(now, amount)
    // a fill the venue made on its own moves the cash and not the book, which is already written to zero
    if (!outside) theirs.result(amount)
  }

  /** Returns what the replayed account took, which is less than `amount` when a loss is larger than its cash. */
  const settleReplay = (now: number, amount: number, outside: boolean): number => {
    let taken = amount
    if (amount < 0 && -amount > inside + EPSILON) {
      taken = -inside
      if (outside) outsideLoss += inside
      capped += -amount - inside
      caps += 1
      inside = 0
      closeOut(now, !outside)
    } else {
      inside += amount
      if (outside) {
        outsideLoss += Math.max(0, -amount)
      } else {
        const winnings = mine.result(amount)
        givenBack += winnings
        // an hour of funding against a few cents of winnings is not an event worth counting
        if (winnings > CENT) giveBacks += 1
      }
    }
    replayed.result(now, taken)
    lostToday += Math.max(0, -taken)
    return taken
  }

  /** The replay's share of the positions a funding payment was for, and the share of them that is isolated. */
  const fundingShare = (market: string | null): { share: number; isolated: number } => {
    let all = 0
    let own = 0
    let apart = 0
    let mixed = false
    for (const position of held.values()) {
      if (market !== null && position.market !== market) continue
      for (const part of position.parts) {
        const weight = market !== null && part.tokens > 0 ? part.tokens : part.size
        all += weight
        if (position.isolated) apart += weight
        if (part.state === 'kept') own += weight
        else mixed = true
      }
    }
    if (!(all > 0)) return market !== null ? fundingShare(null) : { share: lastShare, isolated: 0 }
    lastShare = mixed ? own / all : 1
    return { share: lastShare, isolated: apart / all }
  }

  /** What one pot of the replayed account must hold to carry its positions with the cushion the real one had. */
  const cushion = (own: number, all: number, behind: number) =>
    own / (behind > 0 ? Math.min(TOP_LEVERAGE, Math.max(1, all / behind)) : TOP_LEVERAGE)

  let cursor = steps.length > 0 ? Math.floor(timeOf(steps[0]) / DAY) : 0
  const closeDaysBefore = (day: number) => {
    for (; cursor < day; cursor++) {
      const end = (cursor + 1) * DAY - 1
      book.refresh(end)
      unlimited.refresh(end)
      const own = replayed.on(cursor)
      const other = real.on(cursor)
      days.push({
        day: cursor * DAY,
        atRisk: cents(mine.reserved),
        lost: cents(book.lost()),
        room: cents(Math.max(0, ceiling() - mine.reserved)),
        realAtRisk: cents(theirs.reserved),
        realLost: cents(unlimited.lost()),
        net: own.net,
        realNet: other.net,
        liquidations: own.liquidations,
        realLiquidations: other.liquidations,
        inside: cents(inside),
        realInside: cents(Math.max(0, cash)),
        // what the day lost beyond what it booked: winnings not yet banked, or balance written off on an earlier day
        unbooked: cents(Math.max(0, lostToday - (book.booked - bookedBefore))),
      })
      lostToday = 0
      bookedBefore = book.booked
    }
  }

  let last = 0
  for (const step of steps) {
    // the adapter orders by slot, and a clock that steps back must not reopen a day
    const now = Math.max(last, timeOf(step))
    last = now
    closeDaysBefore(Math.floor(now / DAY))
    book.refresh(now)
    unlimited.refresh(now)

    if ('move' in step) {
      const move = step.move
      if (move.kind === 'transfer') {
        aside = Math.max(0, aside + move.amount)
      } else if (move.kind === 'deposit') {
        cash += move.amount
        theirs.moveIn(move.amount)
        theirs.cover()
        if (move.isolated) aside += move.amount
        deposited += move.amount
        const locked = book.locked(now)
        const entered = admit(now, move.amount)
        const whole = entered >= move.amount - EPSILON
        if (!whole) {
          keptOut += move.amount - entered
          depositsCut += 1
        }
        moves.push({ move, verdict: whole ? 'allowed' : locked ? 'lock' : 'limit', amount: cents(entered) })
      } else {
        if (move.amount > cash) unrecorded(now, move.amount - cash, move.isolated)
        const taken = cash > 0 ? inside * Math.min(1, move.amount / cash) : 0
        cash = Math.max(0, cash - move.amount)
        theirs.paidOut(move.amount)
        if (move.isolated) aside = Math.max(0, aside - move.amount)
        payOut(taken)
        moves.push({ move, verdict: 'allowed', amount: cents(taken) })
      }
      if (move.mainAfter !== undefined) restate(now, Math.max(0, move.mainAfter) + aside)
      else if (move.balanceAfter !== undefined) restate(now, Math.max(0, move.balanceAfter))
      // what the venue has just stated is on record, however it got there
      if (move.mainAfter !== undefined || move.balanceAfter !== undefined) inferred = 0
      if (move.atLeast !== undefined) {
        const have = move.isolated ? aside : cash
        if (move.atLeast > have) unrecorded(now, move.atLeast - have, move.isolated)
      }
      // Money that comes back while no isolated position is open leaves nothing behind. What the rebuilt figure
      // still shows there is fees that no row carries.
      if (move.kind === 'transfer' && move.amount < 0 && notionalAside < EPSILON && aside > EPSILON) {
        restate(now, cash - aside)
        aside = 0
        inferredAside = 0
      }
      settled()
      continue
    }

    if ('funding' in step) {
      const { market, amount } = step.funding
      const { share, isolated } = fundingShare(market)
      real.funding += amount
      settleReal(now, amount, false, false)
      aside += amount * isolated
      if (share > 0) replayed.funding += settleReplay(now, amount * share, false)
      difference.funding += amount * (1 - share)
      settled()
      continue
    }

    const event = step.fill
    const isolated = event.isolated === true
    let verdict: ReplayedEvent['verdict'] = 'allowed'
    let share = 1
    let result = 0
    real.fees += event.fee

    if (event.action === 'increase') {
      const order = orderOf(event)
      let position = held.get(event.position)
      let decision = decided.get(order)
      if (!decision) {
        const group = opening.get(order) ?? { main: isolated ? 0 : event.size, isolated: isolated ? event.size : 0 }
        const sized = group.main + group.isolated
        const allAside = notionalAside + group.isolated
        const allMain = notional - notionalAside + group.main
        judged += 1
        // Below the least the venue would take, the cash on record is not what carried the position. Value inferred
        // for an earlier order is no record either, until the venue states a balance that includes it.
        const shortAside = allAside / TOP_LEVERAGE - aside
        const shortMain = allMain / TOP_LEVERAGE - (cash - aside)
        const guessed =
          (group.isolated > 0 && shortAside + inferredAside > EPSILON) || (group.main > 0 && shortMain + inferred > EPSILON)
        unrecorded(now, shortAside, true)
        unrecorded(now, shortMain)
        if (guessed) {
          offRecordNotional += sized
          offRecordFills += 1
        }
        // The replay may hold the share of the real account's cash that it holds of its positions, and no less:
        // any thinner and it would not have lasted to the real exit. A position with its whole cost behind it needs
        // no more. Cash in isolated subaccounts stands behind isolated positions only, and the rest behind the rest.
        const needed =
          cushion(kept - keptAside + group.main, allMain, cash - aside) + cushion(keptAside + group.isolated, allAside, aside)
        // balance a write-off left behind is there to lean on and is no part of the book
        const must = Math.max(0, needed - Math.max(0, inside - mine.book))
        const room = ceiling()
        const short = must > room + EPSILON
        // The whole book must fit under the limit once risk is added. Winnings still inside that do not fit cannot
        // back the order, so the trader is taken to move them out first, which the program always allows.
        const over = mine.book > room + EPSILON
        const after = Math.max(over ? mine.reserved : mine.book, must)
        const full = !holds(position) && [...held.values()].filter(holds).length >= slots
        const locked = book.locked(now)
        const reason: Refusal | null = locked
          ? 'lock'
          : short || full
            ? 'limit'
            : cap !== undefined && kept + sized > after * cap + EPSILON
              ? 'leverage'
              : null
        if (!locked && Number.isFinite(limit) && Math.abs(must - room) <= limit / 100) closeCalls += 1
        if (!locked && !short && full) slotRefusals += 1
        if (!reason) {
          if (over) {
            excessMoves += 1
            excessOut += mine.book - after
            payOut(mine.book - after)
          } else if (after > mine.book) {
            inside += after - mine.book
            mine.moveIn(after - mine.book)
          }
          mine.cover()
        }
        decision = {
          reason,
          slots: !locked && !short && full,
          needed: cents(needed),
          room: cents(room),
          lockedUntil: reason === 'lock' ? book.lockedUntil : null,
          guessed,
        }
        decided.set(order, decision)
      }
      theirs.cover()

      if (!position) {
        position = { market: event.market, isolated, parts: [] }
        held.set(event.position, position)
      }
      const part: Part = {
        size: event.size,
        tokens: event.price > 0 ? event.size / event.price : 0,
        state: decision.reason ? 'refused' : 'kept',
        made: -event.fee,
        guessed: decision.guessed,
      }
      if (event.carried) carried += 1
      opened += event.size
      notional += event.size
      if (position.isolated) notionalAside += event.size
      gross += event.fee
      if (part.guessed) guessedGross += event.fee
      real.trades += 1
      settleReal(now, -event.fee, position.isolated, false)

      if (decision.reason) {
        verdict = decision.reason
        share = 0
        part.trade = {
          index: out.length,
          event,
          reason: decision.reason,
          room: decision.room,
          lockedUntil: decision.lockedUntil,
          fate: 'open',
          endedAt: null,
          result: cents(part.made),
          needed: decision.needed,
        }
        if (decision.slots) part.trade.slots = true
        refused.push(part.trade)
        difference.refused -= event.fee
        position.parts.push(part)
      } else {
        kept += event.size
        if (position.isolated) keptAside += event.size
        replayed.trades += 1
        replayed.fees += event.fee
        const pool = position.parts.find((other) => other.state === 'kept' && other.guessed === part.guessed)
        if (pool) {
          pool.size += part.size
          pool.tokens += part.tokens
          pool.made += part.made
        } else {
          position.parts.push(part)
        }
        result = settleReplay(now, -event.fee, false)
        if (part.guessed) offRecordNet += result
      }
    } else {
      const position = held.get(event.position)
      const liquidated = event.action === 'liquidation'
      // a liquidation, or any close the venue makes on its own, is a change the program did not make
      const outside = liquidated || event.forced === true
      // a liquidation that walks the book is one liquidation, however many rows it fills in
      const first = liquidated && !forced.has(`${orderOf(event)}|${event.position}`)
      if (first) {
        forced.add(`${orderOf(event)}|${event.position}`)
        real.liquidation(now)
      }
      const net = event.pnl - event.fee
      if (outside) theirs.writeOff()
      if (!position) {
        // Opened before the history starts. Its result is taken as it lands.
        closesWithoutOpen += 1
        gross += Math.abs(net)
        settleReal(now, net, isolated, outside)
        replayed.fees += event.fee
        if (first) replayed.liquidation(now)
        if (outside) changedOutside(now)
        result = settleReplay(now, net, outside)
      } else {
        const parts = position.parts
        const size = sum(parts, (part) => part.size)
        const ends = event.flat ?? size - event.size < EPSILON
        const cut = ends ? 1 : size > 0 ? Math.min(1, event.size / size) : 0
        const direction = event.side === 'long' ? 1 : -1
        // Each part makes or loses on the move from its own fill price, which is how the venue arrives at the total.
        const made = parts.map((part) => (part.tokens > 0 ? cut * (part.tokens * event.price - part.size) * direction : 0))
        const rounding = event.pnl - sum(made, (move) => move)
        const whole = parts.every((part) => part.state === 'kept')

        let own = 0
        let before = 0
        let onGuess = 0
        share = 0
        parts.forEach((part, at) => {
          const weight = size > 0 ? part.size / size : 1 / parts.length
          const took = made[at] + (rounding - event.fee) * weight
          gross += Math.abs(took)
          if (part.guessed) guessedGross += Math.abs(took)
          if (part.state === 'kept') {
            own += took
            share += weight
            before += part.size
            if (part.guessed) onGuess += took
          } else if (part.state === 'refused') {
            difference.refused += took
          } else {
            difference.closedOut += took
          }
          part.made += took
          part.size *= 1 - cut
          part.tokens *= 1 - cut
          if (part.trade) {
            part.trade.result = cents(part.made)
            if (ends) {
              part.trade.fate = liquidated ? 'liquidated' : 'closed'
              part.trade.endedAt = now
            }
          }
        })
        // with nothing refused the replay takes the row as it is, so the two totals cannot drift apart by rounding
        if (whole) {
          own = net
          share = 1
        }
        notional = Math.max(0, notional - size * cut)
        kept = Math.max(0, kept - before * cut)
        if (position.isolated) {
          notionalAside = Math.max(0, notionalAside - size * cut)
          keptAside = Math.max(0, keptAside - before * cut)
        }
        if (ends) held.delete(event.position)
        if (held.size === 0) {
          notional = 0
          kept = 0
          notionalAside = 0
          keptAside = 0
        }

        settleReal(now, net, position.isolated, outside)
        if (share > 0) {
          replayed.fees += event.fee * share
          if (first) replayed.liquidation(now)
          if (outside) changedOutside(now)
          result = settleReplay(now, own, outside)
          // a capped loss is shared out like the loss it replaces
          offRecordNet += own !== 0 ? (onGuess * result) / own : 0
        } else {
          verdict = 'ignored'
        }
      }
    }
    settled()
    out.push({ event, verdict, share, result: cents(result) })
  }
  if (steps.length > 0) closeDaysBefore(Math.floor(last / DAY) + 1)

  const offRecordShare = gross > 0 ? guessedGross / gross : opened > 0 ? offRecordNotional / opened : 0
  return {
    events: out,
    days,
    real: real.totals(true),
    replayed: replayed.totals(true),
    refused,
    caveats: {
      refusedTradesNeverMade: true,
      sameExitAsRealPosition: true,
      stillOpen: held.size,
      closesWithoutOpen,
    },
    locks: book.locks(),
    notes: noted([
      { code: 'refused-never-made', count: refused.length },
      { code: 'position-slots', count: slotRefusals },
      { code: 'still-open', count: held.size },
      { code: 'closes-without-open', count: closesWithoutOpen },
      { code: 'opens-outside-window', count: carried },
      { code: 'collateral-rebuilt', count: judged },
      { code: 'collateral-off-record', count: offRecordFills, amount: cents(offRecord), share: offRecordShare },
      { code: 'collateral-unexplained', count: restated, amount: cents(unexplained) },
      { code: 'close-calls', count: closeCalls },
      { code: 'deposits-kept-out', count: depositsCut, amount: cents(keptOut) },
      { code: 'thinner-than-real', count: thinner },
      { code: 'winnings-given-back', count: giveBacks, amount: cents(givenBack) },
      { code: 'excess-moved-out', count: excessMoves, amount: cents(excessOut) },
      { code: 'liquidation-writes-off', count: writeOffs, amount: cents(writtenOff) },
      { code: 'losses-capped', count: caps, amount: cents(capped) },
    ]),
    account: {
      moves,
      deposited: cents(deposited),
      keptOut: cents(keptOut),
      offRecord: cents(offRecord),
      offRecordShare,
      offRecordNotional: opened > 0 ? offRecordNotional / opened : 0,
      offRecordNet: cents(offRecordNet),
      unexplained: cents(unexplained),
      givenBack: cents(givenBack),
      excessMovedOut: cents(excessOut),
      writtenOff: cents(writtenOff),
      liquidationLoss: cents(outsideLoss),
      difference: {
        refused: cents(difference.refused),
        closedOut: cents(difference.closedOut),
        funding: cents(difference.funding),
        capped: cents(capped),
      },
    },
  }
}

/** The fields of a row from perp-api.phoenix.trade/v1/trader/{wallet}/trades-history that the replay reads. */
export interface PhoenixFill {
  fillId: string
  /** Transaction. An order that walks the book gives several rows with one signature. */
  signature: string
  /** ISO 8601 UTC, whole seconds. */
  timestamp: string
  slot: number
  slotIndex: number
  eventIndex: number
  marketSymbol: string
  /** 0 is the cross-margin account. Above 0 is an isolated subaccount. */
  subaccountIndex: number
  /** Signed position in units of the asset. Positive is long. */
  baseLotsBefore: string
  baseLotsAfter: string
  /** Signed cost basis in dollars, opposite in sign to the position. */
  virtualQuoteLotsBefore: string
  virtualQuoteLotsAfter: string
  virtualQuoteLotsDelta: string
  price: string
  /** Before fees and funding. */
  realizedPnl: string
  /** The exchange fee only. A builder's fee is not in it. */
  fees: string
  liquidity: string
  /** `liquidation` marks a forced close. A stop that fires is an ordinary `market` fill. */
  tradeType: string
  /** Not read. `ExecuteStopLoss` is a fired stop, `LiquidateViaMarketOrder` a liquidation. */
  instructionType?: string
}

/**
 * A row from /v1/users/{wallet}/collateral-history (deposits and withdrawals, any subaccount) or from
 * /v1/trader/{wallet}/collateral-history (the main subaccount only, with transfers). Amounts are millionths of a dollar.
 */
export interface PhoenixCollateral {
  slot: number
  slotIndex: number
  eventIndex: number
  traderSubaccountIndex: number
  /** `deposit`, `withdrawal` or `transfer`. */
  eventType: string
  /** On a transfer, negative when the money leaves the main subaccount for an isolated one. */
  amount: number
  /** Cash in the one subaccount the event touched. */
  collateralAfter: number
  timestamp: string
}

/** A row from /v1/trader/{wallet}/funding-history: one market, one hour. */
export interface PhoenixFunding {
  timestamp: string
  symbol: string
  /** Negative when the wallet paid. */
  fundingPayment: string
}

/** A point from /v1/users/{wallet}/pnl?resolution=1d. Times are unix seconds, the figure runs from the account's start. */
export interface PhoenixDay {
  startTime: number
  endTime: number
  cumulativeFundingPayment: number
}

export interface PhoenixHistory {
  wallet?: string
  /** Any order, pages may overlap. */
  trades: PhoenixFill[]
  /** Rows of either collateral route, or both. The two share the main subaccount's deposits and withdrawals. */
  collateral: PhoenixCollateral[]
  /** True when `collateral` holds the trader route, so every move between the main and isolated subaccounts is on record. */
  transfers?: boolean
  /** Hourly funding, when it could be fetched whole. */
  funding?: PhoenixFunding[]
  /** Daily funding, used only when the hourly rows are missing. */
  daily?: PhoenixDay[]
  /** Set when the fetch stopped before the oldest fill: at the fill cap, or at the start of the window asked for. */
  stopped?: 'cap' | 'window' | null
  /** From the trader state, when it was fetched. */
  account?: { makerFeeMultiplier?: number; takerFeeMultiplier?: number; flags?: number }
}

/** What the rows say about the wallet before any rule is applied. */
export interface PhoenixRead {
  fills: number
  makerFills: number
  /** Markets where the wallet mostly rested orders for others to hit. */
  providerMarkets: string[]
  /** Fills of positions funded in the same slot they were opened, which is how a wallet app trades. */
  routedFills: number
  flips: number
  partialLiquidations: number
  /** Fills where the venue closed the position against a counterparty. */
  forcedReductions: number
  /** Positions already open at the first fetched fill. */
  carried: number
  funding: 'hourly' | 'daily' | 'none'
  fundingDays: number
  /** Unix seconds of the first and last fill. */
  first: number | null
  last: number | null
}

export interface PhoenixEvents {
  steps: AccountStep[]
  read: PhoenixRead
}

const MAKER_FILLS = 200
const MAKER_SHARE = 0.8
const PROVIDER_FILLS = 20
const OFF_RECORD_LIMIT = 0.2

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000)
const inSlotOrder = (a: { slot: number; slotIndex: number; eventIndex: number }, b: typeof a) =>
  a.slot - b.slot || a.slotIndex - b.slotIndex || a.eventIndex - b.eventIndex

/** Drops rows that pages repeat and puts the rest in the chain's own order. */
export function orderPhoenixFills<Row extends Pick<PhoenixFill, 'fillId' | 'slot' | 'slotIndex' | 'eventIndex'>>(rows: Row[]): Row[] {
  const seen = new Set<string>()
  const kept: Row[] = []
  for (const row of rows) {
    if (seen.has(row.fillId)) continue
    seen.add(row.fillId)
    kept.push(row)
  }
  return kept.sort(inSlotOrder)
}

/** Turns Phoenix fills, collateral events and funding into the steps `replayAccount` walks. */
export function fromPhoenixTrades(history: PhoenixHistory): PhoenixEvents {
  const fills = orderPhoenixFills(history.trades)
  const seenMoves = new Set<string>()
  const collateral = history.collateral
    .filter((row) => {
      const id = `${row.slot}:${row.slotIndex}:${row.eventIndex}`
      if (seenMoves.has(id)) return false
      seenMoves.add(id)
      return true
    })
    .sort(inSlotOrder)

  const first = fills.length > 0 ? seconds(fills[0].timestamp) : null
  const payments: FundingPayment[] = []
  let funding: PhoenixRead['funding'] = 'none'
  if (history.funding) {
    funding = 'hourly'
    for (const row of history.funding) {
      const amount = Number(row.fundingPayment)
      if (amount !== 0) payments.push({ time: seconds(row.timestamp), market: row.symbol, amount })
    }
  } else if (history.daily) {
    funding = 'daily'
    const points = [...history.daily].sort((a, b) => a.endTime - b.endTime)
    points.forEach((point, at) => {
      // the figure runs from the account's start, so a series that begins after the first fill has no baseline
      if (at === 0 && (history.stopped || (first !== null && point.startTime > first))) return
      const amount = point.cumulativeFundingPayment - (at > 0 ? points[at - 1].cumulativeFundingPayment : 0)
      if (amount !== 0) payments.push({ time: point.endTime, market: null, amount })
    })
  }
  payments.sort((a, b) => a.time - b.time)

  const steps: AccountStep[] = []
  const cycles = new Map<string, { id: string; routed: boolean }>()
  const liquidations = new Map<string, number>()
  const perMarket = new Map<string, { fills: number; maker: number }>()
  const fundedAt = new Map<number, number>()
  const read: PhoenixRead = {
    fills: fills.length,
    makerFills: 0,
    providerMarkets: [],
    routedFills: 0,
    flips: 0,
    partialLiquidations: 0,
    forcedReductions: 0,
    carried: 0,
    funding,
    fundingDays: funding === 'daily' ? payments.length : 0,
    first,
    last: fills.length > 0 ? seconds(fills[fills.length - 1].timestamp) : null,
  }
  let serial = 0
  let crossOnly = true
  const pots = history.transfers === true
  let paid = 0
  const fundingUntil = (time: number) => {
    // funding settles on the hour for a position held through it, so it goes ahead of a fill in the same second
    for (; paid < payments.length && payments[paid].time <= time; paid++) steps.push({ funding: payments[paid] })
  }

  let c = 0
  for (let f = 0; f < fills.length || c < collateral.length; ) {
    const row = fills[f]
    const money = collateral[c]
    if (money && (!row || inSlotOrder(money, row) <= 0)) {
      c += 1
      const time = seconds(money.timestamp)
      const after = money.collateralAfter / 1e6
      const main = money.traderSubaccountIndex === 0
      const kind = money.eventType === 'transfer' ? 'transfer' : money.eventType === 'deposit' ? 'deposit' : 'withdrawal'
      if (!main) crossOnly = false
      const move: MoneyMove = {
        time,
        kind,
        // the venue signs a transfer from the main subaccount's side, the engine from the isolated side
        amount: kind === 'transfer' ? -money.amount / 1e6 : money.amount / 1e6,
        signature: `collateral:${money.slot}:${money.slotIndex}:${money.eventIndex}`,
      }
      if (kind === 'transfer' && !pots) continue
      // A withdrawal row often says zero is left when it is not (624 of 2,739 in the sample checked), so a zero there
      // states nothing. Deposits and transfers state the subaccount's cash and are taken at their word.
      const stated = !(kind === 'withdrawal' && money.collateralAfter === 0)
      if (!main) {
        move.isolated = pots
        move.atLeast = after
      } else if (stated) {
        if (pots) move.mainAfter = after
        // with one subaccount, its cash is the whole account's
        else if (crossOnly) move.balanceAfter = Math.max(0, after)
        else move.atLeast = after
      }
      if (kind === 'deposit' && !main) fundedAt.set(money.traderSubaccountIndex, money.slot)
      fundingUntil(time)
      steps.push({ move })
      continue
    }

    f += 1
    const time = seconds(row.timestamp)
    const sub = row.subaccountIndex
    const key = `${sub}:${row.marketSymbol}`
    const before = Number(row.baseLotsBefore)
    const after = Number(row.baseLotsAfter)
    const costBefore = Math.abs(Number(row.virtualQuoteLotsBefore))
    const costAfter = Math.abs(Number(row.virtualQuoteLotsAfter))
    const costDelta = Math.abs(Number(row.virtualQuoteLotsDelta))
    const price = Number(row.price)
    const fee = Number(row.fees)
    const maker = row.liquidity === 'maker'
    const liquidation = row.tradeType === 'liquidation'
    if (sub > 0) crossOnly = false
    fundingUntil(time)

    const market = perMarket.get(row.marketSymbol) ?? { fills: 0, maker: 0 }
    perMarket.set(row.marketSymbol, market)
    market.fills += 1
    if (maker) {
      market.maker += 1
      read.makerFills += 1
    }
    if (row.tradeType === 'adl') read.forcedReductions += 1
    // one liquidation can fill in several rows, and only the last says whether anything was left open
    if (liquidation) liquidations.set(`${row.signature}|${key}`, after)

    const begin = () => {
      const cycle = { id: `${key}:${serial++}`, routed: sub > 0 && fundedAt.get(sub) === row.slot }
      cycles.set(key, cycle)
      return cycle
    }
    const common = { time, market: row.marketSymbol, collateral: 0, price, order: row.signature, account: sub, maker, isolated: pots && sub > 0 }

    let cycle = cycles.get(key)
    if (!cycle && before !== 0) {
      // the fetched history starts inside this position, and the row still gives what it cost
      cycle = begin()
      cycle.routed = false
      read.carried += 1
      steps.push({
        fill: {
          ...common,
          action: 'increase',
          position: cycle.id,
          side: before > 0 ? 'long' : 'short',
          size: costBefore,
          price: costBefore / Math.abs(before),
          pnl: 0,
          fee: 0,
          signature: `${row.fillId}:carried`,
          order: undefined,
          maker: false,
          carried: true,
        },
      })
    }

    const flip = before * after < 0
    const closing = flip || Math.abs(after) < Math.abs(before)
    const opening = flip || Math.abs(after) > Math.abs(before)
    // a flip closes one position and opens the other in a single row, so the fee is shared by notional
    const closed = flip ? costBefore : closing ? costDelta : 0
    const added = flip ? costAfter : opening ? costDelta : 0
    const both = closed + added
    if (flip) read.flips += 1
    let routed = cycle?.routed ?? false

    if (cycle && (closing || !opening)) {
      const flat = flip || after === 0
      steps.push({
        fill: {
          ...common,
          action: liquidation ? 'liquidation' : 'decrease',
          position: cycle.id,
          side: before > 0 ? 'long' : 'short',
          size: closed,
          pnl: Number(row.realizedPnl),
          fee: both > 0 ? (fee * closed) / both : fee,
          signature: flip ? `${row.fillId}:close` : row.fillId,
          flat,
          ...(row.tradeType === 'adl' ? { forced: true } : {}),
        },
      })
      if (flat) {
        cycles.delete(key)
        cycle = undefined
      }
    }

    if (opening) {
      cycle ??= begin()
      routed ||= cycle.routed
      steps.push({
        fill: {
          ...common,
          action: 'increase',
          position: cycle.id,
          side: after > 0 ? 'long' : 'short',
          size: added,
          pnl: 0,
          fee: both > 0 ? (fee * added) / both : fee,
          signature: flip ? `${row.fillId}:open` : row.fillId,
        },
      })
    }
    if (routed) read.routedFills += 1
  }
  fundingUntil(Infinity)
  for (const left of liquidations.values()) if (left !== 0) read.partialLiquidations += 1

  for (const [symbol, market] of perMarket) {
    if (market.fills >= PROVIDER_FILLS && market.maker >= market.fills * MAKER_SHARE) read.providerMarkets.push(symbol)
  }
  read.providerMarkets.sort()
  return { steps, read }
}

export type Decline =
  | { reason: 'empty' }
  /** The address is not a key anyone holds, so it is a vault or another program's account. */
  | { reason: 'program-owned' }
  /** `structural` when the venue's own flags say so, otherwise by the share of resting fills. */
  | { reason: 'market-maker'; fills: number; makerShare: number; structural: boolean }
  /** More fills than were fetched, so the oldest part of the history is missing. */
  | { reason: 'too-many-fills'; fills: number }
  /** Too much of what the wallet made or lost came from positions opened on value the public record does not show. */
  | { reason: 'collateral-off-record'; share: number; amount: number }

export type PhoenixOutcome =
  | { declined: Decline; replay: null; read: PhoenixRead | null }
  | { declined: null; replay: Replay; read: PhoenixRead }

/** The reasons not to replay that can be seen without walking the history. */
export function examinePhoenix(history: PhoenixHistory): Decline | null {
  if (history.wallet !== undefined && isOnCurve(history.wallet) === false) return { reason: 'program-owned' }
  const fills = orderPhoenixFills(history.trades)
  if (fills.length === 0) return { reason: 'empty' }
  const makerShare = fills.filter((row) => row.liquidity === 'maker').length / fills.length
  const { makerFeeMultiplier, takerFeeMultiplier, flags } = history.account ?? {}
  // a fee multiplier of zero and the hot capability are only given to accounts that quote for the venue
  const structural = makerFeeMultiplier === 0 || takerFeeMultiplier === 0 || ((flags ?? 0) & 1) === 1
  if (structural || (fills.length >= MAKER_FILLS && makerShare >= MAKER_SHARE)) {
    return { reason: 'market-maker', fills: fills.length, makerShare, structural }
  }
  if (history.stopped === 'cap') return { reason: 'too-many-fills', fills: fills.length }
  return null
}

/** Replays a Phoenix wallet, or says why its history cannot carry a replay. */
export function replayPhoenix(history: PhoenixHistory, rules: ReplayRules): PhoenixOutcome {
  checked(rules)
  const declined = examinePhoenix(history)
  if (declined) return { declined, replay: null, read: null }
  const { steps, read } = fromPhoenixTrades(history)
  const result = replayAccount(steps, rules)
  const account = result.account!
  if (account.offRecordShare > OFF_RECORD_LIMIT) {
    return { declined: { reason: 'collateral-off-record', share: account.offRecordShare, amount: account.offRecord }, replay: null, read }
  }
  result.notes.push(
    ...noted([
      { code: 'builder-fees-not-included', count: read.routedFills },
      { code: 'funding-by-day', count: read.fundingDays },
      { code: 'funding-missing', count: read.funding === 'none' ? 1 : 0 },
      { code: 'maker-fills', count: read.makerFills },
      { code: 'liquidity-provider-markets', count: read.providerMarkets.length, markets: read.providerMarkets },
      { code: 'partial-liquidations', count: read.partialLiquidations },
      { code: 'forced-reductions', count: read.forcedReductions },
    ]),
  )
  return { declined: null, replay: result, read }
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const FIELD = 2n ** 255n - 19n

function power(base: bigint, exponent: bigint): bigint {
  let result = 1n
  let square = base % FIELD
  for (let left = exponent; left > 0n; left >>= 1n) {
    if (left & 1n) result = (result * square) % FIELD
    square = (square * square) % FIELD
  }
  return result
}

const CURVE_D = ((FIELD - 121665n) * power(121666n, FIELD - 2n)) % FIELD

/**
 * Whether a Solana address is a point on the ed25519 curve. A wallet's is. A program-derived address never is,
 * which is how a vault or another program's account is told from a person's key. Null when the text is not an address.
 */
export function isOnCurve(address: string): boolean | null {
  let value = 0n
  for (const char of address) {
    const digit = BASE58.indexOf(char)
    if (digit < 0) return null
    value = value * 58n + BigInt(digit)
  }
  let zeros = 0
  while (zeros < address.length && address[zeros] === '1') zeros += 1
  let length = zeros
  for (let rest = value; rest > 0n; rest >>= 8n) length += 1
  if (length !== 32) return null

  // the key is the y coordinate, least significant byte first, with the sign of x in the top bit
  let y = 0n
  for (let at = 0n; at < 32n; at++) y |= ((value >> (8n * (31n - at))) & 0xffn) << (8n * at)
  y = (y & ((1n << 255n) - 1n)) % FIELD
  const u = (y * y + FIELD - 1n) % FIELD
  const v = (CURVE_D * y * y + 1n) % FIELD
  // x squared is u / v, and the point exists when that has a square root
  const ratio = (u * power(v, FIELD - 2n)) % FIELD
  return ratio === 0n || power(ratio, (FIELD - 1n) / 2n) === 1n
}
