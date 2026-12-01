import assert from 'node:assert/strict'
import { examinePhoenix, orderPhoenixFills, replayPhoenix, type PhoenixHistory } from './replay'
import { detectVenues, fetchPhoenixHistory, FetchFailed, type FetchProgress } from './replay-fetch'
import { checkLater, curve, fixture, WALLETS } from './replay.checks'

interface Served {
  /** Rows to a page. The venue's own is 1,000. */
  page?: number
  /** Fills and collateral rows a page repeats from the one before. Funding rows carry no id to tell a repeat by, so they are served clean. */
  overlap?: number
  /** Which requests, counted from one, are answered 429. */
  busy?: number[]
  retryAfter?: string | null
  /** What the other venue says it holds for the wallet. */
  jupiter?: number | 'down'
  broken?: 'status' | 'body' | 'network' | 'wallet'
}

/** Stands in for both venues, answering in the shapes their public endpoints use. */
function serve(history: PhoenixHistory, served: Served = {}) {
  const size = served.page ?? 1_000
  const calls: string[] = []
  const newestFirst = [...orderPhoenixFills(history.trades)].reverse()
  const collateral = [...history.collateral].sort((a, b) => b.slot - a.slot || b.slotIndex - a.slotIndex || b.eventIndex - a.eventIndex)
  const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
  const paged = (rows: unknown[], url: URL, name: string, key: 'data' | 'events') => {
    const from = Number(url.searchParams.get(name) ?? 0)
    const to = from + size
    const hasMore = to < rows.length
    const repeated = key === 'data' ? (served.overlap ?? 0) : 0
    return answer({ [key]: rows.slice(Math.max(0, from - repeated), to), hasMore, ...(hasMore ? { nextCursor: String(to) } : {}) })
  }
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    calls.push(url.pathname + url.search)
    if (served.broken === 'network') throw new TypeError('fetch failed')
    if (served.busy?.includes(calls.length)) return answer({}, 429, served.retryAfter === null ? {} : { 'retry-after': served.retryAfter ?? '2' })
    if (served.broken === 'status') return answer({}, 503)
    if (served.broken === 'wallet') return answer({ error: 'Invalid user pubkey format' }, 400)
    if (served.broken === 'body') return new Response('<html>', { status: 200 })
    if (url.host === 'perps-api.jup.ag') {
      if (served.jupiter === 'down') return answer({}, 502)
      return answer({ dataList: served.jupiter ? [{}] : [], count: served.jupiter ?? 0 })
    }
    if (url.pathname.endsWith('/trades-history')) return paged(newestFirst, url, 'cursor', 'data')
    if (url.pathname.startsWith('/v1/users/') && url.pathname.endsWith('/collateral-history')) {
      return paged(collateral.filter((row) => row.eventType !== 'transfer'), url, 'nextCursor', 'data')
    }
    if (url.pathname.endsWith('/collateral-history')) {
      return paged(collateral.filter((row) => row.traderSubaccountIndex === 0), url, 'nextCursor', 'data')
    }
    if (url.pathname.endsWith('/funding-history')) return paged(history.funding ?? [], url, 'cursor', 'events')
    if (url.pathname.endsWith('/pnl')) return answer([{ startTime: 0, endTime: 86_399, cumulativeFundingPayment: -1.5 }])
    if (url.pathname.startsWith('/v1/trader/state/')) {
      return answer({ snapshot: { makerFeeOverrideMultiplier: 0.9, takerFeeOverrideMultiplier: 0.9, capabilities: { flags: 62 } } })
    }
    return answer({}, 404)
  }) as typeof fetch
  const sleeps: number[] = []
  const sleep = async (ms: number) => void sleeps.push(ms)
  return { fetch: fetcher, sleep, calls, sleeps }
}

const failure = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (error) {
    assert.ok(error instanceof FetchFailed, String(error))
    return error.fault
  }
  assert.fail('nothing was thrown')
}

const hurt = fixture(WALLETS.hurt)
const loser = fixture(WALLETS.loser)

await checkLater('pages are followed to the end, rows are de-duplicated and put in slot order', async () => {
  const venue = serve(loser, { page: 100, overlap: 7 })
  const seen: FetchProgress[] = []
  const history = await fetchPhoenixHistory(WALLETS.loser, { ...venue, onProgress: (progress) => seen.push(progress) })
  assert.deepEqual(history.trades, orderPhoenixFills(loser.trades))
  assert.equal(history.trades.length, 361)
  assert.equal(history.collateral.length, 366)
  assert.equal(new Set(history.collateral.map((row) => `${row.slot}:${row.slotIndex}:${row.eventIndex}`)).size, 366)
  assert.equal(history.transfers, true)
  assert.equal(history.funding?.length, 3_755)
  assert.equal(history.stopped, null)
  assert.deepEqual(history.account, { makerFeeMultiplier: 0.9, takerFeeMultiplier: 0.9, flags: 62 })
  // 4 pages of fills, 1 and 4 of the two collateral routes, 38 of funding, and the state
  assert.equal(venue.calls.length, 4 + 1 + 4 + 38 + 1)
  assert.ok(venue.calls[1].includes('cursor=100'))
  assert.deepEqual([...new Set(seen.map((progress) => progress.step))], ['trades', 'collateral', 'funding', 'account'])
  const last = seen[seen.length - 1]
  assert.ok(last.step === 'account' && last.requests === venue.calls.length)
})

