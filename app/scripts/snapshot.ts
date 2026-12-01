// Reads the subject wallet's public history and writes the week the hero plays and the study the case study draws.
// Run with `pnpm --filter app data`. The engines are the SDK's own, unchanged.
import { writeFileSync } from 'node:fs'
import { fromPhoenixTrades, replay, replayAccount, type DayPoint, type Replay, type ReplayRules } from 'brake-sdk/replay'
import { buildStudy, readHistory, run, type History } from '../src/data/study.ts'
import { SUBJECT } from '../src/data/subject.ts'
import type { Books, Week, WeekFill } from '../src/data/shapes.ts'

const DAY = 86_400
const OUT = new URL('../src/data/generated/week.json', import.meta.url)
const STUDY = new URL('../src/data/generated/study.json', import.meta.url)

const cents = (value: number) => Math.round(value * 100) / 100
const books = (day: DayPoint | undefined): Books => ({ lost: day?.lost ?? 0, atRisk: day?.atRisk ?? 0 })

const history = await readHistory(SUBJECT)
const rules: ReplayRules = { weeklyLoss: SUBJECT.limit }
const whole = run(history, SUBJECT.limit)

const start = Date.parse(`${SUBJECT.weekStart}T00:00:00Z`) / 1_000
const end = start + 7 * DAY
const inWeek = (time: number) => time >= start && time < end

/** Margin on the position: one step per fill, and the books after it are the last day of a replay that stops there. */
function jupiterWeek(events: Extract<History, { venue: 'jupiter' }>['events']): { fills: WeekFill[]; leftOut: number } {
  const fills: WeekFill[] = []
  let leftOut = 0
  whole.events.forEach(({ event, verdict }, index) => {
    if (!inWeek(event.time)) return
    if (verdict === 'ignored') return void (leftOut += 1)
    const refusal = whole.refused.find((trade) => trade.index === index)
    fills.push({
      time: event.time,
      action: event.action,
      market: event.market,
      side: event.side,
      size: event.size,
      collateral: event.collateral,
      verdict,
      after: books(replay(events.slice(0, index + 1), rules).days.at(-1)),
      signature: event.signature,
      ...(refusal && { refused: { room: refusal.room, lockedUntil: refusal.lockedUntil, fate: refusal.fate, result: refusal.result } }),
    })
  })
  return { fills, leftOut }
}

/**
 * Margin on the account: one step per order, since the program judges a
 * transaction and not a row, and one per deposit or withdrawal. The books
 * before and after each are replays that stop on either side of it.
 */
function phoenixWeek(source: Extract<History, { venue: 'phoenix' }>['history'], result: Replay): { fills: WeekFill[]; leftOut: number } {
  const { steps } = fromPhoenixTrades(source)
  const at = new Map<string, number>()
  steps.forEach((step, index) => {
    if ('fill' in step) at.set(step.fill.signature, index)
    else if ('move' in step) at.set(step.move.signature, index)
  })
  const stepOf = (signature: string) => {
    const index = at.get(signature)
    if (index === undefined) throw new Error(`no step for ${signature}`)
    return index
  }
  const upTo = (count: number) => books(replayAccount(steps.slice(0, count), rules).days.at(-1))

  interface Item {
    first: number
    last: number
    fill: Omit<WeekFill, 'before' | 'after' | 'collateral'>
    needed?: number
    moved?: number
  }
  const items: Item[] = []
  let leftOut = 0

  // the rows of one order that do the same thing are one step
  const orders = new Map<string, number[]>()
  result.events.forEach(({ event }, index) => {
    if (!inWeek(event.time)) return
    const key = `${event.order ?? event.signature}:${event.action}`
    orders.set(key, [...(orders.get(key) ?? []), index])
  })
  for (const rows of orders.values()) {
    const parts = rows.map((index) => result.events[index])
    const { event } = parts[0]
    const verdicts = parts.map((part) => part.verdict)
    if (verdicts.every((verdict) => verdict === 'ignored')) {
      leftOut += 1
      continue
    }
    const verdict = verdicts.find((one) => one !== 'allowed' && one !== 'ignored') ?? 'allowed'
    const refusal = result.refused.find((trade) => rows.includes(trade.index))
    const places = parts.map((part) => stepOf(part.event.signature))
    items.push({
      first: Math.min(...places),
      last: Math.max(...places),
      needed: refusal?.needed,
      fill: {
        time: event.time,
        action: event.action,
        market: event.market,
        side: event.side,
        size: cents(parts.reduce((sum, part) => sum + part.event.size, 0)),
        verdict: verdict as WeekFill['verdict'],
        signature: event.order ?? event.signature,
        ...(event.action !== 'increase' && { result: cents(parts.reduce((sum, part) => sum + (part.result ?? 0), 0)) }),
        ...(refusal && { refused: { room: refusal.room, lockedUntil: refusal.lockedUntil, fate: refusal.fate, result: refusal.result } }),
      },
    })
  }

  for (const { move, verdict, amount } of result.account?.moves ?? []) {
    if (!inWeek(move.time) || move.kind === 'transfer') continue
    const place = stepOf(move.signature)
    items.push({
      first: place,
      last: place,
      moved: amount,
      fill: { time: move.time, action: move.kind, market: '', side: 'long', size: cents(move.amount), verdict, signature: move.signature },
    })
  }

  const fills = items
    .sort((a, b) => a.first - b.first)
    .map(({ first, last, fill, needed, moved }): WeekFill => {
      const before = upTo(first)
      const after = upTo(last + 1)
      // an order let through is drawn as what it brought into the venue, which is nothing when the money inside already carries it
      const brought = Math.max(0, after.lost + after.atRisk - before.lost - before.atRisk)
      const collateral = moved ?? (fill.verdict === 'allowed' ? (fill.action === 'increase' ? brought : 0) : (needed ?? 0))
      return { ...fill, collateral: cents(collateral), before, after }
    })
  return { fills, leftOut }
}

const { fills, leftOut } = history.venue === 'jupiter' ? jupiterWeek(history.events) : phoenixWeek(history.history, whole)
if (fills.length === 0) throw new Error(`nothing happened in the week of ${SUBJECT.weekStart}`)

const firstDay = whole.days[0].day
const dayAt = (time: number) => whole.days[Math.floor((time - firstDay) / DAY)]
const last = dayAt(end - DAY) ?? whole.days.at(-1)!
const readAt = new Date().toISOString()
const week: Week = {
  readAt,
  wallet: SUBJECT.wallet,
  limit: SUBJECT.limit,
  start,
  open: books(dayAt(start - DAY)),
  fills,
  locks: whole.locks.filter((lock) => lock.until > start && lock.from < end).map((lock) => [lock.from, lock.until]),
  close: { lost: last.lost, realLost: last.realLost },
  leftOut,
  whole: { refused: whole.refused.length, won: whole.refused.filter((trade) => trade.fate !== 'open' && trade.result > 0).length },
}

writeFileSync(OUT, `${JSON.stringify(week, null, 2)}\n`)
console.log(`${fills.length} steps from ${SUBJECT.weekStart}, read ${week.readAt}`)

const study = buildStudy(history, SUBJECT, readAt)
writeFileSync(STUDY, `${JSON.stringify(study)}\n`)
console.log(`${study.opens.length} opens and ${study.liquidations.length} liquidations in the study`)
