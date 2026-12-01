import type { Refusal, Totals } from 'brake-sdk/replay'

/** Where the books stood, in dollars. */
export interface Books {
  lost: number
  atRisk: number
}

/**
 * One thing that happened in the week as the replay judged it: an order (all
 * its fills together), or money going into or out of the venue account.
 */
export interface WeekFill {
  /** Unix seconds. */
  time: number
  action: 'increase' | 'decrease' | 'liquidation' | 'deposit' | 'withdrawal'
  /** Empty for a deposit or a withdrawal. */
  market: string
  side: 'long' | 'short'
  /** Notional of an order, or the dollars of a deposit or withdrawal. */
  size: number
  /**
   * The money the step is about. Put into a position where margin sits on the position. Where it sits on the
   * account: what moved into the venue for an order or deposit let through (zero when what is inside already
   * carries it), and for a refusal what the account would have had to hold.
   */
  collateral: number
  verdict: 'allowed' | Refusal
  /** The books just before, where they do not follow from `after`. */
  before?: Books
  after: Books
  signature: string
  /** What a close or a liquidation made or lost in the replay, after fees, where the venue reports it by fill. */
  result?: number
  /** Set on a refused order: room under the limit at that moment, and what the real trade went on to do. */
  refused?: {
    room: number
    lockedUntil: number | null
    fate: 'closed' | 'liquidated' | 'open'
    result: number
  }
}

export interface Week {
  /** When the history was read from the venue. */
  readAt: string
  wallet: string
  limit: number
  /** Unix seconds, midnight UTC. */
  start: number
  /** The books as the day before the week ended. */
  open: Books
  fills: WeekFill[]
  /** Spans of lock inside the week. */
  locks: [number, number][]
  /** Losses still counted when the week ends: under the limit, and as it really went. */
  close: { lost: number; realLost: number }
  /** Fills of positions the replay never held. They are neither made nor refused. */
  leftOut: number
  /** Over the whole history under this limit: orders refused, and how many of those went on to gain. */
  whole: { refused: number; won: number }
}

/** One wallet's whole history, cut down to what the case study draws. Nothing in it is particular to a venue. */
export interface Study {
  /** When the history was read from the venue. */
  readAt: string
  wallet: string
  limit: number
  /** Unix seconds of the first and the last fill. */
  first: number
  last: number
  /** Opening orders, oldest first: time, dollars (put into the position, or the order's size where margin sits on the account), and how the replay judged it (0 let through, 1 over the limit, 2 locked, 3 over the leverage cap, 4 left out). */
  opens: [number, number, number][]
  /** Liquidations, oldest first: time, 1 if the wallet opened again within the hour, 1 if the replay still held the position. */
  liquidations: [number, number, number][]
  /** Losses counted in the window at the end of each UTC day: as it really went, and under the limit. */
  days: { start: number; realLost: number[]; lost: number[] }
  real: Totals
  replayed: Totals
  refusedBy: Record<Refusal, number>
  /** Refused trades that went on to gain in reality, and what they gained in all. */
  refusedGains: { count: number; total: number }
  /** Deposits where margin sits on the account: what the trader paid in, and how much of it the limit kept out of the venue. */
  deposits?: { paid: number; keptOut: number }
}
