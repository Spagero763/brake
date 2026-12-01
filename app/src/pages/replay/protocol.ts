import type { Caveat, Decline, Refusal, ReplayCaveats, ReplayRules, Totals } from 'brake-sdk/replay'

export type { Caveat, Decline, Refusal, ReplayRules, Totals }

export type Venue = 'phoenix' | 'jupiter'

/** How a venue is named in a sentence. */
export const VENUE_NAME: Record<Venue, string> = { phoenix: 'Phoenix', jupiter: 'Jupiter Perps' }

/** Whether a venue has history for the wallet. Null when it could not be asked. */
export type Found = Record<Venue, boolean | null>

export const DAY = 86_400

/** Jupiter's answer is read up to this size. The largest history seen so far is 27 MB. */
export const MAX_BYTES = 48 * 1_048_576

/** How long the request may stay silent before it is given up on. */
export const QUIET_SECONDS = 30

/** What the page asks of the worker. A newer question replaces the one before it. */
/** With no venue named the worker looks at both, and Phoenix leads where a wallet has traded on both. */
export type Ask = { kind: 'load'; id: number; wallet: string; rules: ReplayRules; venue?: Venue } | { kind: 'stop' }

export type Fault =
  | { kind: 'empty' }
  | { kind: 'too-large'; bytes: number | null; fills: number | null }
  | { kind: 'silent' }
  | { kind: 'limited'; retryAfter: number | null }
  | { kind: 'status'; status: number }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' }

/** Phoenix is read in pages, a second apart: fills, the cash record, funding, then the account's own state. */
export type Part = 'trades' | 'collateral' | 'funding' | 'account'

export type Tell =
  | { kind: 'looking'; id: number }
  | { kind: 'asking'; id: number; venue: Venue }
  | { kind: 'receiving'; id: number; received: number; total: number | null }
  | { kind: 'paging'; id: number; part: Part; requests: number; rows: number }
  | { kind: 'pausing'; id: number; seconds: number }
  | { kind: 'replaying'; id: number; venue: Venue; fills: number }
  | { kind: 'done'; id: number; outcome: Outcome }
  | { kind: 'declined'; id: number; venue: Venue; decline: Decline; found: Found }
  | { kind: 'failed'; id: number; venue: Venue | null; fault: Fault }

/** Where the account stood at the end of each UTC day, and what was let through or refused on it. */
export interface Days {
  /** Unix seconds at the start of the first day. */
  start: number
  count: number
  lost: Float64Array
  atRisk: Float64Array
  realLost: Float64Array
  realAtRisk: Float64Array
  made: Uint32Array
  byLimit: Uint32Array
  byLock: Uint32Array
  byLeverage: Uint32Array
  liquidations: Uint32Array
  realLiquidations: Uint32Array
}

export interface RefusedRow {
  time: number
  market: string
  side: 'long' | 'short'
  size: number
  /** Paid in with the trade. Zero on Phoenix, where margin sits on the account. */
  collateral: number
  /** On Phoenix: what the account would have had to hold to carry the order. */
  needed?: number
  reason: Refusal
  room: number
  lockedUntil: number | null
  fate: 'closed' | 'liquidated' | 'open'
  endedAt: number | null
  result: number
  signature: string
}

/** One wallet's history under one set of rules, cut down to what the page draws. */
export interface Outcome {
  wallet: string
  venue: Venue
  /** Where else the wallet has history, for the switch. */
  found: Found
  rules: ReplayRules
  fills: number
  first: number
  last: number
  real: Totals
  replayed: Totals
  refusedBy: Record<Refusal, number>
  /** Top-ups of positions the replay never opened. They are neither made nor refused. */
  leftOut: number
  caveats: ReplayCaveats
  /** What the figures rest on or leave out, as the engine counted it. Filled on Phoenix. */
  notes: Caveat[]
  /** Refused orders that went on to make money in the real account, and those that went on to lose. */
  refusedWon: number
  refusedLost: number
  /** Phoenix only: deposits the limit kept out of the venue, in dollars. */
  keptOut: number | null
  days: Days
  /** Spans of lock, as unix seconds, merged where they run into each other. */
  locks: [number, number][]
  refused: RefusedRow[]
}
