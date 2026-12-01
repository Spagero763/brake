import assert from 'node:assert/strict'
import {
  examinePhoenix,
  fromPhoenixTrades,
  isOnCurve,
  orderPhoenixFills,
  replayAccount,
  replayPhoenix,
  type AccountStep,
  type MoneyMove,
  type PhoenixCollateral,
  type PhoenixFill,
  type PhoenixFunding,
  type PhoenixHistory,
  type Replay,
  type ReplayRules,
  type TradeEvent,
} from './replay'
import { check, curve, fixture, WALLETS } from './replay.checks'

const HOUR = 3_600
const DAY = 86_400
const START = 20_000 * DAY
const cents = (value: number) => Math.round(value * 100) / 100

let made = 0

function fill(action: TradeEvent['action'], position: string, at: number, size: number, rest: Partial<TradeEvent>): AccountStep {
  return {
    fill: {
      time: START + at,
      action,
      position,
      market: 'SOL',
      side: 'long',
      size,
      collateral: 0,
      price: 100,
      pnl: 0,
      fee: 0,
      signature: `fill-${made++}`,
      ...rest,
    },
  }
}

const open = (position: string, at: number, size: number, rest: Partial<TradeEvent> = {}) => fill('increase', position, at, size, rest)
const close = (position: string, at: number, size: number, pnl: number, rest: Partial<TradeEvent> = {}) =>
  fill('decrease', position, at, size, { pnl, ...rest })
const liquidation = (position: string, at: number, size: number, pnl: number, rest: Partial<TradeEvent> = {}) =>
  fill('liquidation', position, at, size, { pnl, ...rest })
const move = (kind: MoneyMove['kind'], at: number, amount: number, rest: Partial<MoneyMove> = {}): AccountStep => ({
  move: { time: START + at, kind, amount, signature: `move-${made++}`, ...rest },
})
const deposit = (at: number, amount: number, rest: Partial<MoneyMove> = {}) => move('deposit', at, amount, rest)
const withdrawal = (at: number, amount: number) => move('withdrawal', at, amount)
const funding = (at: number, amount: number, market: string | null = 'SOL'): AccountStep => ({ funding: { time: START + at, market, amount } })

const verdicts = (result: Replay) => result.events.map((e) => e.verdict)
const note = (result: Replay, code: string) => result.notes.find((n) => n.code === code)

// Two real fills and the deposit that funded the second, as the venue returned them on 1 December.
const CLOSING_ROW = {
  userId: 24274563,
  traderId: 2701945,
  traderPdaIndex: 0,
  subaccountIndex: 1,
  marketSymbol: 'SOL',
  signature: '2RFJVB6Yziiwx3ojaJN6X5bPMtzBrN8g94JL9EuNJdVUtPK4GiXwhfuyKRNvGwfp7D8iiH4Cp95D743kK2jKUQ9X',
  fillId: 'f540358d-15be-35b3-9e83-fa0241c8dd9a',
  parentTwapId: null,
  timestamp: '2026-12-01T15:03:30Z',
  slot: 476209188,
  slotIndex: 392,
  eventIndex: 5,
  instructionIndex: 0,
  instructionType: 'PlaceMarketOrder',
  baseLotsBefore: '3.47',
  baseLotsAfter: '0',
  baseLotsDelta: '-3.47',
  virtualQuoteLotsBefore: '-255.1144',
  virtualQuoteLotsAfter: '0',
  virtualQuoteLotsDelta: '255.1144',
  price: '73.3',
  realizedPnl: '-0.7634',
  fees: '0.080121',
  liquidity: 'taker',
  orderSequenceNumber: null,
  splineSequenceNumber: 158271618,
  tradeType: 'market',
}
const OPENING_ROW = {
  ...CLOSING_ROW,
  signature: '2qQDWMvbCHQUqG6PRaGTEzz32mQKc9o3eVmEoivGf6JaBkj8y5hX2Z8ZaY6KweH64z93VfbnipbDCF39UwKGzaFX',
  fillId: '62e42226-6846-31ac-b5e9-201e970f5ef6',
  timestamp: '2026-12-01T15:03:54Z',
  slot: 476209299,
  slotIndex: 340,
  eventIndex: 6,
  instructionIndex: 2,
  baseLotsBefore: '0',
  baseLotsAfter: '-3.1',
  baseLotsDelta: '-3.1',
  virtualQuoteLotsBefore: '0',
  virtualQuoteLotsAfter: '227.044',
  virtualQuoteLotsDelta: '227.044',
  price: '73.24',
  realizedPnl: '0',
  fees: '0.071519',
  splineSequenceNumber: 158271785,
}
const DEPOSIT_ROW = {
  slot: 476209299,
  slotIndex: 340,
  eventIndex: 2,
  traderPdaIndex: 0,
  traderSubaccountIndex: 1,
  eventType: 'deposit',
  amount: 9790000,
  collateralAfter: 9790000,
  timestamp: '2026-12-01T15:03:54Z',
}

const fills = (steps: AccountStep[]) => steps.flatMap((step) => ('fill' in step ? [step.fill] : []))

check('a Phoenix opening row becomes an increase at its cost basis', () => {
  const { steps, read } = fromPhoenixTrades({ trades: [OPENING_ROW], collateral: [DEPOSIT_ROW] })
  assert.deepEqual(steps, [
    {
      move: {
        time: 1796137434,
        kind: 'deposit',
        amount: 9.79,
        signature: 'collateral:476209299:340:2',
        isolated: false,
        atLeast: 9.79,
      },
    },
    {
      fill: {
        time: 1796137434,
        action: 'increase',
        position: '1:SOL:0',
        market: 'SOL',
        side: 'short',
        size: 227.044,
        collateral: 0,
        price: 73.24,
        pnl: 0,
        fee: 0.071519,
        signature: OPENING_ROW.fillId,
        order: OPENING_ROW.signature,
        account: 1,
        maker: false,
        isolated: false,
      },
    },
  ])
  // funded in the slot it was opened in, which is how a wallet app trades
  assert.equal(read.routedFills, 1)
})

check('a closing row becomes a decrease of entry notional with its realised result', () => {
  const [carried, closing] = fills(fromPhoenixTrades({ trades: [CLOSING_ROW], collateral: [] }).steps)
  assert.equal(closing.action, 'decrease')
  assert.equal(closing.side, 'long')
  assert.equal(closing.size, 255.1144)
  assert.equal(closing.pnl, -0.7634)
  assert.equal(closing.fee, 0.080121)
  assert.equal(closing.flat, true)
  assert.equal(closing.position, carried.position)
  // 3.47 units closed at 73.3 against an entry of 255.1144 is the row's own figure
  assert.ok(Math.abs(3.47 * 73.3 - 255.1144 - closing.pnl) < 1e-9)
})

check('a history that starts inside a position carries it in at its recorded cost', () => {
  const { steps, read } = fromPhoenixTrades({ trades: [CLOSING_ROW], collateral: [] })
  const [carried] = fills(steps)
  assert.equal(read.carried, 1)
  assert.equal(carried.carried, true)
  assert.equal(carried.action, 'increase')
  assert.equal(carried.size, 255.1144)
  assert.ok(Math.abs(carried.price - 255.1144 / 3.47) < 1e-12)
  assert.equal(carried.fee, 0)
  const result = replayAccount(steps, { weeklyLoss: 1_000 })
  assert.equal(note(result, 'opens-outside-window')?.count, 1)
  assert.equal(result.caveats.closesWithoutOpen, 0)
  assert.equal(result.real.net, cents(-0.7634 - 0.080121))
})

