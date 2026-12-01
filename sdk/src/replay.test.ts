import assert from 'node:assert/strict'
import { fromJupiterTrades, replay, type Replay, type TradeEvent } from './replay'
import { check, count } from './replay.checks'

const HOUR = 3_600
const DAY = 86_400
// midnight UTC, so that day boundaries in the cases below are easy to read
const START = 20_000 * DAY

let made = 0

function fill(action: TradeEvent['action'], position: string, at: number, rest: Partial<TradeEvent>): TradeEvent {
  return {
    time: START + at,
    action,
    position,
    market: 'SOL-PERP',
    side: 'long',
    size: 0,
    collateral: 0,
    price: 100,
    pnl: 0,
    fee: 0,
    signature: `fill-${made++}`,
    ...rest,
  }
}

const open = (position: string, at: number, collateral: number, rest: Partial<TradeEvent> = {}) =>
  fill('increase', position, at, { collateral, size: collateral * 5, ...rest })

const close = (position: string, at: number, collateral: number, rest: Partial<TradeEvent> = {}) =>
  fill('decrease', position, at, { collateral, pnl: 0, ...rest })

const liquidation = (position: string, at: number, size: number, pnl: number, fee = 0) =>
  fill('liquidation', position, at, { size, pnl, fee })

const verdicts = (result: Replay) => result.events.map((e) => e.verdict)

check('an open that does not fit the room is refused', () => {
  const result = replay([open('a', 0, 150), open('b', HOUR, 100), open('c', 2 * HOUR, 50)], { weeklyLoss: 200 })
  assert.deepEqual(verdicts(result), ['allowed', 'limit', 'allowed'])
  assert.equal(result.refused.length, 1)
  assert.equal(result.refused[0].room, 50)
  assert.equal(result.refused[0].fate, 'open')
  assert.equal(result.real.trades, 3)
  assert.equal(result.replayed.trades, 2)
  assert.equal(result.days[0].atRisk, 200)
  assert.equal(result.days[0].room, 0)
  assert.equal(result.days[0].realAtRisk, 300)
  assert.equal(result.caveats.stillOpen, 3)
})

check('collateral at risk and losses in the window share one limit', () => {
  const result = replay(
    [
      open('a', 0, 100),
      close('a', HOUR, 40, { size: 500, pnl: -58, fee: 2 }),
      open('b', 2 * HOUR, 100),
      open('c', 3 * HOUR, 50),
      open('d', 4 * HOUR, 40),
    ],
    { weeklyLoss: 200 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'allowed', 'limit', 'allowed'])
  assert.equal(result.days[0].lost, 60)
  assert.equal(result.days[0].atRisk, 140)
})

check('a liquidation books the collateral and locks opens for a day', () => {
  const result = replay(
    [
      open('a', 0, 100),
      open('b', HOUR, 50),
      liquidation('a', 2 * HOUR, 500, -95, 5),
      open('c', 3 * HOUR, 20),
      close('b', 4 * HOUR, 55, { size: 250, pnl: 6, fee: 1 }),
      open('c', 26 * HOUR - 1, 20),
      open('c', 26 * HOUR, 20),
    ],
    { weeklyLoss: 500 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'allowed', 'lock', 'allowed', 'lock', 'allowed'])
  assert.equal(result.refused[0].lockedUntil, START + 26 * HOUR)
  assert.equal(result.days[0].lost, 100)
  assert.equal(result.replayed.liquidations, 1)
})

check('a close that returns under a tenth locks like a liquidation', () => {
  const wiped = replay([open('a', 0, 100), close('a', HOUR, 9, { size: 500, pnl: -90, fee: 1 }), open('b', 2 * HOUR, 10)], {
    weeklyLoss: 500,
  })
  assert.deepEqual(verdicts(wiped), ['allowed', 'allowed', 'lock'])
  const bruised = replay([open('a', 0, 100), close('a', HOUR, 10, { size: 500, pnl: -89, fee: 1 }), open('b', 2 * HOUR, 10)], {
    weeklyLoss: 500,
  })
  assert.deepEqual(verdicts(bruised), ['allowed', 'allowed', 'allowed'])
})

check('a loss leaves the window when its bucket is reused on the eighth day', () => {
  const result = replay(
    [
      open('a', 0, 100),
      close('a', HOUR, 20, { size: 500, pnl: -78, fee: 2 }),
      open('b', 7 * DAY + 23 * HOUR, 30),
      open('b', 8 * DAY, 30),
    ],
    { weeklyLoss: 100 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'limit', 'allowed'])
  assert.equal(result.refused[0].room, 20)
  assert.deepEqual(
    result.days.map((d) => d.lost),
    [80, 80, 80, 80, 80, 80, 80, 80, 0],
  )
  assert.equal(result.days[8].room, 70)
})

