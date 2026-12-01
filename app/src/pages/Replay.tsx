import { useCallback, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { isAddress } from './replay/address'
import { Ask, Examples } from './replay/Ask'
import { Declined } from './replay/Declined'
import { Preview } from './replay/Preview'
import type { Venue } from './replay/protocol'
import { Result } from './replay/Result'
import { useReplay } from './replay/useReplay'
import { Loading, Trouble } from './replay/Waiting'

const DEFAULT_LIMIT = 200

function positive(text: string | null, least: number): number | undefined {
  const value = Number(text)
  return text !== null && text !== '' && Number.isFinite(value) && value >= least ? value : undefined
}

/** A date from the address bar as unix seconds at the start of that UTC day. */
function dayOf(text: string | null): number | null {
  const at = text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : NaN
  return Number.isFinite(at) ? at / 1_000 : null
}

/** Any wallet's perps history on Phoenix or Jupiter, run through the weekly limit and the lock. The address bar holds the question. */
export function Replay() {
  const [params, setParams] = useSearchParams()
  const [attempt, setAttempt] = useState(0)
  const wallet = params.get('wallet') ?? ''
  const limit = positive(params.get('limit'), 0.01) ?? DEFAULT_LIMIT
  const cap = positive(params.get('cap'), 1)
  // with no venue in the address bar the worker looks at both, and Phoenix leads
  const named = params.get('venue')
  const venue: Venue | undefined = named === 'phoenix' || named === 'jupiter' ? named : undefined
  const state = useReplay(isAddress(wallet) ? wallet : null, limit, cap, attempt, venue)

  const search = useCallback(
    (next: string) => {
      const query = new URLSearchParams({ wallet: next, limit: String(limit) })
      if (cap !== undefined) query.set('cap', String(cap))
      return `?${query}`
    },
    [limit, cap],
  )

  const setRules = (nextLimit: number, nextCap: number | undefined) => {
    const query = new URLSearchParams(params)
    query.set('limit', String(nextLimit))
    if (nextCap === undefined) query.delete('cap')
    else query.set('cap', String(nextCap))
    setParams(query, { replace: true, preventScrollReset: true })
  }

  const setDay = (day: number) => {
    const query = new URLSearchParams(params)
    query.set('day', new Date(day * 1_000).toISOString().slice(0, 10))
    setParams(query, { replace: true, preventScrollReset: true })
  }

  /** The wallet on screen, asked of the other venue. */
  const otherVenue = (shown: Venue) => {
    const query = new URLSearchParams({ wallet, limit: String(limit), venue: shown === 'phoenix' ? 'jupiter' : 'phoenix' })
    if (cap !== undefined) query.set('cap', String(cap))
    return `?${query}`
  }

  const idle = state.phase === 'idle'

  return (
    <div className="page pb-10 pt-[clamp(1.5rem,5vh,4rem)]">
      {idle && (
        <>
          <h1 className="display max-w-[14ch] text-[clamp(2.75rem,7.4vw,7.5rem)]">A wallet's real history, under a limit.</h1>
          <p className="mt-6 max-w-[36rem] text-[clamp(1rem,1.25vw,1.1875rem)] leading-relaxed text-ink-2">
            Paste any Solana wallet. Your browser reads its perps trades on Phoenix, or on Jupiter Perps where it has none there, from the venue's public record and runs
            them through a weekly limit and the 24 hour lock: what would have been refused, and what that would have changed. Nothing to connect, nothing to sign.
          </p>
        </>
      )}
      <div className={idle ? 'mt-[clamp(2.5rem,6vw,5rem)]' : ''}>
        <Ask wallet={wallet} limit={limit} cap={cap} onWallet={(next) => setParams(search(next))} onRules={setRules} />
      </div>

      {idle && (
        <>
          <div className="mt-[clamp(3rem,6vw,5.5rem)]">
            <Preview limit={limit} cap={cap} search={search} />
          </div>
          <div className="mt-[clamp(3rem,6vw,5.5rem)]">
            <Examples current="" search={search} />
          </div>
        </>
      )}
      {state.phase === 'loading' && <Loading wallet={state.wallet} progress={state.progress} onStop={() => setParams({})} />}
      {state.phase === 'failed' && <Trouble wallet={state.wallet} venue={state.venue} fault={state.fault} onAgain={() => setAttempt((n) => n + 1)} search={search} />}
      {state.phase === 'declined' && (
        <Declined wallet={state.wallet} venue={state.venue} decline={state.decline} found={state.found} other={otherVenue(state.venue)} search={search} />
      )}
      {state.phase === 'done' && (
        <Result outcome={state.outcome} day={dayOf(params.get('day'))} onDay={setDay} search={search} other={otherVenue(state.outcome.venue)} />
      )}
    </div>
  )
}