check('rows are de-duplicated by fill id and put in slot order, whatever order pages arrive in', () => {
  const history = fixture(WALLETS.hurt)
  const once = orderPhoenixFills(history.trades)
  const shuffled = [...history.trades.slice(40), ...history.trades.slice(0, 60)].reverse()
  const again = orderPhoenixFills(shuffled)
  assert.equal(once.length, 113)
  assert.deepEqual(
    again.map((row) => row.fillId),
    once.map((row) => row.fillId),
  )
  for (let at = 1; at < once.length; at++) {
    const [a, b] = [once[at - 1], once[at]]
    assert.ok(a.slot < b.slot || (a.slot === b.slot && (a.slotIndex < b.slotIndex || (a.slotIndex === b.slotIndex && a.eventIndex < b.eventIndex))))
  }
  assert.deepEqual(fromPhoenixTrades({ ...history, trades: shuffled }), fromPhoenixTrades(history))
})

check('a flip from long to short in one row is a close and an open that share its fee', () => {
  const history = fixture(WALLETS.winner)
  const row = orderPhoenixFills(history.trades).find((r) => Number(r.baseLotsBefore) * Number(r.baseLotsAfter) < 0)!
  const { steps, read } = fromPhoenixTrades(history)
  const [closing, opening] = fills(steps).filter((event) => event.signature.startsWith(row.fillId))
  assert.equal(read.flips, 8)
  assert.equal(closing.signature, `${row.fillId}:close`)
  assert.equal(opening.signature, `${row.fillId}:open`)
  assert.equal(closing.flat, true)
  assert.notEqual(closing.position, opening.position)
  assert.notEqual(closing.side, opening.side)
  assert.equal(closing.size, Math.abs(Number(row.virtualQuoteLotsBefore)))
  assert.equal(opening.size, Math.abs(Number(row.virtualQuoteLotsAfter)))
  assert.equal(closing.pnl, Number(row.realizedPnl))
  assert.equal(opening.pnl, 0)
  assert.ok(Math.abs(closing.fee + opening.fee - Number(row.fees)) < 1e-12)
  assert.ok(Math.abs(closing.fee / opening.fee - closing.size / opening.size) < 1e-9)
})

check('a liquidation is told by its trade type, and a fired stop is an ordinary close', () => {
  const history = fixture(WALLETS.loser)
  const events = new Map(fills(fromPhoenixTrades(history).steps).map((event) => [event.signature, event]))
  const rows = orderPhoenixFills(history.trades)
  const forced = rows.filter((row) => row.tradeType === 'liquidation')
  const stops = rows.filter((row) => row.instructionType === 'ExecuteStopLoss')
  assert.ok(forced.length > 0 && stops.length > 0)
  for (const row of forced) assert.equal(events.get(row.fillId)!.action, 'liquidation')
  for (const row of stops) assert.notEqual(events.get(row.fillId)!.action, 'liquidation')
  // the wallet rested orders that other people's liquidations filled: those are not its own
  const others = rows.filter((row) => row.instructionType === 'LiquidateViaMarketOrder' && row.tradeType !== 'liquidation')
  for (const row of others) assert.notEqual(events.get(row.fillId)!.action, 'liquidation')
})

check('a partial liquidation leaves the rest of the position open and is counted once per transaction', () => {
  const history = fixture(WALLETS.loser)
  const { steps, read } = fromPhoenixTrades(history)
  const partial = fills(steps).filter((event) => event.action === 'liquidation' && event.flat === false)
  assert.ok(partial.length > 0)
  assert.equal(read.partialLiquidations, 4)
  const events = new Set(orderPhoenixFills(history.trades).filter((row) => row.tradeType === 'liquidation').map((row) => `${row.signature}|${row.subaccountIndex}|${row.marketSymbol}`))
  const outcome = replayPhoenix(history, { weeklyLoss: Infinity, lockHours: 0 })
  assert.equal(outcome.replay!.real.liquidations, events.size)
  assert.equal(note(outcome.replay!, 'partial-liquidations')?.count, 4)
})

check('collateral rows become deposits, withdrawals and transfers in dollars, in slot order with the fills', () => {
  const history = fixture(WALLETS.loser)
  const { steps } = fromPhoenixTrades(history)
  const moves = steps.flatMap((step) => ('move' in step ? [step.move] : []))
  assert.equal(moves.length, 366)
  assert.deepEqual(moves[0], { time: 1778295784, kind: 'deposit', amount: 100, signature: moves[0].signature, mainAfter: 100 })
  // 48.23 leaves the main subaccount for an isolated one in the slot the position opens in, and comes first
  const at = steps.findIndex((step) => 'move' in step && step.move.kind === 'transfer')
  const transfer = (steps[at] as { move: MoneyMove }).move
  const next = (steps[at + 1] as { fill: TradeEvent }).fill
  assert.equal(transfer.amount, 48.2304)
  assert.equal(transfer.mainAfter, 52.256358)
  assert.equal(next.action, 'increase')
  assert.equal(next.isolated, true)
  assert.equal(next.time, transfer.time)
  // without the trader route the transfer rows are dropped and nothing is called isolated
  const plain = fromPhoenixTrades({ ...history, transfers: false })
  assert.ok(plain.steps.every((step) => !('move' in step) || step.move.kind !== 'transfer'))
  assert.ok(fills(plain.steps).every((event) => event.isolated === false))
})

check('a withdrawal row that says nothing is left is not taken at its word', () => {
  const row = (eventType: string, amount: number, collateralAfter: number, slot: number): PhoenixCollateral => ({
    slot,
    slotIndex: 0,
    eventIndex: 0,
    traderSubaccountIndex: 0,
    eventType,
    amount,
    collateralAfter,
    timestamp: '2026-10-05T09:07:40Z',
  })
  const { steps } = fromPhoenixTrades({
    trades: [],
    collateral: [row('deposit', 500_000_000, 500_000_000, 1), row('withdrawal', 100_000_000, 0, 2), row('withdrawal', 100_000_000, 300_000_000, 3)],
  })
  const [first, second, third] = steps.map((step) => (step as { move: MoneyMove }).move)
  assert.equal(first.balanceAfter, 500)
  assert.equal(second.balanceAfter, undefined)
  assert.equal(third.balanceAfter, 300)
  const result = replayAccount(steps, { weeklyLoss: 1_000 })
  assert.equal(result.days[0].realAtRisk, 300)
  assert.equal(result.account!.unexplained, 0)
})