await checkLater('a fetched history replays to the same figures as the saved one', async () => {
  const venue = serve(loser, { page: 250, overlap: 3 })
  const history = await fetchPhoenixHistory(WALLETS.loser, venue)
  const rules = { weeklyLoss: 200 }
  const [fetched, saved] = [replayPhoenix(history, rules), replayPhoenix(loser, rules)]
  assert.equal(fetched.declined, null)
  assert.deepEqual(fetched.replay, saved.replay)
  assert.deepEqual(fetched.read, saved.read)
})

await checkLater('requests to the venue are spaced a second apart', async () => {
  const venue = serve(hurt)
  await fetchPhoenixHistory(WALLETS.hurt, venue)
  assert.equal(venue.calls.length, 6)
  assert.equal(venue.sleeps.length, venue.calls.length - 1)
  for (const waited of venue.sleeps) assert.ok(waited > 900 && waited <= 1_000, String(waited))
  const quick = serve(hurt)
  await fetchPhoenixHistory(WALLETS.hurt, { ...quick, gapMs: 0 })
  assert.equal(quick.sleeps.length, 0)
})

await checkLater('a 429 waits for as long as the venue asks and then carries on', async () => {
  const venue = serve(hurt, { busy: [2, 3], retryAfter: '2' })
  const seen: FetchProgress[] = []
  const history = await fetchPhoenixHistory(WALLETS.hurt, { ...venue, gapMs: 0, onProgress: (progress) => seen.push(progress) })
  assert.equal(history.trades.length, 113)
  assert.equal(history.collateral.length, 12)
  assert.deepEqual(venue.sleeps, [2_000, 2_000])
  assert.deepEqual(
    seen.filter((progress) => progress.step === 'waiting'),
    [
      { step: 'waiting', requests: 2, seconds: 2 },
      { step: 'waiting', requests: 3, seconds: 2 },
    ],
  )
  // with no figure from the venue the pause doubles
  const silent = serve(hurt, { busy: [1, 2, 3], retryAfter: null })
  await fetchPhoenixHistory(WALLETS.hurt, { ...silent, gapMs: 0 })
  assert.deepEqual(silent.sleeps, [2_000, 4_000, 8_000])
})

await checkLater('a venue that keeps refusing, or asks for too long a pause, ends the fetch with what it said', async () => {
  const stubborn = serve(hurt, { busy: [1, 2, 3, 4, 5, 6], retryAfter: '3' })
  assert.deepEqual(await failure(() => fetchPhoenixHistory(WALLETS.hurt, { ...stubborn, gapMs: 0, retries: 2 })), { kind: 'limited', retryAfter: 3 })
  assert.equal(stubborn.calls.length, 3)
  const slow = serve(hurt, { busy: [1], retryAfter: '600' })
  assert.deepEqual(await failure(() => fetchPhoenixHistory(WALLETS.hurt, { ...slow, gapMs: 0 })), { kind: 'limited', retryAfter: 600 })
  assert.equal(slow.sleeps.length, 0)
})

await checkLater('the fill cap stops the fetch and the history is declined as cut', async () => {
  const venue = serve(loser, { page: 100 })
  const history = await fetchPhoenixHistory(WALLETS.loser, { ...venue, gapMs: 0, maxFills: 150 })
  assert.equal(history.stopped, 'cap')
  assert.equal(history.trades.length, 200)
  assert.deepEqual(examinePhoenix(history), { reason: 'too-many-fills', fills: 200 })
  // a cap the wallet fits under changes nothing
  const whole = await fetchPhoenixHistory(WALLETS.loser, { ...serve(loser, { page: 100 }), gapMs: 0, maxFills: 361 })
  assert.equal(whole.stopped, null)
})

await checkLater('a window leaves out older rows and the positions open at its start are carried in', async () => {
  const rows = orderPhoenixFills(loser.trades)
  // inside the first isolated position of 12 May, between its open and its close
  const since = Date.parse('2026-05-12T12:30:00Z') / 1_000
  const history = await fetchPhoenixHistory(WALLETS.loser, { ...serve(loser, { page: 100 }), gapMs: 0, since })
  assert.equal(history.stopped, 'window')
  assert.equal(history.trades.length, rows.filter((row) => Date.parse(row.timestamp) / 1_000 >= since).length)
  assert.ok(history.collateral.every((row) => Date.parse(row.timestamp) / 1_000 >= since))
  assert.ok(history.funding!.every((row) => Date.parse(row.timestamp) / 1_000 >= since))
  const outcome = replayPhoenix(history, { weeklyLoss: 200 })
  assert.equal(outcome.read?.carried, 1)
  assert.equal(outcome.replay!.notes.find((entry) => entry.code === 'opens-outside-window')?.count, 1)
  assert.equal(outcome.replay!.caveats.closesWithoutOpen, 0)
  // a window that starts before the first fill is the whole history
  const all = await fetchPhoenixHistory(WALLETS.loser, { ...serve(loser), gapMs: 0, since: 1 })
  assert.equal(all.stopped, null)
  assert.equal(all.trades.length, 361)
})