check('whatever a refused open went on to do is left out', () => {
  const result = replay(
    [
      open('a', 0, 100, { fee: 1 }),
      open('b', HOUR, 80, { fee: 1 }),
      fill('increase', 'b', 2 * HOUR, { collateral: 10, fee: 0.5 }),
      liquidation('b', 3 * HOUR, 400, -85, 3.5),
      open('c', 4 * HOUR, 20),
      close('a', 5 * HOUR, 110, { size: 500, pnl: 12, fee: 1 }),
    ],
    { weeklyLoss: 120 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'limit', 'ignored', 'ignored', 'allowed', 'allowed'])
  assert.equal(result.events[3].share, 0)
  assert.equal(result.real.liquidations, 1)
  assert.equal(result.replayed.liquidations, 0)
  assert.equal(result.days[0].lost, 0)
  assert.equal(result.days[0].realLost, 90)
  assert.equal(result.refused[0].fate, 'liquidated')
  assert.equal(result.refused[0].endedAt, START + 3 * HOUR)
  assert.equal(result.refused[0].result, -80)
  assert.equal(result.real.net, -80)
  assert.equal(result.replayed.net, 10)
})

check('a refused add takes its own collateral and its own result with it', () => {
  const result = replay(
    [open('a', 0, 100, { fee: 1 }), open('a', HOUR, 100, { fee: 1 }), close('a', 2 * HOUR, 150, { size: 1000, pnl: -46, fee: 2 })],
    { weeklyLoss: 150 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'limit', 'allowed'])
  assert.equal(result.events[2].share, 0.5)
  assert.equal(result.days[0].lost, 25)
  assert.equal(result.days[0].realLost, 50)
  assert.equal(result.replayed.net, -25)
  assert.equal(result.replayed.fees, 2)
  assert.equal(result.refused[0].result, -25)
  assert.equal(result.refused[0].fate, 'closed')
})

check('a refused add that bought lower does not lend its gain to the replay', () => {
  const result = replay(
    [
      open('a', 0, 100, { size: 1_000, price: 100 }),
      open('a', HOUR, 100, { size: 1_000, price: 95 }),
      close('a', 2 * HOUR, 211.58, { size: 2_000, price: 98, pnl: 11.58 }),
    ],
    { weeklyLoss: 150 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'limit', 'allowed'])
  assert.equal(result.real.net, 11.58)
  assert.equal(result.replayed.net, -20)
  assert.equal(result.days[0].lost, 20)
  assert.equal(result.refused[0].result, 31.58)
})

check('kept lots that end under water are a wipeout', () => {
  const result = replay(
    [
      open('a', 0, 100, { size: 2_000, price: 100, side: 'short' }),
      open('a', HOUR, 150, { size: 1_000, price: 108, side: 'short' }),
      close('a', 2 * HOUR, 163.15, { size: 3_000, price: 105.5, pnl: -86.85, side: 'short' }),
      open('b', 3 * HOUR, 10),
    ],
    { weeklyLoss: 200 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'limit', 'allowed', 'lock'])
  assert.equal(result.days[0].lost, 100)
  assert.equal(result.refused[0].result, 23.15)
})

check('a partial close pays down what was put in before any loss is booked', () => {
  const events = [
    open('a', 0, 100),
    close('a', HOUR, 30, { size: 250, pnl: -19, fee: 1 }),
    open('b', 2 * HOUR, 30),
    open('c', 3 * HOUR, 10),
    close('a', DAY, 40, { size: 250, pnl: -9, fee: 1 }),
  ]
  const result = replay(events, { weeklyLoss: 100 })
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'allowed', 'limit', 'allowed'])
  assert.deepEqual(
    result.days.map((d) => [d.atRisk, d.lost]),
    [
      [100, 0],
      [30, 30],
    ],
  )
})

check('fees count in the totals and against the limit', () => {
  const result = replay(
    [
      open('a', 0, 100, { fee: 0.6 }),
      close('a', HOUR, 103, { size: 500, pnl: 4.2, fee: 0.6 }),
      open('b', 2 * HOUR, 100, { fee: 0.6 }),
      close('b', 3 * HOUR, 98.8, { size: 500, pnl: 0, fee: 0.6 }),
    ],
    { weeklyLoss: 1_000 },
  )
  assert.equal(result.real.fees, 2.4)
  assert.equal(result.real.net, 1.8)
  assert.deepEqual(result.replayed, result.real)
  assert.equal(result.days[0].lost, 1.2)
  assert.equal(result.days[0].room, 998.8)
})

check('the leverage cap looks at size against collateral put in', () => {
  const events = [
    open('a', 0, 100, { size: 2_100 }),
    open('b', HOUR, 100, { size: 1_000 }),
    open('b', 2 * HOUR, 10, { size: 1_500 }),
    fill('increase', 'b', 3 * HOUR, { collateral: 50 }),
  ]
  assert.deepEqual(verdicts(replay(events, { weeklyLoss: 1_000, maxLeverage: 20 })), ['leverage', 'allowed', 'leverage', 'allowed'])
  assert.deepEqual(verdicts(replay(events, { weeklyLoss: 1_000 })), ['allowed', 'allowed', 'allowed', 'allowed'])
})