check('hourly funding is placed by market ahead of a fill in the same second, daily funding as the change over the day', () => {
  const rows: PhoenixFunding[] = [
    { timestamp: '2026-12-01T15:03:54Z', symbol: 'SOL', fundingPayment: '-0.25' },
    { timestamp: '2026-12-01T16:00:00Z', symbol: 'SOL', fundingPayment: '0.000000' },
    { timestamp: '2026-12-01T17:00:01Z', symbol: 'SOL', fundingPayment: '0.1' },
  ]
  const hourly = fromPhoenixTrades({ trades: [OPENING_ROW], collateral: [], funding: rows })
  assert.equal(hourly.read.funding, 'hourly')
  assert.deepEqual(
    hourly.steps.map((step) => ('funding' in step ? step.funding.amount : 'fill')),
    [-0.25, 'fill', 0.1],
  )
  const day = Date.parse('2026-12-01T00:00:00Z') / 1_000
  const daily = fromPhoenixTrades({
    trades: [OPENING_ROW],
    collateral: [],
    daily: [
      { startTime: day - DAY, endTime: day - 1, cumulativeFundingPayment: 0 },
      { startTime: day, endTime: day + DAY - 1, cumulativeFundingPayment: -0.4 },
      { startTime: day + DAY, endTime: day + 2 * DAY - 1, cumulativeFundingPayment: -0.1 },
    ],
  })
  assert.equal(daily.read.funding, 'daily')
  assert.equal(daily.read.fundingDays, 2)
  assert.deepEqual(
    daily.steps.flatMap((step) => ('funding' in step ? [[step.funding.time, step.funding.market, cents(step.funding.amount)]] : [])),
    [
      [day + DAY - 1, null, -0.4],
      [day + 2 * DAY - 1, null, 0.3],
    ],
  )
  const none = replayPhoenix({ trades: [OPENING_ROW], collateral: [DEPOSIT_ROW] }, { weeklyLoss: 100 })
  assert.equal(note(none.replay!, 'funding-missing')?.count, 1)
})

check('a deposit goes in up to the room left and the rest is kept out', () => {
  const result = replayAccount([deposit(0, 500)], { weeklyLoss: 200 })
  assert.deepEqual(
    result.account!.moves.map((m) => [m.verdict, m.amount]),
    [['limit', 200]],
  )
  assert.equal(result.account!.keptOut, 300)
  assert.deepEqual(note(result, 'deposits-kept-out'), { code: 'deposits-kept-out', count: 1, amount: 300 })
  assert.equal(result.days[0].atRisk, 200)
  assert.equal(result.days[0].room, 0)
  assert.equal(result.days[0].realAtRisk, 500)
})

check('an order is refused when the cushion the trader really kept behind it is more than the limit leaves', () => {
  const result = replayAccount(
    [
      deposit(0, 400),
      open('a', HOUR, 2_000),
      open('b', 2 * HOUR, 400),
      close('a', 3 * HOUR, 2_000, 200, { price: 110 }),
      close('b', 4 * HOUR, 400, -40, { price: 90 }),
    ],
    { weeklyLoss: 100 },
  )
  assert.deepEqual(verdicts(result), ['limit', 'allowed', 'ignored', 'allowed'])
  // 2,000 on 400 is 5x, and at 5x the account would have to hold 400
  assert.equal(result.refused[0].needed, 400)
  assert.equal(result.refused[0].room, 100)
  // the refused order would have won, and the replay says so without counting it
  assert.equal(result.refused[0].fate, 'closed')
  assert.equal(result.refused[0].result, 200)
  assert.equal(result.events[2].share, 0)
  assert.equal(result.events[2].result, 0)
  assert.equal(result.real.net, 160)
  assert.equal(result.replayed.net, -40)
  assert.equal(result.replayed.trades, 1)
  assert.equal(result.account!.difference.refused, 200)
})

check('every fill of one transaction gets the same answer', () => {
  const before = [deposit(0, 100), open('a', HOUR, 1_000)]
  const together = replayAccount([...before, open('b', 2 * HOUR, 300, { order: 'tx' }), open('b', 2 * HOUR, 2_000, { order: 'tx' })], { weeklyLoss: 60 })
  assert.deepEqual(verdicts(together), ['limit', 'limit', 'limit'])
  assert.equal(together.refused[1].needed, together.refused[2].needed)
  const apart = replayAccount([...before, open('b', 2 * HOUR, 300), open('b', 2 * HOUR, 2_000)], { weeklyLoss: 60 })
  assert.deepEqual(verdicts(apart), ['limit', 'allowed', 'limit'])
})

check('a position opened in part shares its close by size, each part from its own entry price', () => {
  const result = replayAccount(
    [deposit(0, 100), open('p', HOUR, 1_000), open('p', 2 * HOUR, 300, { price: 95 }), close('p', 3 * HOUR, 1_300, -10.53, { price: 98, flat: true })],
    { weeklyLoss: 60 },
  )
  assert.deepEqual(verdicts(result), ['limit', 'allowed', 'allowed'])
  assert.ok(Math.abs(result.events[2].share - 300 / 1_300) < 1e-12)
  // the kept part bought at 95 and sold at 98, the refused part bought at 100
  assert.equal(result.events[2].result, 9.47)
  assert.equal(result.replayed.net, 9.47)
  assert.equal(result.refused[0].result, -20)
  assert.equal(result.real.net, -10.53)
})

check('a liquidation locks for a day: no order, no deposit, and closing is never blocked', () => {
  const result = replayAccount(
    [
      deposit(0, 100),
      open('a', 0, 500),
      open('c', HOUR, 100),
      liquidation('a', 2 * HOUR, 500, -60, { fee: 1, flat: true }),
      deposit(3 * HOUR, 50),
      open('b', 3 * HOUR, 100),
      close('c', 4 * HOUR, 100, 5),
      open('d', 26 * HOUR - 1, 100),
      open('d', 26 * HOUR, 100),
    ],
    { weeklyLoss: 500 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'allowed', 'lock', 'allowed', 'lock', 'allowed'])
  assert.deepEqual(
    result.account!.moves.map((m) => [m.verdict, m.amount]),
    [
      ['allowed', 100],
      ['lock', 0],
    ],
  )
  assert.equal(result.refused[0].lockedUntil, START + 26 * HOUR)
  assert.deepEqual(result.locks, [{ from: START + 2 * HOUR, until: START + 26 * HOUR, cause: 'liquidation' }])
  assert.equal(result.replayed.liquidations, 1)
  // The program cannot tell what a liquidation left, so it books everything it had reserved. The venue hands back
  // the 39 that remained, which sits inside as plain balance with nothing counted against it.
  assert.equal(result.days[0].lost, 100)
  assert.equal(result.days[0].atRisk, 0)
  assert.equal(result.days[0].inside, 44)
  assert.equal(result.replayed.net, -56)
  assert.equal(result.account!.writtenOff, 100)
  assert.equal(result.account!.liquidationLoss, 61)
  assert.deepEqual(note(result, 'liquidation-writes-off'), { code: 'liquidation-writes-off', count: 1, amount: 100 })
})

check('a partial liquidation locks and leaves the rest to be closed later, and its rows are one liquidation', () => {
  const result = replayAccount(
    [
      deposit(0, 200),
      open('a', 0, 1_000),
      liquidation('a', HOUR, 200, -20, { price: 90, order: 'forced', flat: false }),
      liquidation('a', HOUR, 200, -20, { price: 90, order: 'forced', flat: false }),
      open('b', 2 * HOUR, 100),
      close('a', 3 * HOUR, 600, -12, { price: 98, flat: true }),
    ],
    { weeklyLoss: 1_000 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'allowed', 'lock', 'allowed'])
  assert.equal(result.real.liquidations, 1)
  assert.equal(result.replayed.liquidations, 1)
  assert.equal(result.events[4].share, 1)
  assert.equal(result.replayed.net, -52)
  assert.equal(result.days[0].liquidations, 1)
  assert.equal(result.days[0].lost, 200)
  assert.equal(result.days[0].unbooked, 0)
  assert.equal(result.account!.liquidationLoss, 40)
})

