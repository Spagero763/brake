import { fromJupiterTrades, replay, type JupiterTrade, type Replay, type ReplayRules, type TradeEvent } from 'brake-sdk/replay'
import { DAY, MAX_BYTES, QUIET_SECONDS, type Ask, type Fault, type Outcome, type Tell } from './protocol'

const ENDPOINT = 'https://perps-api.jup.ag/v1/trades'
const MOST_ROWS = 100_000
const REPORT_EVERY_MS = 80
const REMEMBERED = 4

class Failed extends Error {
  readonly fault: Fault
  constructor(fault: Fault) {
    super(fault.kind)
    this.fault = fault
  }
}

const tell = (message: Tell) => postMessage(message)

/** Histories already fetched, so a new limit never fetches again. */
const histories = new Map<string, TradeEvent[]>()

/** The one download under way. A question about the same wallet waits on it instead of starting another. */
let flight: { wallet: string; controller: AbortController; events: Promise<TradeEvent[]> } | null = null
let latest = 0

async function download(wallet: string, controller: AbortController): Promise<TradeEvent[]> {
  let silent = false
  let quiet: ReturnType<typeof setTimeout> | undefined
  const heard = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => {
      silent = true
      controller.abort()
    }, QUIET_SECONDS * 1_000)
  }

  try {
    heard()
    tell({ kind: 'asking', id: latest })
    const response = await fetch(`${ENDPOINT}?walletAddress=${wallet}&start=0&end=${MOST_ROWS}`, { signal: controller.signal })
    if (response.status === 429) {
      const wait = Number(response.headers.get('retry-after'))
      throw new Failed({ kind: 'limited', retryAfter: Number.isFinite(wait) && wait > 0 ? wait : null })
    }
    if (!response.ok || !response.body) throw new Failed({ kind: 'status', status: response.status })

    const length = Number(response.headers.get('content-length'))
    const total = Number.isFinite(length) && length > 0 ? length : null
    if (total !== null && total > MAX_BYTES) throw new Failed({ kind: 'too-large', bytes: total, fills: null })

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
      if (received > MAX_BYTES) throw new Failed({ kind: 'too-large', bytes: null, fills: null })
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
      throw new Failed({ kind: 'unreadable' })
    }
    const rows = answer.dataList
    if (!Array.isArray(rows)) throw new Failed({ kind: 'unreadable' })
    if (rows.length === 0) throw new Failed({ kind: 'empty' })
    // a history cut short would show closes whose opens are missing
    if (typeof answer.count === 'number' && answer.count > rows.length) throw new Failed({ kind: 'too-large', bytes: null, fills: answer.count })
    return fromJupiterTrades(rows)
  } catch (e) {
    if (e instanceof Failed) {
      controller.abort()
      throw e
    }
    if (silent) throw new Failed({ kind: 'silent' })
    throw controller.signal.aborted ? e : new Failed({ kind: 'unreachable' })
  } finally {
    clearTimeout(quiet)
  }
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
function summarise(wallet: string, rules: ReplayRules, result: Replay): Outcome {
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
  let leftOut = 0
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

  const events = result.events
  return {
    wallet,
    rules,
    fills: events.length,
    first: events[0].event.time,
    last: events[events.length - 1].event.time,
    real: result.real,
    replayed: result.replayed,
    refusedBy,
    leftOut,
    caveats: result.caveats,
    days,
    locks: merged(locks),
    refused: result.refused.map(({ event, reason, room, lockedUntil, fate, endedAt, result }) => ({
      time: event.time,
      market: event.market,
      side: event.side,
      size: event.size,
      collateral: event.collateral,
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

async function load(id: number, wallet: string, rules: ReplayRules) {
  latest = id
  try {
    let events = histories.get(wallet)
    if (!events) {
      if (flight?.wallet !== wallet) {
        flight?.controller.abort()
        const controller = new AbortController()
        flight = { wallet, controller, events: download(wallet, controller) }
      }
      const mine = flight
      try {
        events = await mine.events
      } finally {
        if (flight === mine) flight = null
      }
      histories.set(wallet, events)
      if (histories.size > REMEMBERED) histories.delete(histories.keys().next().value!)
    }
    if (id !== latest) return
    tell({ kind: 'replaying', id, fills: events.length })
    tell({ kind: 'done', id, outcome: summarise(wallet, rules, replay(events, rules)) })
  } catch (e) {
    if (id !== latest) return
    tell({ kind: 'failed', id, fault: e instanceof Failed ? e.fault : { kind: 'unreadable' } })
  }
}

addEventListener('message', (message: MessageEvent<Ask>) => {
  const ask = message.data
  if (ask.kind === 'load') return void load(ask.id, ask.wallet, ask.rules)
  latest = -1
  flight?.controller.abort()
  flight = null
})
