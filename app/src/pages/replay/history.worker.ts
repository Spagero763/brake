import { fromJupiterTrades, replay, replayPhoenix, type JupiterTrade, type PhoenixHistory, type Replay, type ReplayRules, type TradeEvent } from 'brake-sdk/replay'
import { detectVenues, FetchFailed, fetchPhoenixHistory, type FetchFault } from 'brake-sdk/replay-fetch'
import { DAY, MAX_BYTES, QUIET_SECONDS, type Ask, type Fault, type Found, type Outcome, type Tell, type Venue } from './protocol'

const ENDPOINT = 'https://perps-api.jup.ag/v1/trades'
const MOST_ROWS = 100_000
const REPORT_EVERY_MS = 80
const REMEMBERED = 4
/** Phoenix starts refusing a little above one request a second, and looking for the wallet was already one. */
const GAP_MS = 1_000

class Failed extends Error {
  readonly fault: Fault
  readonly venue: Venue | null
  constructor(fault: Fault, venue: Venue | null) {
    super(fault.kind)
    this.fault = fault
    this.venue = venue
  }
}

const tell = (message: Tell) => postMessage(message)

/** Histories already fetched, so a new limit never fetches again. */
const jupiter = new Map<string, TradeEvent[]>()
const phoenix = new Map<string, PhoenixHistory>()
const places = new Map<string, Found>()

/** The one download under way. A question about the same wallet and venue waits on it instead of starting another. */
let flight: { key: string; controller: AbortController; done: Promise<unknown> } | null = null
let latest = 0

function remember<T>(store: Map<string, T>, wallet: string, value: T) {
  store.set(wallet, value)
  if (store.size > REMEMBERED) store.delete(store.keys().next().value!)
}

/** Phoenix answers 404 for an address it holds no trader account for. */
const unknown = (fault: FetchFault | null): boolean => fault?.kind === 'status' && fault.status === 404

const plain = (fault: FetchFault): Fault => (fault.kind === 'invalid-wallet' ? { kind: 'unreadable' } : fault)

async function downloadJupiter(wallet: string, controller: AbortController): Promise<TradeEvent[]> {
  let silent = false
  let quiet: ReturnType<typeof setTimeout> | undefined
  const heard = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => {
      silent = true
      controller.abort()
    }, QUIET_SECONDS * 1_000)
  }
  const failed = (fault: Fault) => new Failed(fault, 'jupiter')

  try {
    heard()
    tell({ kind: 'asking', id: latest, venue: 'jupiter' })
    const response = await fetch(`${ENDPOINT}?walletAddress=${wallet}&start=0&end=${MOST_ROWS}`, { signal: controller.signal })
    if (response.status === 429) {
      const wait = Number(response.headers.get('retry-after'))
      throw failed({ kind: 'limited', retryAfter: Number.isFinite(wait) && wait > 0 ? wait : null })
    }
    if (!response.ok || !response.body) throw failed({ kind: 'status', status: response.status })

    const length = Number(response.headers.get('content-length'))
    const total = Number.isFinite(length) && length > 0 ? length : null
    if (total !== null && total > MAX_BYTES) throw failed({ kind: 'too-large', bytes: total, fills: null })

    const reader = response.body.getReader()
    const chunks: BlobPart[] = []
    let received = 0
    let reported = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      heard()
      chunks.push(value)
      received += value.byteLength
      if (received > MAX_BYTES) throw failed({ kind: 'too-large', bytes: null, fills: null })
      if (performance.now() - reported > REPORT_EVERY_MS) {
        reported = performance.now()
        tell({ kind: 'receiving', id: latest, received, total })
      }
    }
    tell({ kind: 'receiving', id: latest, received, total: total ?? received })

    let answer: { dataList?: JupiterTrade[]; count?: number }
    try {
      answer = JSON.parse(await new Blob(chunks).text())
    } catch {
      throw failed({ kind: 'unreadable' })
    }
    const rows = answer.dataList
    if (!Array.isArray(rows)) throw failed({ kind: 'unreadable' })
    if (rows.length === 0) throw failed({ kind: 'empty' })
    // a history cut short would show closes whose opens are missing
    if (typeof answer.count === 'number' && answer.count > rows.length) throw failed({ kind: 'too-large', bytes: null, fills: answer.count })
    return fromJupiterTrades(rows)
  } catch (e) {
    if (e instanceof Failed) {
      controller.abort()
      throw e
    }
    if (silent) throw failed({ kind: 'silent' })
    throw controller.signal.aborted ? e : failed({ kind: 'unreachable' })
  } finally {
    clearTimeout(quiet)
  }
}