check('the worst seven days is the lowest run of daily results', () => {
  const result = replay(
    [
      open('a', 0, 50),
      close('a', HOUR, 80, { size: 250, pnl: 30 }),
      open('b', 6 * DAY, 50),
      close('b', 6 * DAY + HOUR, 10, { size: 250, pnl: -40 }),
      open('c', 9 * DAY, 50),
      close('c', 9 * DAY + HOUR, 20, { size: 250, pnl: -30 }),
    ],
    { weeklyLoss: 1_000 },
  )
  assert.equal(result.real.net, -40)
  assert.equal(result.real.worstSevenDays, -70)
})

check('what the rules let through and what they refused add up to the real result', () => {
  const events = [
    open('a', 0, 60, { fee: 0.4 }),
    open('a', HOUR, 80, { fee: 0.5 }),
    close('a', 2 * HOUR, 50, { size: 300, pnl: -8, fee: 0.3 }),
    open('a', 3 * HOUR, 40, { fee: 0.2 }),
    open('b', 4 * HOUR, 30, { fee: 0.2 }),
    liquidation('a', 5 * HOUR, 600, -110, 6),
    open('c', 6 * HOUR, 25, { fee: 0.1 }),
    close('b', 30 * HOUR, 41, { size: 150, pnl: 11.5, fee: 0.3 }),
    close('c', 31 * HOUR, 20, { size: 125, pnl: -4.7, fee: 0.2 }),
  ]
  const result = replay(events, { weeklyLoss: 100 })
  const left = result.refused.reduce((sum, trade) => sum + trade.result, 0)
  assert.ok(result.refused.length > 0)
  assert.ok(Math.abs(result.replayed.net + left - result.real.net) < 0.03)
  assert.ok(result.replayed.worstSevenDays >= -100)
})

check('a close with no open in the history is counted and never refused', () => {
  const result = replay([close('a', 0, 12, { size: 500, pnl: -70, fee: 2 }), open('b', HOUR, 40)], { weeklyLoss: 100 })
  assert.deepEqual(verdicts(result), ['allowed', 'limit'])
  assert.equal(result.caveats.closesWithoutOpen, 1)
  assert.equal(result.days[0].lost, 72)
})

check('rows from the trades endpoint become events, oldest first', () => {
  const row = {
    side: 'long',
    positionName: 'SOL-PERP',
    positionPubkey: 'position',
    price: '73.63',
    fee: '0.50',
  }
  const rows = [
    { ...row, action: 'Decrease', orderType: 'Liquidation', size: '500.00', collateralUsdDelta: '0.00', pnl: '-44.10', createdTime: 300, txHash: 'c' },
    { ...row, action: 'Decrease', orderType: 'Trigger', size: '250.00', collateralUsdDelta: '21.40', pnl: '-3.10', createdTime: 200, txHash: 'b' },
    { ...row, action: 'Decrease', orderType: 'Trigger', size: '250.00', collateralUsdDelta: '21.40', pnl: '-3.10', createdTime: 200, txHash: 'b' },
    { ...row, action: 'Increase', orderType: 'Market', size: '750.00', collateralUsdDelta: '-75.00', pnl: null, createdTime: 100, txHash: 'a' },
  ]
  const events = fromJupiterTrades(rows)
  assert.deepEqual(
    events.map((e) => [e.signature, e.action, e.collateral, e.pnl]),
    [
      ['a', 'increase', 75, 0],
      ['b', 'decrease', 21.4, -3.1],
      ['c', 'liquidation', 0, -44.1],
    ],
  )
})

check('rules that the program would reject are rejected', () => {
  assert.throws(() => replay([], { weeklyLoss: 0 }))
  assert.throws(() => replay([], { weeklyLoss: 100, maxLeverage: 0.5 }))
  assert.deepEqual(replay([], { weeklyLoss: 100 }).days, [])
})

check('locks, day results and counted caveats come back with the totals', () => {
  const result = replay(
    [
      open('a', 0, 100),
      open('b', HOUR, 50),
      liquidation('a', 2 * HOUR, 500, -95, 5),
      open('c', 3 * HOUR, 20),
      close('b', DAY + HOUR, 55, { size: 250, pnl: 6, fee: 1 }),
      liquidation('d', DAY + 2 * HOUR, 100, -10, 1),
    ],
    { weeklyLoss: 500 },
  )
  // the second liquidation lands as the first lock ends, so the two run into one
  assert.deepEqual(result.locks, [{ from: START + 2 * HOUR, until: START + 50 * HOUR, cause: 'liquidation' }])
  assert.deepEqual(
    result.days.map((d) => [d.net, d.realNet, d.liquidations, d.realLiquidations]),
    [
      [-100, -100, 1, 1],
      [-6, -6, 1, 1],
    ],
  )
  assert.deepEqual(result.notes, [
    { code: 'refused-never-made', count: 1 },
    { code: 'still-open', count: 1 },
    { code: 'closes-without-open', count: 1 },
  ])
  assert.equal(result.account, undefined)
})

await import('./replay.phoenix.test')
await import('./replay-fetch.test')

console.log(`${count()} checks passed`)