check('fees and funding are losses, in the totals and against the limit', () => {
  const result = replayAccount([deposit(0, 100), open('a', 0, 100, { fee: 0.5 }), funding(HOUR, -2), funding(2 * HOUR, 1)], { weeklyLoss: 1_000 })
  assert.deepEqual(result.replayed, { trades: 1, fees: 0.5, net: -1.5, liquidations: 0, worstSevenDays: -1.5, funding: -1 })
  assert.deepEqual(result.replayed, result.real)
  assert.equal(result.days[0].lost, 2.5)
  // the dollar of funding received is inside and not reserved until the next order or deposit
  assert.equal(result.days[0].atRisk, 97.5)
  assert.equal(result.days[0].inside, 98.5)
  assert.equal(result.days[0].room, 900)
})

check('funding on a position the replay holds part of is taken in the same part', () => {
  const result = replayAccount(
    [deposit(0, 100), open('p', HOUR, 1_000), open('p', 2 * HOUR, 250), funding(3 * HOUR, -4), funding(4 * HOUR, -1, 'BTC'), funding(5 * HOUR, -2, null)],
    { weeklyLoss: 60 },
  )
  assert.deepEqual(verdicts(result), ['limit', 'allowed'])
  // a fifth of the position is kept, and a market or a day with no better match falls back to the whole account
  assert.equal(result.real.funding, -7)
  assert.equal(result.replayed.funding, -1.4)
  assert.equal(result.account!.difference.funding, -5.6)
})

check('winnings never raise the ceiling', () => {
  const steps = [deposit(0, 100), open('a', 0, 500), close('a', HOUR, 500, 80, { price: 116 }), open('b', 2 * HOUR, 2_000)]
  const tight = replayAccount(steps, { weeklyLoss: 100 })
  assert.deepEqual(verdicts(tight), ['allowed', 'allowed', 'limit'])
  // the 80 stays inside and is not reserved, and the order that would lean on it is refused
  assert.equal(tight.days[0].atRisk, 100)
  assert.equal(tight.days[0].inside, 180)
  assert.equal(tight.days[0].realAtRisk, 180)
  assert.equal(tight.replayed.net, 80)
  assert.deepEqual(verdicts(replayAccount(steps, { weeklyLoss: 1_000 })), ['allowed', 'allowed', 'allowed'])
})

check('a position already open may give back winnings not yet banked without a loss being booked', () => {
  const before = [deposit(0, 100), open('a', 0, 500), close('a', HOUR, 250, 80, { price: 132 })]
  const within = replayAccount([...before, close('a', 2 * HOUR, 250, -60, { price: 76, flat: true })], { weeklyLoss: 100 })
  assert.deepEqual(verdicts(within), ['allowed', 'allowed', 'allowed'])
  assert.equal(within.days[0].lost, 0)
  assert.equal(within.days[0].atRisk, 100)
  assert.equal(within.days[0].inside, 120)
  assert.equal(within.days[0].unbooked, 60)
  assert.equal(within.replayed.net, 20)
  assert.deepEqual(note(within, 'winnings-given-back'), { code: 'winnings-given-back', count: 1, amount: 60 })
  assert.equal(within.account!.givenBack, 60)
  // past the winnings, the loss is a loss of what was moved in
  const beyond = replayAccount([...before, close('a', 2 * HOUR, 250, -120, { price: 52, flat: true })], { weeklyLoss: 100 })
  assert.equal(beyond.days[0].lost, 40)
  assert.equal(beyond.days[0].atRisk, 60)
  assert.equal(beyond.days[0].unbooked, 80)
  assert.equal(beyond.account!.givenBack, 80)
  assert.equal(beyond.replayed.net, -40)
})

check('winnings left inside back a new order only if they fit under the limit, and are then reserved in full', () => {
  const steps = [
    deposit(0, 300),
    open('a', 0, 500),
    open('c', HOUR, 100),
    close('c', 2 * HOUR, 100, 80, { price: 180, flat: true }),
    open('b', 3 * HOUR, 100),
    close('b', 4 * HOUR, 100, -30, { price: 70, flat: true }),
  ]
  // 100 goes in, the first order needs the whole 300 and is refused, the second fits and wins 80
  const tight = replayAccount(steps, { weeklyLoss: 100 })
  assert.deepEqual(verdicts(tight), ['limit', 'allowed', 'allowed', 'allowed', 'allowed'])
  // 180 inside does not fit under 100, so the 80 of winnings is taken out before the next order goes through
  assert.deepEqual(note(tight, 'excess-moved-out'), { code: 'excess-moved-out', count: 1, amount: 80 })
  assert.equal(tight.account!.excessMovedOut, 80)
  assert.equal(tight.days[0].lost, 30)
  assert.equal(tight.days[0].atRisk, 70)
  assert.equal(tight.days[0].inside, 70)
  assert.equal(tight.replayed.net, 50)
  // with room for them the winnings stay, are reserved by the order, and losing them after that is booked
  const roomy = replayAccount(steps, { weeklyLoss: 1_000 })
  assert.equal(note(roomy, 'excess-moved-out'), undefined)
  assert.equal(note(roomy, 'winnings-given-back'), undefined)
  assert.equal(roomy.days[0].lost, 30)
  assert.equal(roomy.days[0].atRisk, 350)
  assert.equal(roomy.days[0].inside, 350)
})

check('a deposit is refused while winnings inside already fill the limit', () => {
  const result = replayAccount([deposit(0, 100), open('a', 0, 500), close('a', HOUR, 500, 80, { price: 116, flat: true }), deposit(2 * HOUR, 50)], {
    weeklyLoss: 150,
  })
  // 180 is inside against a limit of 150, so nothing more goes in
  assert.deepEqual(
    result.account!.moves.map((m) => [m.verdict, m.amount]),
    [
      ['allowed', 100],
      ['limit', 0],
    ],
  )
  const fits = replayAccount([deposit(0, 100), open('a', 0, 500), close('a', HOUR, 500, 30, { price: 106, flat: true }), deposit(2 * HOUR, 50)], {
    weeklyLoss: 150,
  })
  // 130 inside leaves room for 20, and the deposit reserves the winnings with it
  assert.deepEqual(fits.account!.moves[1].amount, 20)
  assert.equal(fits.days[0].atRisk, 150)
})

check('a close the venue makes on its own writes the book off and locks, even at a profit', () => {
  const result = replayAccount(
    [deposit(0, 100), open('a', 0, 500), close('a', HOUR, 500, 40, { price: 108, flat: true, forced: true }), open('b', 2 * HOUR, 100)],
    { weeklyLoss: 500 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'lock'])
  assert.equal(result.replayed.liquidations, 0)
  assert.equal(result.days[0].lost, 100)
  assert.equal(result.days[0].atRisk, 0)
  assert.equal(result.days[0].inside, 140)
  assert.equal(result.replayed.net, 40)
  assert.deepEqual(result.locks, [{ from: START + HOUR, until: START + 25 * HOUR, cause: 'liquidation' }])
})

check('a fifth position is refused for want of a slot, not for the weekly limit', () => {
  const steps = [deposit(0, 1_000), ...['a', 'b', 'c', 'd', 'e'].map((name, at) => open(name, at * HOUR, 100)), open('a', 6 * HOUR, 100)]
  const result = replayAccount(steps, { weeklyLoss: 10_000 })
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'allowed', 'allowed', 'limit', 'allowed'])
  assert.equal(result.refused[0].slots, true)
  assert.deepEqual(note(result, 'position-slots'), { code: 'position-slots', count: 1 })
  assert.equal(note(result, 'close-calls'), undefined)
  assert.deepEqual(verdicts(replayAccount(steps, { weeklyLoss: 10_000, maxPositions: 5 })), Array(6).fill('allowed'))
  assert.throws(() => replayAccount(steps, { weeklyLoss: 10_000, maxPositions: 0 }))
})

