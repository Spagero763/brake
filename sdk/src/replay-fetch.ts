import { isOnCurve, orderPhoenixFills } from './replay'
import type { PhoenixCollateral, PhoenixDay, PhoenixFill, PhoenixFunding, PhoenixHistory } from './replay'

export const PHOENIX_API = 'https://perp-api.phoenix.trade'
export const JUPITER_TRADES = 'https://perps-api.jup.ag/v1/trades'

const PAGE = 1_000
const YEAR = 365 * 86_400

export type FetchFault =
  | { kind: 'invalid-wallet' }
  /** Still refused after every retry. `retryAfter` is the venue's last word, in seconds. */
  | { kind: 'limited'; retryAfter: number | null }
  | { kind: 'status'; status: number }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' }

export class FetchFailed extends Error {
  readonly fault: FetchFault
  constructor(fault: FetchFault) {
    super(fault.kind)
    this.fault = fault
  }
}

export type FetchProgress =
  | { step: 'trades' | 'collateral' | 'funding' | 'account'; requests: number; rows: number }
  /** The venue asked for a pause. */
  | { step: 'waiting'; requests: number; seconds: number }

export interface FetchOptions {
  /** Defaults to the global one. */
  fetch?: typeof fetch
  signal?: AbortSignal
  onProgress?: (progress: FetchProgress) => void
  /** Stop after this many fills. A wallet with more is not a person trading by hand. */
  maxFills?: number
  /** Leave out fills older than this, in unix seconds. Positions open at that moment are carried in at cost. */
  since?: number
  /** Hourly funding rows to take before falling back to the daily series. */
  maxFundingRows?: number
  /** Milliseconds between two requests to the same host. The venue starts refusing a little above one a second. */
  gapMs?: number
  /** How often one request is tried again after a 429. */
  retries?: number
  /** Longest pause a 429 may ask for, in seconds. */
  maxWaitSeconds?: number
  /** For tests. */
  sleep?: (ms: number) => Promise<void>
}

interface Page<Row> {
  data?: Row[]
  events?: Row[]
  nextCursor?: string | null
  hasMore?: boolean
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

/** One host, one request at a time, spaced out, and patient with a 429. */
class Line {
  requests = 0
  private last = -Infinity
  private readonly call: typeof fetch
  private readonly gap: number
  private readonly retries: number
  private readonly longest: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly options: FetchOptions

  constructor(options: FetchOptions) {
    this.options = options
    this.call = options.fetch ?? ((input, init) => fetch(input, init))
    this.gap = options.gapMs ?? 1_000
    this.retries = options.retries ?? 3
    this.longest = options.maxWaitSeconds ?? 30
    this.sleep = options.sleep ?? ((ms) => pause(ms, options.signal))
  }

  async get(url: string): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const wait = this.last + this.gap - Date.now()
      if (wait > 0) await this.sleep(wait)
      this.last = Date.now()
      this.requests += 1

      let response: Response
      try {
        response = await this.call(url, { signal: this.options.signal })
      } catch (error) {
        if (this.options.signal?.aborted) throw error
        throw new FetchFailed({ kind: 'unreachable' })
      }
      if (response.status === 429) {
        const asked = Number(response.headers.get('retry-after'))
        const seconds = Number.isFinite(asked) && asked > 0 ? asked : null
        if (attempt >= this.retries || (seconds ?? 0) > this.longest) throw new FetchFailed({ kind: 'limited', retryAfter: seconds })
        // without a figure from the venue, each try waits twice as long as the one before
        const pauseFor = seconds ?? 2 ** (attempt + 1)
        this.options.onProgress?.({ step: 'waiting', requests: this.requests, seconds: pauseFor })
        await this.sleep(pauseFor * 1_000)
        continue
      }
      if (response.status === 400) throw new FetchFailed({ kind: 'invalid-wallet' })
      if (!response.ok) throw new FetchFailed({ kind: 'status', status: response.status })
      try {
        return await response.json()
      } catch {
        throw new FetchFailed({ kind: 'unreadable' })
      }
    }
  }
}

function rowsOf<Row>(answer: unknown): { rows: Row[]; next: string | null } {
  const page = answer as Page<Row> | null
  const rows = page?.data ?? page?.events
  if (!Array.isArray(rows)) throw new FetchFailed({ kind: 'unreadable' })
  // the only sign that a history is complete is `hasMore` being false
  return { rows, next: page?.hasMore && page.nextCursor ? page.nextCursor : null }
}

/** Follows a listing page by page. `take` may return false to stop early. Resolves true when the last page was read. */
async function follow<Row>(line: Line, url: string, cursorName: string, take: (rows: Row[]) => boolean | void): Promise<boolean> {
  let cursor: string | null = null
  for (;;) {
    const answer = await line.get(cursor ? `${url}&${cursorName}=${encodeURIComponent(cursor)}` : url)
    const page: { rows: Row[]; next: string | null } = rowsOf<Row>(answer)
    const enough = take(page.rows) === false
    if (!page.next) return true
    if (enough) return false
    cursor = page.next
  }
}

const at = (row: { timestamp: string }) => Date.parse(row.timestamp) / 1_000

/**
 * Everything the replay needs for one Phoenix wallet, from the venue's public endpoints. An ordinary wallet is five
 * requests: fills, the two collateral routes, funding and the trader state.
 */