await checkLater('too many hours of funding fall back to the daily series', async () => {
  const venue = serve(loser)
  const history = await fetchPhoenixHistory(WALLETS.loser, { ...venue, gapMs: 0, maxFundingRows: 2_000 })
  assert.equal(history.funding, undefined)
  assert.deepEqual(history.daily, [{ startTime: 0, endTime: 86_399, cumulativeFundingPayment: -1.5 }])
  const asked = venue.calls.find((call) => call.includes('/pnl?'))!
  const first = Date.parse(orderPhoenixFills(loser.trades)[0].timestamp)
  assert.ok(asked.includes('resolution=1d') && asked.includes(`startTime=${first - 86_400_000}`))
  assert.equal(replayPhoenix(history, { weeklyLoss: 200 }).read?.funding, 'daily')
})

await checkLater('a wallet with nothing on the venue comes back empty after three requests', async () => {
  const venue = serve({ trades: [], collateral: [] })
  const history = await fetchPhoenixHistory(WALLETS.hurt, { ...venue, gapMs: 0 })
  assert.equal(venue.calls.length, 3)
  assert.deepEqual(replayPhoenix(history, { weeklyLoss: 200 }).declined, { reason: 'empty' })
})

await checkLater('faults are named: not an address, refused, unreachable, unreadable', async () => {
  const unasked = serve(hurt)
  assert.deepEqual(await failure(() => fetchPhoenixHistory('not an address', unasked)), { kind: 'invalid-wallet' })
  assert.equal(unasked.calls.length, 0)
  assert.deepEqual(await failure(() => fetchPhoenixHistory(WALLETS.hurt, serve(hurt, { broken: 'wallet' }))), { kind: 'invalid-wallet' })
  assert.deepEqual(await failure(() => fetchPhoenixHistory(WALLETS.hurt, serve(hurt, { broken: 'status' }))), { kind: 'status', status: 503 })
  assert.deepEqual(await failure(() => fetchPhoenixHistory(WALLETS.hurt, serve(hurt, { broken: 'network' }))), { kind: 'unreachable' })
  assert.deepEqual(await failure(() => fetchPhoenixHistory(WALLETS.hurt, serve(hurt, { broken: 'body' }))), { kind: 'unreadable' })
})

await checkLater('a stopped fetch is not reported as a fault', async () => {
  const controller = new AbortController()
  const venue = serve(loser, { page: 100 })
  const stopping = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (venue.calls.length === 2) controller.abort(new Error('stopped'))
    if (init?.signal?.aborted) throw init.signal.reason
    return venue.fetch(input, init)
  }) as typeof fetch
  await assert.rejects(fetchPhoenixHistory(WALLETS.loser, { fetch: stopping, sleep: venue.sleep, signal: controller.signal }), /stopped/)
  assert.equal(venue.calls.length, 2)
})

await checkLater('both venues are asked for one row each, and a wallet is found on either, both or neither', async () => {
  const both = serve(hurt, { jupiter: 4_210 })
  assert.deepEqual(await detectVenues(WALLETS.hurt, both), { jupiter: { has: true, fault: null }, phoenix: { has: true, fault: null }, onCurve: true })
  assert.deepEqual(both.calls.sort(), [`/v1/trader/${WALLETS.hurt}/trades-history?limit=1`, `/v1/trades?walletAddress=${WALLETS.hurt}&start=0&end=1`])
  const one = await detectVenues(WALLETS.hurt, serve(hurt))
  assert.deepEqual([one.jupiter.has, one.phoenix.has], [false, true])
  const neither = await detectVenues(WALLETS.hurt, serve({ trades: [], collateral: [] }))
  assert.deepEqual([neither.jupiter.has, neither.phoenix.has], [false, false])
})

await checkLater('a venue that cannot be asked is unknown, not absent', async () => {
  const down = await detectVenues(WALLETS.hurt, serve(hurt, { jupiter: 'down' }))
  assert.deepEqual(down.jupiter, { has: null, fault: { kind: 'status', status: 502 } })
  assert.deepEqual(down.phoenix, { has: true, fault: null })
  const unasked = serve(hurt)
  assert.deepEqual(await detectVenues('0x1234', unasked), {
    jupiter: { has: null, fault: { kind: 'invalid-wallet' } },
    phoenix: { has: null, fault: { kind: 'invalid-wallet' } },
    onCurve: null,
  })
  assert.equal(unasked.calls.length, 0)
  const vault = await detectVenues(curve().off[0], serve(hurt))
  assert.equal(vault.onCurve, false)
})