check('a loss larger than the cash inside is capped, closes the account out and locks it', () => {
  const result = replayAccount(
    [
      deposit(0, 300),
      open('a', 0, 60, { side: 'short' }),
      open('c', 0, 40),
      close('a', HOUR, 60, -150, { side: 'short', price: 350 }),
      open('d', 2 * HOUR, 10),
      close('c', 3 * HOUR, 40, 10, { price: 125 }),
    ],
    { weeklyLoss: 100 },
  )
  assert.deepEqual(verdicts(result), ['allowed', 'allowed', 'allowed', 'lock', 'ignored'])
  assert.equal(result.events[2].result, -100)
  assert.equal(result.replayed.net, -100)
  assert.equal(result.real.net, -140)
  assert.equal(result.replayed.liquidations, 1)
  assert.equal(result.real.liquidations, 0)
  assert.deepEqual(result.locks, [{ from: START + HOUR, until: START + 25 * HOUR, cause: 'loss-capped' }])
  assert.deepEqual(note(result, 'losses-capped'), { code: 'losses-capped', count: 1, amount: 50 })
  assert.deepEqual(result.account!.difference, { refused: 0, closedOut: 10, funding: 0, capped: 50 })
  assert.equal(result.days[0].lost, 100)
  assert.equal(result.days[0].atRisk, 0)
})

check('a withdrawal takes the same fraction out of the replayed account', () => {
  const result = replayAccount([deposit(0, 400), withdrawal(HOUR, 100)], { weeklyLoss: 100 })
  assert.equal(result.account!.moves[1].amount, 25)
  assert.equal(result.days[0].atRisk, 75)
  assert.equal(result.days[0].realAtRisk, 300)
})

check('cash below the least the venue would take is value the record does not show', () => {
  const result = replayAccount([deposit(0, 10), open('a', 0, 1_000), close('a', HOUR, 1_000, 30, { price: 103 })], { weeklyLoss: 1_000 })
  assert.deepEqual(verdicts(result), ['allowed', 'allowed'])
  // the note carries the share of the realised result that rests on it, for the page to show
  assert.deepEqual(note(result, 'collateral-off-record'), { code: 'collateral-off-record', count: 1, amount: 15, share: 1 })
  assert.equal(result.account!.offRecordShare, 1)
  assert.equal(result.account!.offRecordNotional, 1)
  assert.equal(result.account!.offRecordNet, 30)
})

check('cash set aside in an isolated subaccount stands behind its own position only', () => {
  const position = { isolated: true, price: 94.8 }
  const pots = replayAccount([deposit(0, 100, { mainAfter: 100 }), move('transfer', HOUR, 48, { mainAfter: 52 }), open('i', HOUR, 346, position)], {
    weeklyLoss: 60,
  })
  assert.deepEqual(verdicts(pots), ['allowed'])
  assert.equal(pots.days[0].atRisk, 60)
  // 346 on the 48 that was moved across is 7.2x, and the 52 left idle is no part of it
  const tighter = replayAccount([deposit(0, 100, { mainAfter: 100 }), move('transfer', HOUR, 48, { mainAfter: 52 }), open('i', HOUR, 346, position)], {
    weeklyLoss: 40,
  })
  assert.deepEqual(verdicts(tighter), ['limit'])
  assert.equal(tighter.refused[0].needed, 48)
  // with no transfer on record the whole account is taken to stand behind it
  const onePot = replayAccount([deposit(0, 100), open('i', HOUR, 346, { price: 94.8 })], { weeklyLoss: 60 })
  assert.deepEqual(verdicts(onePot), ['limit'])
  assert.equal(onePot.refused[0].needed, 100)
})

check('money that comes back from a flat isolated subaccount leaves nothing behind', () => {
  const result = replayAccount(
    [
      deposit(0, 100, { mainAfter: 100 }),
      move('transfer', HOUR, 50, { mainAfter: 50 }),
      open('i', HOUR, 500, { isolated: true }),
      close('i', 2 * HOUR, 500, -10, { isolated: true, price: 98, flat: true }),
      // the venue hands back less than the rows explain: a fee no row carries
      move('transfer', 2 * HOUR, -39.5, { mainAfter: 89.5 }),
    ],
    { weeklyLoss: 1_000, lockHours: 0 },
  )
  assert.equal(result.days[0].realAtRisk, 89.5)
  assert.equal(result.days[0].atRisk, 89.5)
  assert.deepEqual(note(result, 'collateral-unexplained'), { code: 'collateral-unexplained', count: 1, amount: 0.5 })
  assert.equal(result.real.net, -10)
})

check('the leverage cap is judged on notional against the cash inside', () => {
  const steps = [deposit(0, 100), open('a', 0, 1_000)]
  assert.deepEqual(verdicts(replayAccount(steps, { weeklyLoss: 1_000, maxLeverage: 5 })), ['leverage'])
  assert.deepEqual(verdicts(replayAccount(steps, { weeklyLoss: 1_000, maxLeverage: 20 })), ['allowed'])
})

check('a loss leaves the window when its bucket is reused on the eighth day', () => {
  const result = replayAccount(
    [deposit(0, 100), open('a', 0, 100), close('a', HOUR, 100, -80, { price: 20 }), deposit(7 * DAY + 23 * HOUR, 50), deposit(8 * DAY, 50)],
    { weeklyLoss: 100 },
  )
  assert.deepEqual(
    result.account!.moves.map((m) => [m.verdict, m.amount]),
    [
      ['allowed', 100],
      ['limit', 0],
      ['allowed', 50],
    ],
  )
  assert.deepEqual(
    result.days.map((d) => d.lost),
    [80, 80, 80, 80, 80, 80, 80, 80, 0],
  )
})

check('an order decided by less than a hundredth of the limit is counted as a close call', () => {
  const steps = [deposit(0, 100), open('a', 0, 500)]
  assert.equal(note(replayAccount(steps, { weeklyLoss: 100.5 }), 'close-calls')?.count, 1)
  assert.deepEqual(verdicts(replayAccount(steps, { weeklyLoss: 99.5 })), ['limit'])
  assert.equal(note(replayAccount(steps, { weeklyLoss: 99.5 }), 'close-calls')?.count, 1)
  assert.equal(note(replayAccount(steps, { weeklyLoss: 150 }), 'close-calls'), undefined)
})

check('a program-owned address, a market maker and a history cut at the cap are declined, not replayed', () => {
  const history = fixture(WALLETS.hurt)
  const rules = { weeklyLoss: 200 }
  assert.deepEqual(replayPhoenix({ ...history, wallet: curve().off[0] }, rules).declined, { reason: 'program-owned' })
  assert.deepEqual(replayPhoenix({ trades: [], collateral: [] }, rules).declined, { reason: 'empty' })
  assert.deepEqual(replayPhoenix({ ...history, stopped: 'cap' }, rules).declined, { reason: 'too-many-fills', fills: 113 })

  const resting = Array.from({ length: 200 }, (_, at) => ({ ...OPENING_ROW, fillId: `resting-${at}`, liquidity: at < 160 ? 'maker' : 'taker' }))
  assert.deepEqual(examinePhoenix({ trades: resting, collateral: [] }), { reason: 'market-maker', fills: 200, makerShare: 0.8, structural: false })
  assert.equal(examinePhoenix({ trades: resting.slice(0, 199), collateral: [] }), null)
  assert.equal(examinePhoenix({ trades: resting.slice(1), collateral: [] }), null)
  // the venue's own flags say so with a single fill
  assert.deepEqual(examinePhoenix({ ...history, account: { takerFeeMultiplier: 0 } })?.reason, 'market-maker')
  assert.deepEqual(examinePhoenix({ ...history, account: { flags: 63 } })?.reason, 'market-maker')
  assert.equal(examinePhoenix({ ...history, account: { makerFeeMultiplier: 0.9, takerFeeMultiplier: 0.9, flags: 62 } }), null)
  assert.equal(replayPhoenix(history, rules).declined, null)
})

