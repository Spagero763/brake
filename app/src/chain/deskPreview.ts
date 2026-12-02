import { BORNE_UNKNOWN, LEVERAGE_ONE, SHARE_ONE } from 'brake-sdk'
import { toUnits } from '@/lib/format'
import { reason, type Reason, type ReasonName } from '@/lib/reasons'
import { INITIAL_MARGIN, TAKER_FEE, coinsOf, fillFor, holding, liquidationBand, result, type Band, type Exchange, type Holding } from './phoenix'
import type { Desk, Snapshot } from './snapshot'

const bigMin = (a: bigint, b: bigint) => (a < b ? a : b)

/** The vault's position in the desk's market, if it has one. */
export function heldOn(snapshot: Snapshot, exchange: Exchange): Holding | null {
  const position = snapshot.desk?.trader?.positions.find((p) => p.asset === exchange.market.asset)
  return position ? holding(exchange.market, position) : null
}

/** What the open positions cost to enter, which is what the program holds against the book. */
const enteredAt = (desk: Desk): bigint => (desk.trader?.positions ?? []).reduce((sum, p) => sum + (p.quote < 0n ? -p.quote : p.quote), 0n)

const times = (entered: bigint, book: bigint): number | null => (entered === 0n ? null : book > 0n ? Number(entered) / Number(book) : Infinity)

const overCap = (entered: bigint, book: bigint, capBps: number): boolean => entered * BigInt(LEVERAGE_ONE) > book * BigInt(capBps)

/**
 * The book after one of the account's own results, as the program moves it. A loss the book
 * cannot hold is carried as borne by something else, and a gain repays that before it is the vault's.
 */
function booked(book: bigint, borne: bigint, result: bigint): { book: bigint; borne: bigint } {
  if (result >= 0n) {
    const repaid = bigMin(result, borne)
    return { book: book + result - repaid, borne: borne === BORNE_UNKNOWN ? borne : borne - repaid }
  }
  const over = -result > book ? -result - book : 0n
  return { book: book + result + over, borne: borne === BORNE_UNKNOWN ? borne : borne + over }
}

export interface MovePreview {
  /** What it would add to the money at risk: the amount, and any gains at Phoenix that it brings under the limit with it. */
  uses: bigint
  room: bigint
  /** How much of the amount the limit has room for. */
  fits: bigint
  /** Entry cost of what is open over the book once this is in it. Null with nothing open. */
  leverage: number | null
  cap: number
  refusal: Reason | null
  /** How much less the vault can spare than was asked for. */
  short: bigint
}

/** The checks the program runs on money going to Phoenix, in the program's order. */
export function previewMove(snapshot: Snapshot, amount: bigint): MovePreview | null {
  const { vault, view, desk, balance } = snapshot
  if (!vault || !view || !desk) return null
  const spare = balance > vault.funded.owed ? balance - vault.funded.owed : 0n

  let refused: ReasonName | null = null
  if (amount === 0n) refused = 'ZeroAmount'
  else if (vault.pending.kind !== 'none') refused = 'RequestPending'
  else if (view.locked) refused = 'Locked'
  else if (amount > view.room) refused = 'OverLimit'
  else if (!desk.view.activated) refused = 'PhoenixFrozen'
  else if (amount <= balance && amount > spare) refused = 'ShareReserved'
  else if (vault.phoenix.borne > 0n) refused = 'PhoenixOverdrawn'
  else if (desk.view.winnings > view.room - amount) refused = 'PhoenixExcess'

  return {
    uses: amount + desk.view.winnings,
    room: view.room,
    fits: bigMin(amount, view.room),
    leverage: times(enteredAt(desk), desk.view.book + amount),
    cap: view.rules.maxLeverageBps / LEVERAGE_ONE,
    refusal: refused ? reason(refused) : null,
    short: amount > spare ? amount - spare : 0n,
  }
}

export interface HomePreview {
  /** What the program counts as coming back: never more than its own book. */
  counted: bigint
  /** Room it gives back. Money coming home pays down what was put in before it counts as a gain. */
  frees: bigint
  /** What the second key would be owed out of it, at the share in force. */
  share: bigint
  /** Entry cost of what stays open over what is left of the book. Null with nothing open. */
  leverage: number | null
  cap: number
  /** What the Phoenix account would still hold. */
  left: bigint
  /** The one rule a withdrawal reads: it may not leave what is open over the leverage cap. */
  refusal: Reason | null
  /** How much less the Phoenix account holds than was asked for. */
  short: bigint
  /** What Phoenix itself lets out while a position is open: the account's worth less its initial margin. Null with nothing open. */
  withdrawable: bigint | null
  /** Phoenix's own margin would turn it down, before the program looks at the cap. */
  venue: boolean
}

