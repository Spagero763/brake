import type { PublicKey } from '@solana/web3.js'
import { LEVERAGE_ONE, locatePosition, openBets, type Market, type Vault } from 'brake-sdk'
import { span, usd } from '@/lib/format'
import type { Snapshot } from './snapshot'

export type Tone = 'plain' | 'risk' | 'signal'

export interface Entry {
  id: string
  at: number
  tone: Tone
  text: string
}

const KEPT = 60

const stored = (vault: string) => `brake.feed.${vault}`

export function loadFeed(vault: string): Entry[] {
  try {
    return JSON.parse(localStorage.getItem(stored(vault)) ?? '[]') as Entry[]
  } catch {
    return []
  }
}

export function saveFeed(vault: string, entries: Entry[]) {
  localStorage.setItem(stored(vault), JSON.stringify(entries.slice(0, KEPT)))
}

function sideOf(vault: Vault, slot: number): string {
  return locatePosition(vault.authority, vault.perps[slot].position)?.side ?? 'position'
}

const times = (bps: number) => `${bps / LEVERAGE_ONE}x`

/** Base lots on the local exchange are hundredths of a coin. */
const coins = (lots: bigint) => (Number(lots < 0n ? -lots : lots) / 100).toFixed(2)

/**
 * What changed at Phoenix between two reads, by the program's own books. True when anything
 * did, so that the lines written for Jupiter do not claim the same change.
 */
function phoenixLines(before: Snapshot, after: Snapshot, lostMore: bigint, say: (text: string, tone?: Tone) => void): boolean {
  const was = before.vault!.phoenix
  const now = after.vault!.phoenix
  if (!after.desk) return false
  if (!before.desk) {
    say('Registered on Phoenix. The account there is frozen until Phoenix activates it.')
    return true
  }
  if (after.desk.view.activated && !before.desk.view.activated) say('Activated on Phoenix. Money can move there now.')

  const base = (p: typeof now) => p.positions.reduce((sum, position) => sum + position.base, 0n)
  const [held, holds] = [base(was), base(now)]
  const same = now.reserved === was.reserved && now.book === was.book && now.held === was.held && holds === held
  if (same) return false

  const wrote = after.vault!.lockedUntil > before.vault!.lockedUntil && now.reserved === 0n && now.book === 0n
  if (wrote) {
    say(
      lostMore > 0n
        ? `The Phoenix position was changed from outside the program. ${usd(lostMore)} is written off as lost.`
        : 'The Phoenix position was changed from outside the program again. Nothing more is booked: the stake was written off once.',
      'signal',
    )
    if (now.held > 0n) say(`${usd(now.held)} is still in the Phoenix account. It counts as at risk until it is brought home.`, 'risk')
    return true
  }

  const came = after.balance - before.balance
  if (holds !== held) {
    const size = holds - held
    const side = holds === 0n ? 'The position is closed.' : `${coins(holds)} SOL ${holds > 0n ? 'long' : 'short'} is open.`
    say(`${size > 0n ? 'Bought' : 'Sold'} ${coins(size)} SOL on Phoenix. ${side}`, holds === 0n ? 'plain' : 'risk')
  } else if (came < 0n && now.reserved > was.reserved) {
    say(`${usd(-came)} moved to Phoenix. It counts against the limit from this moment.`, 'risk')
  } else if (came > 0n) {
    say(`${usd(came)} came home from Phoenix.${lostMore > 0n ? ` ${usd(lostMore)} did not, and is booked as lost.` : ''}`)
  } else if (lostMore > 0n) {
    say(`${usd(lostMore)} of what was at Phoenix is booked as lost.`, 'signal')
  }
  return true
}

/**
 * What changed between two reads of the same account, as sentences. The
 * account is the only source: nothing here is remembered from what was sent.
 * `markets` is only there to put a name to the market a stake is on.
 */