check('a wallet that traded on value the record does not show is declined', () => {
  const outcome = replayPhoenix(fixture(WALLETS.offRecord), { weeklyLoss: 200 })
  assert.equal(outcome.replay, null)
  assert.equal(outcome.declined?.reason, 'collateral-off-record')
  // its only deposit is logged twelve seconds after its last fill, a liquidation
  assert.ok(outcome.declined?.reason === 'collateral-off-record' && outcome.declined.share > 0.9)
})

check('an address is told on or off the curve the way the chain tells it', () => {
  const labelled = curve()
  for (const address of labelled.on) assert.equal(isOnCurve(address), true, address)
  for (const address of labelled.off) assert.equal(isOnCurve(address), false, address)
  assert.equal(isOnCurve('not an address'), null)
  assert.equal(isOnCurve(WALLETS.loser.slice(0, 20)), null)
  for (const wallet of Object.values(WALLETS)) assert.equal(isOnCurve(wallet), true)
})

check('market makers on one market and resting fills are named', () => {
  const taker = (at: number): PhoenixFill => ({ ...OPENING_ROW, fillId: `taker-${at}`, slot: OPENING_ROW.slot + at })
  const maker = (at: number): PhoenixFill => ({ ...OPENING_ROW, fillId: `maker-${at}`, slot: OPENING_ROW.slot + 100 + at, marketSymbol: 'QQQ', liquidity: 'maker' })
  const { read } = fromPhoenixTrades({ trades: [...Array.from({ length: 30 }, (_, at) => taker(at)), ...Array.from({ length: 20 }, (_, at) => maker(at))], collateral: [] })
  assert.equal(read.makerFills, 20)
  assert.deepEqual(read.providerMarkets, ['QQQ'])
})

const LIMITS = [25, 50, 200, 1_000, 5_000]
const REAL: string[] = [WALLETS.loser, WALLETS.winner, WALLETS.middling, WALLETS.hurt]
const histories = new Map(REAL.map((wallet) => [wallet, fixture(wallet)]))
const replayed = (wallet: string, rules: ReplayRules) => {
  const outcome = replayPhoenix(histories.get(wallet)!, rules)
  assert.equal(outcome.declined, null, wallet)
  return outcome.replay!
}

function rowSums(history: PhoenixHistory) {
  const rows = orderPhoenixFills(history.trades)
  let results = 0
  let fees = 0
  let opens = 0
  for (const row of rows) {
    results += Number(row.realizedPnl) - Number(row.fees)
    fees += Number(row.fees)
    const [before, after] = [Number(row.baseLotsBefore), Number(row.baseLotsAfter)]
    if (before * after < 0 || Math.abs(after) > Math.abs(before)) opens += 1
  }
  const funding = (history.funding ?? []).reduce((sum, row) => sum + Number(row.fundingPayment), 0)
  return { results, fees, opens, funding }
}

function assertWithinLimit(result: Replay, limit: number, label: string) {
  // the books: what was lost of the money moved in over the window, plus what is still reserved
  for (const day of result.days) assert.ok(day.lost + day.atRisk <= limit + 0.011, `${label} books ${day.lost} + ${day.atRisk} on ${day.day}`)
  // The cash: no run of seven days loses more than the limit, once losses the program does not book on the day are
  // set aside. Those are winnings never banked, and balance it had already written off.
  for (let from = 0; from < result.days.length; from++) {
    let run = 0
    for (let to = from; to < Math.min(result.days.length, from + 7); to++) {
      run += result.days[to].net + result.days[to].unbooked!
      assert.ok(run >= -limit - 0.07, `${label} seven days from ${result.days[from].day}: ${run}`)
    }
  }
}

function assertNothingBothWays(result: Replay, label: string) {
  const listed = new Set(result.refused.map((trade) => trade.index))
  let through = 0
  result.events.forEach((entry, at) => {
    const refusal = entry.verdict === 'limit' || entry.verdict === 'lock' || entry.verdict === 'leverage'
    assert.equal(listed.has(at), refusal, `${label} event ${at}`)
    if (refusal || entry.verdict === 'ignored') {
      assert.equal(entry.share, 0, `${label} event ${at}`)
      assert.equal(entry.result, 0, `${label} event ${at}`)
    }
    if (refusal) assert.equal(entry.event.action, 'increase')
    if (entry.event.action === 'increase' && entry.verdict === 'allowed') through += 1
  })
  assert.equal(result.replayed.trades, through, label)
  assert.equal(result.real.trades, result.events.filter((entry) => entry.event.action === 'increase').length, label)
}

function assertReconciles(result: Replay, label: string) {
  const fromRows = result.events.reduce((sum, entry) => sum + (entry.result ?? 0), 0) + (result.replayed.funding ?? 0)
  // each row is rounded to the cent before it is added up here
  assert.ok(Math.abs(fromRows - result.replayed.net) <= 0.005 * result.events.length + 0.02, `${label} rows ${fromRows} against ${result.replayed.net}`)
  const { refused, closedOut, funding: unfunded, capped } = result.account!.difference
  assert.ok(Math.abs(result.real.net - result.replayed.net - (refused + closedOut + unfunded - capped)) < 0.05, `${label} difference`)
}

function assertLocksHold(result: Replay, label: string) {
  const locked = (time: number) => result.locks.some((lock) => time >= lock.from && time < lock.until)
  for (const entry of result.events) {
    if (entry.event.action !== 'increase') continue
    if (entry.verdict === 'lock') assert.ok(locked(entry.event.time), `${label} lock refusal outside a lock`)
    if (entry.verdict === 'allowed' && !entry.event.order) assert.ok(!locked(entry.event.time), `${label} open let through inside a lock`)
  }
  for (const trade of result.refused) {
    // a later liquidation can stretch the lock a refusal fell in, so its end is no earlier than the one the refusal saw
    if (trade.reason === 'lock') assert.ok(result.locks.some((lock) => lock.from < trade.lockedUntil! && trade.lockedUntil! <= lock.until), `${label} lock end`)
  }
  for (let at = 1; at < result.locks.length; at++) assert.ok(result.locks[at - 1].until < result.locks[at].from, `${label} locks overlap`)
}

check('real wallets: the real totals are the sums of the rows, to the cent', () => {
  for (const wallet of REAL) {
    const history = histories.get(wallet)!
    const sums = rowSums(history)
    const result = replayed(wallet, { weeklyLoss: 200 })
    assert.equal(result.real.fees, cents(sums.fees), wallet)
    assert.equal(result.real.trades, sums.opens, wallet)
    if (history.funding) {
      assert.equal(result.real.funding, cents(sums.funding), wallet)
      assert.equal(result.real.net, cents(sums.results + sums.funding), wallet)
    } else {
      assert.equal(result.real.net, cents(sums.results + result.real.funding!), wallet)
    }
  }
})