export async function fetchPhoenixHistory(wallet: string, options: FetchOptions = {}): Promise<PhoenixHistory> {
  if (isOnCurve(wallet) === null) throw new FetchFailed({ kind: 'invalid-wallet' })
  const line = new Line(options)
  const maxFills = options.maxFills ?? 20_000
  const maxFunding = options.maxFundingRows ?? 10_000
  const since = options.since
  const tell = (step: 'trades' | 'collateral' | 'funding' | 'account', rows: number) =>
    options.onProgress?.({ step, requests: line.requests, rows })
  const history: PhoenixHistory = { wallet, trades: [], collateral: [], stopped: null }

  let trades: PhoenixFill[] = []
  const reachedStart = await follow<PhoenixFill>(line, `${PHOENIX_API}/v1/trader/${wallet}/trades-history?limit=${PAGE}`, 'cursor', (rows) => {
    // pages are newest first, and a wallet that trades while it is being read can repeat a row
    trades = orderPhoenixFills([...trades, ...rows])
    tell('trades', trades.length)
    if (since !== undefined && trades.length > 0 && at(trades[0]) < since) return false
    return trades.length < maxFills
  })
  if (since !== undefined && trades.length > 0 && at(trades[0]) < since) {
    trades = trades.filter((row) => at(row) >= since)
    history.stopped = 'window'
  } else if (!reachedStart) {
    history.stopped = 'cap'
  }
  history.trades = trades

  // The users route has deposits and withdrawals for every subaccount. The trader route has the main subaccount
  // only and adds the transfers to and from isolated ones. They share rows, which are told apart by where they sit in the chain.
  const seen = new Set<string>()
  const collect = (rows: PhoenixCollateral[]) => {
    for (const row of rows) {
      const id = `${row.slot}:${row.slotIndex}:${row.eventIndex}`
      if (seen.has(id)) continue
      seen.add(id)
      history.collateral.push(row)
    }
    tell('collateral', history.collateral.length)
  }
  await follow<PhoenixCollateral>(line, `${PHOENIX_API}/v1/users/${wallet}/collateral-history?limit=${PAGE}`, 'nextCursor', collect)
  await follow<PhoenixCollateral>(line, `${PHOENIX_API}/v1/trader/${wallet}/collateral-history?limit=${PAGE}&pdaIndex=0`, 'nextCursor', collect)
  history.transfers = true
  if (since !== undefined) history.collateral = history.collateral.filter((row) => at(row) >= since)
  if (trades.length === 0) return history

  const funding: PhoenixFunding[] = []
  const whole = await follow<PhoenixFunding>(line, `${PHOENIX_API}/v1/trader/${wallet}/funding-history?limit=${PAGE}`, 'cursor', (rows) => {
    funding.push(...rows)
    tell('funding', funding.length)
    return funding.length < maxFunding
  })
  const first = Math.floor(at(trades[0]))
  if (whole) {
    history.funding = since === undefined ? funding : funding.filter((row) => at(row) >= first)
  } else {
    // too many hours to read one by one: the daily totals cover the same ground in one request a year
    const daily: PhoenixDay[] = []
    const now = Math.floor(Date.now() / 1_000)
    for (let from = first - 86_400; from < now; from += YEAR) {
      const to = Math.min(now, from + YEAR)
      const url = `${PHOENIX_API}/v1/users/${wallet}/pnl?resolution=1d&startTime=${from * 1_000}&endTime=${to * 1_000}&limit=1440`
      const points = await line.get(url)
      if (!Array.isArray(points)) throw new FetchFailed({ kind: 'unreadable' })
      daily.push(...(points as PhoenixDay[]))
      tell('funding', daily.length)
    }
    history.daily = daily
  }

  try {
    const state = (await line.get(`${PHOENIX_API}/v1/trader/state/${wallet}`)) as {
      snapshot?: { makerFeeOverrideMultiplier?: number; takerFeeOverrideMultiplier?: number; capabilities?: { flags?: number } }
    } | null
    const snapshot = state?.snapshot
    if (snapshot) {
      history.account = {
        makerFeeMultiplier: snapshot.makerFeeOverrideMultiplier,
        takerFeeMultiplier: snapshot.takerFeeOverrideMultiplier,
        flags: snapshot.capabilities?.flags,
      }
    }
    tell('account', 1)
  } catch (error) {
    // the state only sharpens the market-maker check, so a history is not thrown away for want of it
    if (!(error instanceof FetchFailed)) throw error
  }
  return history
}

/** Whether a venue has any history for the wallet. `has` is null when the venue could not be asked. */
export type Presence = { has: boolean; fault: null } | { has: null; fault: FetchFault }

export interface Venues {
  jupiter: Presence
  phoenix: Presence
  /** False for an address no key signs for, such as a vault. Null when the text is not an address. */
  onCurve: boolean | null
}

/** Asks both venues for one row each, so the page can offer the replays that exist. */
export async function detectVenues(wallet: string, options: FetchOptions = {}): Promise<Venues> {
  const onCurve = isOnCurve(wallet)
  if (onCurve === null) {
    const fault: FetchFault = { kind: 'invalid-wallet' }
    return { jupiter: { has: null, fault }, phoenix: { has: null, fault }, onCurve }
  }
  const asked = async (url: string, found: (answer: unknown) => boolean): Promise<Presence> => {
    try {
      return { has: found(await new Line(options).get(url)), fault: null }
    } catch (error) {
      if (error instanceof FetchFailed) return { has: null, fault: error.fault }
      throw error
    }
  }
  const [jupiter, phoenix] = await Promise.all([
    asked(`${JUPITER_TRADES}?walletAddress=${wallet}&start=0&end=1`, (answer) => {
      const page = answer as { dataList?: unknown[]; count?: number } | null
      if (!Array.isArray(page?.dataList)) throw new FetchFailed({ kind: 'unreadable' })
      return page.dataList.length > 0 || (page.count ?? 0) > 0
    }),
    asked(`${PHOENIX_API}/v1/trader/${wallet}/trades-history?limit=1`, (answer) => rowsOf(answer).rows.length > 0),
  ])
  return { jupiter, phoenix, onCurve }
}
