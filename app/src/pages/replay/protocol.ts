import type { Refusal, ReplayCaveats, ReplayRules, Totals } from 'brake-sdk/replay'

export type { Refusal, ReplayRules, Totals }

export const DAY = 86_400

/** Jupiter's answer is read up to this size. The largest history seen so far is 27 MB. */
export const MAX_BYTES = 48 * 1_048_576

/** How long the request may stay silent before it is given up on. */
export const QUIET_SECONDS = 30

/** What the page asks of the worker. A newer question replaces the one before it. */
export type Ask = { kind: 'load'; id: number; wallet: string; rules: ReplayRules } | { kind: 'stop' }

export type Fault =
  | { kind: 'empty' }
  | { kind: 'too-large'; bytes: number | null; fills: number | null }
  | { kind: 'silent' }
  | { kind: 'limited'; retryAfter: number | null }
  | { kind: 'status'; status: number }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' }

export type Tell =
  | { kind: 'asking'; id: number }
  | { kind: 'receiving'; id: number; received: number; total: number | null }
  | { kind: 'replaying'; id: number; fills: number }
  | { kind: 'done'; id: number; outcome: Outcome }
  | { kind: 'failed'; id: number; fault: Fault }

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
  collateral: number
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
  days: Days
  /** Spans of lock, as unix seconds, merged where they run into each other. */
  locks: [number, number][]
  refused: RefusedRow[]
}
