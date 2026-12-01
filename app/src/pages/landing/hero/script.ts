import type { Books, Week, WeekFill } from '@/data/week'
import { dollars, signed, usdNumber } from '@/lib/format'

const DAY = 86_400

export type StepKind = 'rest' | 'ask' | 'seat' | 'hit' | 'thrown' | 'liquidated' | 'locked' | 'close'

/** One thing the gauge shows and holds: where the books stand, the money in play, and the sentence for it. */
export interface Step {
  kind: StepKind
  /** The step of the week this belongs to, or null between them. */
  fill: number | null
  /** Unix seconds. */
  time: number
  lost: number
  risk: number
  /** The money in play, as wide as the block is drawn. Zero when none is. */
  block: number
  /** When the lock in force ends, or zero. */
  lockedUntil: number
  /** How many refused trades have landed past the line by now. */
  refusals: number
  tone: 'plain' | 'refused' | 'wait'
  line: string
  /** Milliseconds it is held. */
  hold: number
}

const asset = (market: string) => market.replace(/-PERP$/, '')

function since(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  return minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`
}

/**
 * Lays the week out as steps for the gauge. Every figure is the engine's:
 * the snapshot carries the books around each step. Where margin sits on the
 * position an open's own collateral is the block. Where it sits on the
 * account the block is what moved into the venue, or what a refused order
 * would have needed there.
 */
export function script(week: Week): Step[] {
  const steps: Step[] = []
  const end = week.start + 7 * DAY
  const lockEnds = week.locks.map(([, until]) => until).filter((until) => until < end)
  const cap = week.limit
  let books: Books = week.open
  let refusals = 0
  let lockedUntil = 0
  let liquidatedAt = 0

  const push = (step: Pick<Step, 'kind' | 'fill' | 'time' | 'line' | 'hold'> & Partial<Step>) =>
    steps.push({ lost: books.lost, risk: books.atRisk, block: 0, lockedUntil: step.time < lockedUntil ? lockedUntil : 0, refusals, tone: 'plain', ...step })

  const unlockBefore = (time: number) => {
    while (lockEnds.length > 0 && lockEnds[0] <= time) {
      const at = lockEnds.shift()!
      if (at === lockedUntil) push({ kind: 'rest', fill: null, time: at, line: 'The lock ends after 24 hours.', hold: 1_700 })
    }
  }

  push({
    kind: 'rest',
    fill: null,
    time: week.start,
    line: `The week opens with ${usdNumber(books.lost)} lost in the last seven days and ${usdNumber(books.atRisk)} at risk. The limit is ${dollars(week.limit)}.`,
    hold: 2_200,
  })

  week.fills.forEach((fill: WeekFill, index) => {
    unlockBefore(fill.time)
    const { collateral, after, time } = fill
    const order = fill.market ? `${dollars(Math.round(fill.size))} ${asset(fill.market)} ${fill.side}` : ''
    // an open books no loss, so where the books before are not given they follow from those after
    const before = fill.before ?? (fill.action === 'increase' && fill.verdict === 'allowed' ? { lost: after.lost, atRisk: after.atRisk - collateral } : fill.action === 'increase' ? after : books)
    const aged = books.lost - before.lost
    books = before
    if (aged > 0.5) push({ kind: 'rest', fill: null, time, line: `A loss from more than seven days back leaves the window. ${usdNumber(aged)} of room returns.`, hold: 2_000 })
    const room = Math.max(0, week.limit - before.lost - before.atRisk)
    const locked = fill.verdict === 'lock'
    const refuse = (asks: string, why: string, counted: boolean) => {
      push({ kind: 'hit', fill: index, time, block: Math.min(collateral, cap), tone: 'refused', line: asks, hold: 1_250 })
      if (counted) refusals += 1
      books = after
      push({ kind: 'thrown', fill: index, time, block: Math.min(collateral, cap), tone: 'refused', line: why, hold: 2_400 })
    }

    if (fill.action === 'deposit') {
      const paid = fill.size
      if (fill.verdict === 'allowed') {
        push({ kind: 'ask', fill: index, time, block: collateral, line: `Pays in ${usdNumber(paid)}. Room is ${usdNumber(room)}.`, hold: 950 })
        books = after
        push({ kind: 'seat', fill: index, time, block: collateral, line: `It fits. ${usdNumber(after.atRisk)} is now at risk on the exchange.`, hold: 1_050 })
      } else if (locked) {
        refuse(`Pays in ${usdNumber(paid)}, ${since(time - liquidatedAt)} after the liquidation.`, 'Kept out: the account is locked. The money stays in the vault.', false)
      } else {
        push({ kind: 'hit', fill: index, time, block: Math.min(paid, cap), tone: 'refused', line: `Pays in ${usdNumber(paid)}. Room is ${usdNumber(room)}.`, hold: 1_250 })
        books = after
        push({
          kind: 'thrown',
          fill: index,
          time,
          block: Math.min(paid - collateral, cap),
          tone: 'refused',
          line: `${usdNumber(collateral)} moves to the exchange. The limit keeps ${usdNumber(paid - collateral)} out of it.`,
          hold: 2_600,
        })
      }
    } else if (fill.action === 'withdrawal') {
      books = after
      push({ kind: 'close', fill: index, time, line: `Takes ${usdNumber(fill.size)} out. Withdrawing is never blocked.`, hold: 1_500 })
    } else if (fill.action === 'increase') {
      if (fill.verdict !== 'allowed') {
        const needs = fill.before ? `It would need ${usdNumber(collateral)} behind it, and the limit leaves ${usdNumber(fill.refused?.room ?? room)}.` : `Room is ${usdNumber(room)}.`
        const asks = fill.before ? `Asks to open a ${order}.` : `Asks for ${usdNumber(collateral)}.`
        if (locked) refuse(`${asks.slice(0, -1)}, ${since(time - liquidatedAt)} after the liquidation.`, 'Refused: the account is locked.', true)
        else refuse(`${asks} ${needs}`, 'Refused: it would cross the limit.', true)
      } else if (collateral > 0.005) {
        const asks = fill.before ? `Opens a ${order}. It needs ${usdNumber(collateral)} more on the exchange.` : `Asks to put ${usdNumber(collateral)} into a ${asset(fill.market)} ${fill.side}.`
        push({ kind: 'ask', fill: index, time, block: collateral, line: `${asks} Room is ${usdNumber(room)}.`, hold: 1_050 })
        books = after
        push({ kind: 'seat', fill: index, time, block: collateral, line: `It fits. ${usdNumber(after.atRisk)} is now at risk.`, hold: 1_100 })
      } else {
        books = after
        push({ kind: 'close', fill: index, time, line: `Opens a ${order}. The money already on the exchange carries it.`, hold: 1_700 })
      }
    } else if (fill.action === 'liquidation') {
      const gone = after.lost - books.lost
      books = after
      liquidatedAt = time
      push({ kind: 'liquidated', fill: index, time, line: `Liquidated. ${usdNumber(gone)} is lost and counts for seven days.`, hold: 1_400 })
      lockedUntil = time + DAY
      push({ kind: 'locked', fill: index, time, tone: 'wait', line: 'Anything that adds risk is locked out for 24 hours. Closing is never blocked.', hold: 2_600 })
    } else {
      const gone = books.atRisk - after.atRisk
      books = after
      const line =
        fill.result === undefined
          ? `Closes part of a ${asset(fill.market)} ${fill.side}. ${usdNumber(gone)} is no longer at risk.`
          : fill.result >= 0
            ? `Closes a ${asset(fill.market)} ${fill.side}, ${signed(fill.result)}. Winnings never raise the limit.`
            : `Closes a ${asset(fill.market)} ${fill.side}, ${signed(fill.result)}. The loss counts for seven days.`
      push({ kind: 'close', fill: index, time, line, hold: 1_700 })
    }
  })

  unlockBefore(end)
  books = { lost: week.close.lost, atRisk: books.atRisk }
  push({
    kind: 'rest',
    fill: null,
    time: end - 1,
    line: `Seven days on, ${usdNumber(week.close.lost)} of losses count under the limit. As it really went, ${usdNumber(week.close.realLost)}.`,
    hold: 4_600,
  })
  return steps
}