export function diff(before: Snapshot, after: Snapshot, markets: Market[] = []): Entry[] {
  const listed = (address: PublicKey) => markets.find((market) => market.address.equals(address))
  const said: Omit<Entry, 'id' | 'at'>[] = []
  const say = (text: string, tone: Tone = 'plain') => said.push({ text, tone })
  const was = before.vault
  const now = after.vault
  if (!now || !after.view) return []

  if (!was || !before.view) {
    say(`Account opened. It may lose ${usd(now.rules.weeklyLoss)} in any seven days, at up to ${times(now.rules.maxLeverageBps)}.`)
  } else {
    const lostMore = after.view.lost - before.view.lost
    const requested = was.pending.kind === 'none' && now.pending.kind !== 'none'
    const answered = was.pending.kind !== 'none' && now.pending.kind === 'none'
    const atPhoenix = phoenixLines(before, after, lostMore, say)
    const paid = was.funded.owed > now.funded.owed
    const quiet = !requested && !answered && !atPhoenix && !paid && now.atRisk === was.atRisk && lostMore === 0n

    if (quiet && after.balance > before.balance) say(`${usd(after.balance - before.balance)} deposited.`)
    if (quiet && after.balance < before.balance) say(`${usd(before.balance - after.balance)} withdrawn.`)

    if (requested && now.pending.kind === 'open') {
      say(`Asked Jupiter to open a ${sideOf(now, now.pending.slot)} on ${usd(now.pending.amount)}. That much room is taken now.`, 'risk')
    }
    if (requested && now.pending.kind === 'close') say(`Asked Jupiter to close the ${sideOf(now, now.pending.slot)}.`)

    if (answered && was.pending.kind === 'open') {
      const slot = was.pending.slot
      const filled = now.perps[slot].cost >= was.perps[slot].cost
      if (filled) say(`Filled. ${usd(now.perps[slot].cost)} is at risk in the ${sideOf(was, slot)}.`, 'risk')
      else say(`Handed back unfilled. ${usd(was.pending.amount)} returned and its room with it.`)
    }
    if (answered && was.pending.kind === 'close') {
      const slot = was.pending.slot
      const cost = was.perps[slot].cost
      if (now.perps[slot].cost >= cost) say('Close handed back unfilled. The position is still open.')
      else if (lostMore > 0n) say(`Closed. ${usd(cost - (lostMore > cost ? cost : lostMore))} came back of ${usd(cost)}; ${usd(lostMore)} is booked as lost.`)
      else say(`Closed. All ${usd(cost)} came back; nothing is booked as lost.`)
    }

    const closing = answered && was.pending.kind === 'close'
    if (lostMore > 0n && !closing && !atPhoenix && openBets(was).length === openBets(now).length) say(`Liquidated. ${usd(lostMore)} is lost.`, 'signal')

    if (now.lockedUntil > was.lockedUntil) {
      say(`Locked for ${span(now.lockedUntil - after.now)}. New trades are refused; closing still works.`, 'signal')
    }

    const limitNow = after.view.rules.weeklyLoss
    const limitWas = before.view.rules.weeklyLoss
    const capNow = after.view.rules.maxLeverageBps
    const capWas = before.view.rules.maxLeverageBps
    if (limitNow < limitWas) say(`Limit tightened to ${usd(limitNow)}. In force at once.`)
    if (limitNow > limitWas) say(`Limit is now ${usd(limitNow)}. The wait is over.`)
    if (capNow < capWas) say(`Leverage cap tightened to ${times(capNow)}. In force at once.`)
    if (capNow > capWas) say(`Leverage cap is now ${times(capNow)}. The wait is over.`)
    if (after.view.queued && now.queuedAt !== was.queuedAt) {
      const { weeklyLoss, maxLeverageBps } = after.view.queued
      say(`Asked to loosen to ${usd(weeklyLoss)} at ${times(maxLeverageBps)}. In force in ${span(after.view.queuedSeconds ?? 0)}.`)
    }

    if (before.view.queued && !after.view.queued && limitNow === limitWas && capNow === capWas) {
      say('Queued change dropped. The rules stay as they are.')
    }

    if (!now.trader.equals(was.trader)) {
      say(now.trader.equals(now.owner) ? 'Second key removed.' : 'Second key set. It can trade, and it cannot withdraw or change a rule.')
    }
    if (now.funded.shareBps !== was.funded.shareBps && now.funded.shareBps > 0) {
      say(`The second key now trades Phoenix for ${now.funded.shareBps / 100}% of the gains it brings home.`)
    }
    if (now.funded.owed > was.funded.owed) say(`${usd(now.funded.owed - was.funded.owed)} is owed to the second key: its share of the gain that came home.`)
    if (paid) say(`${usd(was.funded.owed - now.funded.owed)} paid to the second key. Its share is settled.`)

    for (const bet of openBets(now)) {
      const prior = was.bets[bet.slot]
      if (!prior.market.equals(bet.market) || bet.cost > prior.cost) {
        const same = prior.market.equals(bet.market)
        const added = same ? bet.cost - prior.cost : bet.cost
        const side = bet.yes > (same ? prior.yes : 0n) ? 'yes' : 'no'
        const name = listed(bet.market)?.name
        say(`${usd(added)} staked on ${side}${name ? `: ${name}` : ', in a market that is no longer listed'}.`, 'risk')
      }
    }
    for (const bet of openBets(was)) {
      const next = now.bets[bet.slot]
      if (next.market.equals(bet.market) && next.cost >= bet.cost) continue
      const back = bet.cost - (next.market.equals(bet.market) ? next.cost : 0n)
      const market = listed(bet.market)
      const name = market?.name ?? 'A market that is no longer listed'
      if (market?.resolved) {
        const paid = after.balance > before.balance ? after.balance - before.balance : 0n
        const ending = lostMore > 0n ? `${usd(lostMore)} of the ${usd(bet.cost)} stake is booked as lost.` : `The ${usd(bet.cost)} stake is free again.`
        say(`${name}: resolved ${market.winner ?? 'with no winner'}. ${usd(paid)} collected. ${ending}`, lostMore > 0n ? 'signal' : 'plain')
      } else {
        // the account does not say how a stake came down: nothing arriving is a write-off, both sides shrinking is pairs handed back
        const gone = (side: 'yes' | 'no') => bet[side] - (next.market.equals(bet.market) ? next[side] : 0n)
        const how = after.balance <= before.balance ? 'written off' : gone('yes') > 0n && gone('no') > 0n ? 'pairs redeemed' : 'sold'
        say(`${name}: ${how}. ${lostMore > 0n ? `${usd(lostMore)} of the stake is booked as lost.` : `${usd(back)} of stake is free again.`}`)
      }
    }
  }

  return said.map((entry, i) => ({ ...entry, at: after.now, id: `${after.now}-${i}-${entry.text.length}` }))
}
