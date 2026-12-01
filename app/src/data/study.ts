import { fromJupiterTrades, replay, replayPhoenix, type JupiterTrade, type PhoenixHistory, type Replay, type TradeEvent } from 'brake-sdk/replay'
import { fetchPhoenixHistory, JUPITER_TRADES } from 'brake-sdk/replay-fetch'
import type { Study } from './shapes'
import type { Subject } from './subject'

const HOUR = 3_600
const VERDICT = { allowed: 0, limit: 1, lock: 2, leverage: 3, ignored: 4 } as const

const cents = (value: number) => Math.round(value * 100) / 100

/** A wallet's public history as its venue gives it. */
export type History = { venue: 'jupiter'; events: TradeEvent[] } | { venue: 'phoenix'; history: PhoenixHistory }

/** Reads the subject wallet's whole public history from its venue. */
export async function readHistory(subject: Subject): Promise<History> {
  if (subject.venue === 'phoenix') return { venue: 'phoenix', history: await fetchPhoenixHistory(subject.wallet) }
  const response = await fetch(`${JUPITER_TRADES}?walletAddress=${subject.wallet}&start=0&end=100000`)
  if (!response.ok) throw new Error(`the venue answered ${response.status}`)
  const answer = (await response.json()) as { dataList: JupiterTrade[]; count: number }
  // a history cut short would show closes whose opens are missing
  if (answer.count > answer.dataList.length) throw new Error('the venue cut the history short')
  return { venue: 'jupiter', events: fromJupiterTrades(answer.dataList) }
}

/** Runs a history under a weekly limit with the engine of its venue. Throws where the engine declines to replay. */
export function run(history: History, limit: number): Replay {
  if (history.venue === 'jupiter') return replay(history.events, { weeklyLoss: limit })
  const outcome = replayPhoenix(history.history, { weeklyLoss: limit })
  if (outcome.declined) throw new Error(`the engine declines this wallet: ${outcome.declined.reason}`)
  return outcome.replay
}

/** One order can fill in several rows. The program judges the order, so the study counts orders. */
const orderOf = (event: TradeEvent) => event.order ?? event.signature

/** Keeps what the case study draws from a replay of the whole history. Used by the snapshot script and by the page's worker alike. */
export function buildStudy(history: History, subject: Subject, readAt: string): Study {
  const result = run(history, subject.limit)
  const onAccount = history.venue === 'phoenix'
  const opens: Study['opens'] = []
  const liquidations: Study['liquidations'] = []
  const seen = new Map<string, number>()

  for (const { event, verdict } of result.events) {
    const key = `${event.action}${orderOf(event)}`
    const at = seen.get(key)
    if (event.action === 'increase') {
      // where margin sits on the account an order puts nothing into a position, so its size stands for it
      const dollars = onAccount ? event.size : event.collateral
      if (at === undefined) seen.set(key, opens.push([event.time, cents(dollars), VERDICT[verdict]]) - 1)
      else opens[at][1] = cents(opens[at][1] + dollars)
    } else if (event.action === 'liquidation') {
      if (at === undefined) seen.set(key, liquidations.push([event.time, 0, verdict === 'allowed' ? 1 : 0]) - 1)
      else if (verdict === 'allowed') liquidations[at][2] = 1
    }
  }

  const opened = opens.filter((open) => open[1] > 0).map((open) => open[0])
  let next = 0
  for (const liquidation of liquidations) {
    while (next < opened.length && opened[next] <= liquidation[0]) next += 1
    if (next < opened.length && opened[next] <= liquidation[0] + HOUR) liquidation[1] = 1
  }

  const refusedBy = { limit: 0, lock: 0, leverage: 0 }
  const gains = { count: 0, total: 0 }
  for (const trade of result.refused) {
    refusedBy[trade.reason] += 1
    if (trade.fate !== 'open' && trade.result > 0) {
      gains.count += 1
      gains.total += trade.result
    }
  }

  return {
    readAt,
    wallet: subject.wallet,
    limit: subject.limit,
    first: result.events[0].event.time,
    last: result.events[result.events.length - 1].event.time,
    opens,
    liquidations,
    days: { start: result.days[0].day, realLost: result.days.map((day) => day.realLost), lost: result.days.map((day) => day.lost) },
    real: result.real,
    replayed: result.replayed,
    refusedBy,
    refusedGains: { count: gains.count, total: cents(gains.total) },
    ...(result.account && { deposits: { paid: cents(result.account.deposited), keptOut: cents(result.account.keptOut) } }),
  }
}