async function downloadPhoenix(wallet: string, controller: AbortController): Promise<PhoenixHistory> {
  tell({ kind: 'asking', id: latest, venue: 'phoenix' })
  try {
    return await fetchPhoenixHistory(wallet, {
      signal: controller.signal,
      gapMs: GAP_MS,
      onProgress: (progress) =>
        tell(
          progress.step === 'waiting'
            ? { kind: 'pausing', id: latest, seconds: progress.seconds }
            : { kind: 'paging', id: latest, part: progress.step, requests: progress.requests, rows: progress.rows },
        ),
    })
  } catch (e) {
    // the venue has no account for this address, which is an empty history and not a failure
    if (e instanceof FetchFailed && unknown(e.fault)) return { wallet, trades: [], collateral: [] }
    if (e instanceof FetchFailed) throw new Failed(plain(e.fault), 'phoenix')
    throw controller.signal.aborted ? e : new Failed({ kind: 'unreachable' }, 'phoenix')
  }
}

/** One download at a time, shared by every question about the same wallet and venue. */
async function fetched<T>(key: string, start: (controller: AbortController) => Promise<T>): Promise<T> {
  if (flight?.key !== key) {
    flight?.controller.abort()
    const controller = new AbortController()
    flight = { key, controller, done: start(controller) }
  }
  const mine = flight
  try {
    return (await mine.done) as T
  } finally {
    if (flight === mine) flight = null
  }
}

/** Where the wallet has traded. Asked once per wallet. */
async function look(wallet: string): Promise<Found> {
  const known = places.get(wallet)
  if (known) return known
  tell({ kind: 'looking', id: latest })
  const venues = await fetched(`${wallet} where`, (controller) => detectVenues(wallet, { signal: controller.signal }))
  const found: Found = { phoenix: unknown(venues.phoenix.fault) ? false : venues.phoenix.has, jupiter: venues.jupiter.has }
  if (found.phoenix === null && found.jupiter === null) {
    throw new Failed(plain(venues.phoenix.fault ?? venues.jupiter.fault ?? { kind: 'unreachable' }), null)
  }
  // an answer that could not be had is asked for again next time
  if (found.phoenix !== null && found.jupiter !== null) remember(places, wallet, found)
  await new Promise((resolve) => setTimeout(resolve, GAP_MS))
  return found
}

function merged(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = []
  for (const span of spans.sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1]
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1])
    else out.push([span[0], span[1]])
  }
  return out
}