check('real wallets: with no limit and no lock the replay gives back the real result to the cent', () => {
  for (const wallet of REAL) {
    const result = replayed(wallet, { weeklyLoss: Infinity, lockHours: 0, maxPositions: Infinity })
    assert.deepEqual(result.replayed, result.real, wallet)
    assert.equal(result.refused.length, 0, wallet)
    assert.ok(result.events.every((entry) => entry.verdict === 'allowed' && entry.share === 1), wallet)
    assert.deepEqual(result.account!.difference, { refused: 0, closedOut: 0, funding: 0, capped: 0 }, wallet)
    assert.equal(result.account!.keptOut, 0, wallet)
    for (const day of result.days) {
      // the two sets of books are added up separately, so a figure on a half cent can round either way
      assert.ok(Math.abs(day.atRisk - day.realAtRisk) < 0.011, `${wallet} ${day.day}`)
      assert.ok(Math.abs(day.lost - day.realLost) < 0.011, `${wallet} ${day.day}`)
      assert.equal(day.net, day.realNet, wallet)
    }
  }
})

check('real wallets: the replayed loss in any seven days never exceeds the limit', () => {
  for (const wallet of REAL) for (const limit of LIMITS) assertWithinLimit(replayed(wallet, { weeklyLoss: limit }), limit, `${wallet} at ${limit}`)
})

check('real wallets: no fill is both refused and counted', () => {
  for (const wallet of REAL) for (const limit of LIMITS) assertNothingBothWays(replayed(wallet, { weeklyLoss: limit }), `${wallet} at ${limit}`)
})

check('real wallets: the replayed total is the sum of its rows, and the gap to the real one is accounted for', () => {
  for (const wallet of REAL) for (const limit of LIMITS) assertReconciles(replayed(wallet, { weeklyLoss: limit }), `${wallet} at ${limit}`)
})

check('real wallets: the real side does not move with the limit', () => {
  for (const wallet of REAL) {
    const [first, ...rest] = LIMITS.map((limit) => replayed(wallet, { weeklyLoss: limit }))
    for (const other of rest) {
      assert.deepEqual(other.real, first.real, wallet)
      assert.deepEqual(
        other.days.map((day) => [day.realAtRisk, day.realLost, day.realNet, day.realLiquidations]),
        first.days.map((day) => [day.realAtRisk, day.realLost, day.realNet, day.realLiquidations]),
        wallet,
      )
    }
  }
})

check('real wallets: every lock refusal sits inside a reported lock', () => {
  for (const wallet of REAL) for (const limit of LIMITS) assertLocksHold(replayed(wallet, { weeklyLoss: limit }), `${wallet} at ${limit}`)
})

check('real wallets: a limit that binds nothing leaves the result alone, and no limit ever books more than itself in a window', () => {
  for (const wallet of REAL) {
    const free = replayed(wallet, { weeklyLoss: 1e9, lockHours: 0, maxPositions: Infinity })
    assert.deepEqual(free.replayed, free.real, wallet)
    for (const limit of LIMITS) {
      const result = replayed(wallet, { weeklyLoss: limit })
      const booked = result.days.reduce((most, day) => Math.max(most, day.lost), 0)
      assert.ok(booked <= limit + 0.011, `${wallet} at ${limit}`)
    }
  }
})

check('with funding left out, a separate per-position replay of the same wallet is matched to the cent', () => {
  const outcome = replayPhoenix({ ...histories.get(WALLETS.hurt)!, funding: undefined }, { weeklyLoss: 200 })
  assert.deepEqual(outcome.replay!.real, { trades: 57, fees: 60.8, net: 60.59, liquidations: 0, worstSevenDays: -145.32, funding: 0 })
  assert.deepEqual(outcome.replay!.replayed, { trades: 17, fees: 15.18, net: -163.34, liquidations: 0, worstSevenDays: -82.45, funding: 0 })
  // with funding in, one order on 2 July fits under the ceiling by cents, and the replay counts it as a close call
  const withFunding = replayed(WALLETS.hurt, { weeklyLoss: 200 })
  assert.equal(withFunding.replayed.trades, 18)
  assert.ok((note(withFunding, 'close-calls')?.count ?? 0) > 0)
})