/** Money coming back from Phoenix, as the program would book it. It reads no lock and no loss limit. */
export function previewHome(snapshot: Snapshot, exchange: Exchange, amount: bigint): HomePreview | null {
  const { vault, view, desk } = snapshot
  if (!vault || !view || !desk?.trader) return null
  const held = heldOn(snapshot, exchange)
  const price = exchange.status.sol
  const worth = held ? Number(desk.trader.collateral) / 1e6 + result(held, price) - held.coins * price * INITIAL_MARGIN : null
  const withdrawable = worth === null ? null : toUnits(Math.max(0, worth))
  const there = desk.trader.collateral > 0n ? desk.trader.collateral : 0n
  const counted = bigMin(amount, desk.view.book)
  const book = desk.view.book - counted
  // what a write-off left gives way last, and only as far as the account can no longer hold it
  const stays = there > amount + book ? there - amount - book : 0n
  const released = desk.view.held > stays ? desk.view.held - stays : 0n
  const above = vault.funded.banked + counted - vault.funded.high
  const entered = enteredAt(desk)

  return {
    counted,
    frees: bigMin(counted, desk.view.reserved) + released,
    share: above > 0n ? (above * BigInt(vault.funded.shareBps)) / BigInt(SHARE_ONE) : 0n,
    leverage: times(entered, book),
    cap: view.rules.maxLeverageBps / LEVERAGE_ONE,
    left: there > amount ? there - amount : 0n,
    // with the book empty, what is left is booked lost already and taking it only lowers what is exposed
    refusal: desk.view.book > 0n && overCap(entered, book, view.rules.maxLeverageBps) ? reason('OverLeverage') : null,
    short: amount > there ? amount - there : 0n,
    withdrawable,
    venue: withdrawable !== null && amount <= there && amount > withdrawable,
  }
}

export interface OrderPreview {
  /** It only shrinks the position, so it goes as a way out: no lock and no limit is read for it. */
  reduce: boolean
  /** The price the maker's quotes would fill it at. */
  price: number
  notional: bigint
  fee: bigint
  /** Gains at Phoenix that an order adding risk brings under the limit, and so takes from the room. */
  uses: bigint
  /** Entry cost of what would be open afterwards. */
  entered: bigint
  /** Infinite with something open and nothing in the book. Null with nothing open. */
  leverage: number | null
  cap: number
  /** Where Phoenix would liquidate what is left open. */
  band: Band | null
  refusal: Reason | null
  /** Phoenix's own margin would turn it down before the program judged it. */
  venue: boolean
  /** Larger than everything the maker quotes on that side. */
  thin: boolean
}

/**
 * A market order as the program would judge it once Phoenix has filled it: what would be open,
 * what backs it, and the rule it would break. The fill is read off the maker's quotes.
 */
export function previewOrder(snapshot: Snapshot, exchange: Exchange, sell: boolean, lots: bigint): OrderPreview | null {
  const { vault, view, desk } = snapshot
  if (!vault || !view || !desk?.trader || lots === 0n) return null
  const { market, status } = exchange
  const held = heldOn(snapshot, exchange)
  const fill = fillFor(status, sell, lots)
  const coins = coinsOf(market, lots)
  const notional = toUnits(coins * fill.price)
  const fee = toUnits(coins * fill.price * TAKER_FEE)

  const opposes = held !== null && held.long === sell
  const closed = opposes ? bigMin(lots, held.lots) : 0n
  const realised = held && opposes ? toUnits((held.long ? 1 : -1) * coinsOf(market, closed) * (fill.price - held.entry)) : 0n
  const reduce = opposes && lots <= held.lots

  // what is open afterwards: the rest of the old position, the old and the new together, or the new one past a flip
  let after: Holding | null
  if (reduce) {
    const left = held.lots - lots
    after = left === 0n ? null : { ...held, lots: left, coins: coinsOf(market, left), cost: (held.cost * left) / held.lots }
  } else if (opposes) {
    const over = lots - held.lots
    after = { long: !sell, lots: over, coins: coinsOf(market, over), entry: fill.price, cost: toUnits(coinsOf(market, over) * fill.price) }
  } else {
    const total = (held?.lots ?? 0n) + lots
    const cost = (held?.cost ?? 0n) + notional
    after = { long: !sell, lots: total, coins: coinsOf(market, total), entry: Number(cost) / 1e6 / coinsOf(market, total), cost }
  }

  const moved = realised - fee
  const { book, borne } = booked(desk.view.book, vault.phoenix.borne, moved)
  const collateral = Number(desk.trader.collateral + moved) / 1e6
  const entered = after?.cost ?? 0n
  const extra = book > desk.view.reserved ? book - desk.view.reserved : 0n

  let refused: ReasonName | null = null
  if (!reduce) {
    if (vault.pending.kind !== 'none') refused = 'RequestPending'
    else if (view.locked) refused = 'Locked'
    else if (borne > 0n) refused = 'PhoenixOverdrawn'
    else if (extra > view.room) refused = 'PhoenixExcess'
    else if (overCap(entered, book, view.rules.maxLeverageBps)) refused = 'OverLeverage'
  }

  return {
    reduce,
    price: fill.price,
    notional,
    fee,
    uses: reduce ? 0n : extra,
    entered,
    leverage: times(entered, book),
    cap: view.rules.maxLeverageBps / LEVERAGE_ONE,
    band: after ? liquidationBand(after, collateral) : null,
    refusal: refused ? reason(refused) : null,
    venue: !reduce && (refused === null || refused === 'OverLeverage') && Number(entered) * INITIAL_MARGIN > collateral * 1e6,
    thin: !fill.whole,
  }
}