/** Cuts the engine's answer down to what the page draws, counted per day. */
function summarise(wallet: string, venue: Venue, found: Found, rules: ReplayRules, result: Replay): Outcome {
  const count = result.days.length
  const start = result.days[0].day
  const days = {
    start,
    count,
    lost: new Float64Array(count),
    atRisk: new Float64Array(count),
    realLost: new Float64Array(count),
    realAtRisk: new Float64Array(count),
    made: new Uint32Array(count),
    byLimit: new Uint32Array(count),
    byLock: new Uint32Array(count),
    byLeverage: new Uint32Array(count),
    liquidations: new Uint32Array(count),
    realLiquidations: new Uint32Array(count),
  }
  result.days.forEach((day, i) => {
    days.lost[i] = day.lost
    days.atRisk[i] = day.atRisk
    days.realLost[i] = day.realLost
    days.realAtRisk[i] = day.realAtRisk
  })

  const refusedBy = { limit: 0, lock: 0, leverage: 0 }
  const tally = { limit: days.byLimit, lock: days.byLock, leverage: days.byLeverage }
  const locks: [number, number][] = []
  const dayOf = (time: number) => Math.min(count - 1, Math.max(0, Math.floor((time - start) / DAY)))
  let leftOut = 0

  if (venue === 'phoenix') {
    // one order can fill in several rows, and the program judges the order, so rows are counted once per order
    const seen = new Set<string>()
    for (const { event, verdict } of result.events) {
      if (event.action !== 'increase') continue
      const order = event.order ?? event.signature
      if (seen.has(order)) continue
      seen.add(order)
      if (verdict === 'allowed') days.made[dayOf(event.time)] += 1
      else if (verdict === 'ignored') leftOut += 1
    }
    for (const trade of result.refused) {
      tally[trade.reason][dayOf(trade.event.time)] += 1
      refusedBy[trade.reason] += 1
    }
    // a liquidation there can be several rows, so the engine's own count per day is the one to show
    result.days.forEach((day, i) => {
      days.liquidations[i] = day.liquidations
      days.realLiquidations[i] = day.realLiquidations
    })
    for (const lock of result.locks) locks.push([lock.from, lock.until])
  } else {
    for (const { event, verdict } of result.events) {
      const at = Math.floor((event.time - start) / DAY)
      if (event.action === 'increase') {
        if (verdict === 'allowed') days.made[at] += 1
        else if (verdict === 'ignored') leftOut += 1
        else {
          tally[verdict][at] += 1
          refusedBy[verdict] += 1
        }
      } else if (event.action === 'liquidation') {
        days.realLiquidations[at] += 1
        if (verdict === 'allowed') {
          days.liquidations[at] += 1
          locks.push([event.time, event.time + DAY])
        }
      }
    }
    // the engine names a lock only where it refused something, so a lock that began with a near-total loss shows from there
    for (const trade of result.refused) {
      if (trade.lockedUntil !== null) locks.push([trade.lockedUntil - DAY, trade.lockedUntil])
    }
  }

  const events = result.events
  return {
    wallet,
    venue,
    found,
    rules,
    fills: events.length,
    first: events[0].event.time,
    last: events[events.length - 1].event.time,
    real: result.real,
    replayed: result.replayed,
    refusedBy,
    leftOut,
    caveats: result.caveats,
    notes: result.notes ?? [],
    refusedWon: result.refused.filter((trade) => trade.result > 0).length,
    refusedLost: result.refused.filter((trade) => trade.result < 0).length,
    keptOut: result.account ? result.account.keptOut : null,
    days,
    locks: merged(locks),
    refused: result.refused.map(({ event, reason, room, needed, lockedUntil, fate, endedAt, result }) => ({
      time: event.time,
      market: event.market,
      side: event.side,
      size: event.size,
      collateral: event.collateral,
      needed,
      reason,
      room,
      lockedUntil,
      fate,
      endedAt,
      result,
      signature: event.signature,
    })),
  }
}

async function load(id: number, wallet: string, rules: ReplayRules, asked: Venue | undefined) {
  latest = id
  let venue: Venue | null = asked ?? null
  try {
    // a venue named by the page is not looked for again, which keeps the other venue out of it
    const found: Found = asked ? (places.get(wallet) ?? { phoenix: asked === 'phoenix' ? true : null, jupiter: asked === 'jupiter' ? true : null }) : await look(wallet)
    if (id !== latest) return
    if (!asked) {
      if (found.phoenix) venue = 'phoenix'
      else if (found.jupiter) venue = 'jupiter'
      else if (found.phoenix === false && found.jupiter === false) throw new Failed({ kind: 'empty' }, null)
      // one of the two could not be asked, and the other has nothing
      else throw new Failed({ kind: 'unreachable' }, found.phoenix === null ? 'phoenix' : 'jupiter')
    }

    if (venue === 'phoenix') {
      let history = phoenix.get(wallet)
      if (!history) {
        history = await fetched(`${wallet} phoenix`, (controller) => downloadPhoenix(wallet, controller))
        remember(phoenix, wallet, history)
      }
      if (id !== latest) return
      tell({ kind: 'replaying', id, venue, fills: history.trades.length })
      const outcome = replayPhoenix(history, rules)
      if (outcome.declined) return tell({ kind: 'declined', id, venue, decline: outcome.declined, found })
      return tell({ kind: 'done', id, outcome: summarise(wallet, venue, found, rules, outcome.replay) })
    }

    let events = jupiter.get(wallet)
    if (!events) {
      events = await fetched(`${wallet} jupiter`, (controller) => downloadJupiter(wallet, controller))
      remember(jupiter, wallet, events)
    }
    if (id !== latest) return
    tell({ kind: 'replaying', id, venue: 'jupiter', fills: events.length })
    tell({ kind: 'done', id, outcome: summarise(wallet, 'jupiter', found, rules, replay(events, rules)) })
  } catch (e) {
    if (id !== latest) return
    if (e instanceof Failed) tell({ kind: 'failed', id, venue: e.venue ?? venue, fault: e.fault })
    else tell({ kind: 'failed', id, venue, fault: { kind: 'unreadable' } })
  }
}

addEventListener('message', (message: MessageEvent<Ask>) => {
  const ask = message.data
  if (ask.kind === 'load') return void load(ask.id, ask.wallet, ask.rules, ask.venue)
  latest = -1
  flight?.controller.abort()
  flight = null
})