function mulberry(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

const six = (value: number) => Math.round(value * 1e6) / 1e6

/** A made-up wallet in the venue's own row format: opens, adds, partial closes, flips, liquidations, funding and money moves. */
function generated(seed: number): PhoenixHistory {
  const random = mulberry(seed)
  const pots = seed % 2 === 1
  const prices: Record<string, number> = { SOL: 100, BTC: 60_000, ETH: 2_500 }
  const held = new Map<string, { base: number; cost: number }>()
  const trades: PhoenixFill[] = []
  const collateral: PhoenixCollateral[] = []
  const hourly: PhoenixFunding[] = []
  let time = START + Math.floor(random() * DAY)
  let slot = 400_000_000
  let index = 0
  let main = 0
  let serial = 0
  const stamp = () => new Date(time * 1_000).toISOString().replace('.000Z', 'Z')
  const money = (eventType: string, amount: number, sub = 0, after = main) =>
    collateral.push({
      slot,
      slotIndex: 0,
      eventIndex: index++,
      traderSubaccountIndex: sub,
      eventType,
      amount: Math.round(amount * 1e6),
      // the venue says zero on some withdrawals whatever is left
      collateralAfter: eventType === 'withdrawal' && random() < 0.3 ? 0 : Math.max(0, Math.round(after * 1e6)),
      timestamp: stamp(),
    })

  const trade = (sub: number, market: string, delta: number, tradeType: string, signature: string) => {
    const key = `${sub}:${market}`
    const before = held.get(key) ?? { base: 0, cost: 0 }
    const price = six(prices[market])
    let after = six(before.base + delta)
    if (Math.abs(after) < 1e-6) after = 0
    const moved = Math.abs(after - before.base)
    let cost = before.cost
    let pnl = 0
    if (before.base * after < 0) {
      pnl = Math.sign(before.base) * (Math.abs(before.base) * price - before.cost)
      cost = six(Math.abs(after) * price)
    } else if (Math.abs(after) > Math.abs(before.base)) {
      cost = six(before.cost + moved * price)
    } else {
      const removed = after === 0 ? before.cost : six((before.cost * moved) / Math.abs(before.base))
      pnl = Math.sign(before.base) * (moved * price - removed)
      cost = six(before.cost - removed)
    }
    const fee = six(moved * price * 0.00035)
    const quote = (base: number, value: number) => String(base > 0 ? -value : value)
    trades.push({
      fillId: `generated-${seed}-${serial++}`,
      signature,
      timestamp: stamp(),
      slot,
      slotIndex: 0,
      eventIndex: index++,
      marketSymbol: market,
      subaccountIndex: sub,
      baseLotsBefore: String(before.base),
      baseLotsAfter: String(after),
      virtualQuoteLotsBefore: quote(before.base, before.cost),
      virtualQuoteLotsAfter: quote(after, cost),
      virtualQuoteLotsDelta: String(six(Math.abs(cost - before.cost))),
      price: String(price),
      realizedPnl: String(six(pnl)),
      fees: String(fee),
      liquidity: random() < 0.15 ? 'maker' : 'taker',
      tradeType,
    })
    if (sub === 0) main += six(pnl) - fee
    if (after === 0) held.delete(key)
    else held.set(key, { base: after, cost })
  }

  const count = 20 + Math.floor(random() * 60)
  for (let step = 0; step < count; step++) {
    time += 1 + Math.floor(random() * 9 * HOUR)
    slot += 1 + Math.floor(random() * 500)
    index = 0
    for (const market of Object.keys(prices)) prices[market] *= 1 + (random() - 0.5) * 0.08
    const roll = random()
    if (main < 20 || roll < 0.1) {
      const amount = 50 + Math.floor(random() * 400)
      main += amount
      money('deposit', amount)
      continue
    }
    if (roll < 0.16 && main > 60) {
      const amount = six(main * (0.1 + random() * 0.8))
      main -= amount
      money('withdrawal', amount)
      continue
    }
    if (roll < 0.26 && held.size > 0) {
      const symbol = [...held.keys()][Math.floor(random() * held.size)].split(':')[1]
      hourly.push({ timestamp: stamp(), symbol, fundingPayment: String(six((random() - 0.6) * 3)) })
      continue
    }
    const market = Object.keys(prices)[Math.floor(random() * 3)]
    const sub = pots && random() < 0.5 ? 1 + Math.floor(random() * 2) : 0
    const position = held.get(`${sub}:${market}`)
    const signature = `tx-${seed}-${step}`
    if (!position) {
      const notional = 20 + random() * 1_500
      const units = six((random() < 0.5 ? 1 : -1) * (notional / prices[market]))
      if (sub > 0 && random() < 0.85) {
        // most isolated positions are funded from the main subaccount in the slot they open in
        const across = six(Math.min(Math.max(0, main), notional / (2 + random() * 20)))
        main -= across
        money('transfer', -across)
      }
      if (random() < 0.3) {
        trade(sub, market, six(units * 0.4), 'market', signature)
        trade(sub, market, six(units * 0.6), 'market', signature)
      } else {
        trade(sub, market, units, 'market', signature)
      }
      continue
    }
    const way = random()
    if (way < 0.2) trade(sub, market, six(position.base * (0.2 + random())), 'limit', signature)
    else if (way < 0.45) trade(sub, market, six(-position.base * (0.1 + random() * 0.8)), 'market', signature)
    else if (way < 0.7) trade(sub, market, -position.base, 'market', signature)
    else if (way < 0.8) trade(sub, market, six(-position.base * (1.2 + random())), 'market', signature)
    else if (way < 0.9) trade(sub, market, six(-position.base * 0.5), 'liquidation', signature)
    else {
      trade(sub, market, six(-position.base * 0.5), 'liquidation', signature)
      trade(sub, market, -(held.get(`${sub}:${market}`)?.base ?? 0), 'liquidation', signature)
    }
    if (sub > 0 && !held.has(`${sub}:${market}`) && random() < 0.8) {
      const back = six(5 + random() * 100)
      main += back
      money('transfer', back)
    }
  }
  return { trades, collateral, funding: hourly, transfers: pots }
}

const SEEDS = Array.from({ length: 300 }, (_, at) => at + 1)
const limitFor = (seed: number) => [15, 60, 250, 900, 4_000][seed % 5]

check('generated histories: the generator makes every awkward case', () => {
  const seen = { flips: 0, partial: 0, refused: 0, locks: 0, capped: 0, offRecord: 0, isolated: 0, keptOut: 0, shared: 0 }
  for (const seed of SEEDS) {
    const { steps, read } = fromPhoenixTrades(generated(seed))
    const result = replayAccount(steps, { weeklyLoss: limitFor(seed) })
    seen.flips += read.flips
    seen.partial += read.partialLiquidations
    seen.refused += result.refused.length
    seen.locks += result.locks.length
    seen.capped += note(result, 'losses-capped')?.count ?? 0
    seen.offRecord += note(result, 'collateral-off-record')?.count ?? 0
    seen.keptOut += note(result, 'deposits-kept-out')?.count ?? 0
    seen.isolated += fills(steps).filter((event) => event.isolated).length
    seen.shared += result.events.filter((entry) => entry.share > 0 && entry.share < 1).length
  }
  for (const [what, times] of Object.entries(seen)) assert.ok(times > 20, `${what} came up ${times} times`)
})

check('generated histories: the replayed loss in any seven days never exceeds the limit', () => {
  for (const seed of SEEDS) {
    const { steps } = fromPhoenixTrades(generated(seed))
    for (const limit of [limitFor(seed), limitFor(seed + 2)]) assertWithinLimit(replayAccount(steps, { weeklyLoss: limit }), limit, `seed ${seed} at ${limit}`)
  }
})

check('generated histories: no fill is both refused and counted, and every lock refusal sits inside a lock', () => {
  for (const seed of SEEDS) {
    const result = replayAccount(fromPhoenixTrades(generated(seed)).steps, { weeklyLoss: limitFor(seed) })
    assertNothingBothWays(result, `seed ${seed}`)
    assertLocksHold(result, `seed ${seed}`)
  }
})

check('generated histories: totals are the sums of their rows, and the gap to the real result is accounted for', () => {
  for (const seed of SEEDS) {
    const history = generated(seed)
    const sums = rowSums(history)
    const result = replayAccount(fromPhoenixTrades(history).steps, { weeklyLoss: limitFor(seed) })
    assert.ok(Math.abs(result.real.net - (sums.results + sums.funding)) < 0.006, `seed ${seed} real ${result.real.net}`)
    assert.ok(Math.abs(result.real.fees - sums.fees) < 0.006, `seed ${seed} fees`)
    assert.equal(result.real.trades, sums.opens, `seed ${seed}`)
    assertReconciles(result, `seed ${seed}`)
  }
})

check('generated histories: with no limit and no lock the replay gives back the real result to the cent', () => {
  for (const seed of SEEDS) {
    const result = replayAccount(fromPhoenixTrades(generated(seed)).steps, { weeklyLoss: Infinity, lockHours: 0, maxPositions: Infinity })
    assert.deepEqual(result.replayed, result.real, `seed ${seed}`)
    assert.equal(result.refused.length, 0, `seed ${seed}`)
    for (const day of result.days) assert.ok(Math.abs(day.atRisk - day.realAtRisk) < 0.011 && Math.abs(day.lost - day.realLost) < 0.011, `seed ${seed} ${day.day}`)
  }
})

check('generated histories: pages in any order, with rows repeated, replay the same', () => {
  for (const seed of SEEDS.slice(0, 60)) {
    const history = generated(seed)
    const random = mulberry(seed * 7)
    const muddled = (rows: PhoenixFill[]) => [...rows, ...rows.filter(() => random() < 0.2)].sort(() => random() - 0.5)
    const again = { ...history, trades: muddled(history.trades), collateral: [...history.collateral].reverse() }
    const rules = { weeklyLoss: limitFor(seed) }
    assert.deepEqual(replayAccount(fromPhoenixTrades(again).steps, rules), replayAccount(fromPhoenixTrades(history).steps, rules), `seed ${seed}`)
  }
})

check('generated histories: the real side does not move with the limit', () => {
  for (const seed of SEEDS.slice(0, 100)) {
    const { steps } = fromPhoenixTrades(generated(seed))
    const [tight, loose] = [replayAccount(steps, { weeklyLoss: 20 }), replayAccount(steps, { weeklyLoss: 2_000 })]
    assert.deepEqual(tight.real, loose.real, `seed ${seed}`)
    assert.deepEqual(
      tight.days.map((day) => [day.realAtRisk, day.realLost, day.realNet]),
      loose.days.map((day) => [day.realAtRisk, day.realLost, day.realNet]),
      `seed ${seed}`,
    )
  }
})
