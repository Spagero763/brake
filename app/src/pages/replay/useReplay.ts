import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Ask, Decline, Fault, Found, Outcome, Part, ReplayRules, Tell, Venue } from './protocol'

export type Progress =
  /** Finding out which venues the wallet has traded on. */
  | { step: 'looking'; since: number }
  | { step: 'asking'; since: number; venue: Venue }
  | { step: 'receiving'; since: number; received: number; total: number | null }
  /** Phoenix, a page at a time. */
  | { step: 'paging'; since: number; part: Part; requests: number; rows: number }
  | { step: 'pausing'; since: number; seconds: number }
  | { step: 'replaying'; since: number; venue: Venue; fills: number }

export type ReplayState =
  | { phase: 'idle' }
  | { phase: 'loading'; wallet: string; progress: Progress }
  | { phase: 'failed'; wallet: string; venue: Venue | null; fault: Fault }
  /** The history was read and the engine will not replay it. Not a fault: there is a reason, and it is shown. */
  | { phase: 'declined'; wallet: string; venue: Venue; decline: Decline; found: Found }
  | { phase: 'done'; outcome: Outcome }

const IDLE: ReplayState = { phase: 'idle' }

/**
 * Owns the worker that fetches a history and replays it. The page asks; the
 * answer to the newest question is the only one kept.
 */
class Runner {
  private state: ReplayState = IDLE
  private worker: Worker | null = null
  private id = 0
  private since = 0
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  read = () => this.state

  private set(state: ReplayState) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  private post(ask: Ask) {
    if (!this.worker) {
      this.worker = new Worker(new URL('./history.worker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (message: MessageEvent<Tell>) => this.hear(message.data)
    }
    this.worker.postMessage(ask)
  }

  private hear(tell: Tell) {
    if (tell.id !== this.id) return
    if (tell.kind === 'done') return this.set({ phase: 'done', outcome: tell.outcome })
    // a new limit can turn a result into a decline, or a decline into a result, with nothing loading in between
    if (tell.kind === 'declined' && this.state.phase === 'done') return this.set({ phase: 'declined', wallet: this.state.outcome.wallet, venue: tell.venue, decline: tell.decline, found: tell.found })
    // while a new limit is being run on a history already on screen, the last result stays up
    if (this.state.phase !== 'loading') return
    const { wallet } = this.state
    const since = this.since
    if (tell.kind === 'failed') this.set({ phase: 'failed', wallet, venue: tell.venue, fault: tell.fault })
    else if (tell.kind === 'declined') this.set({ phase: 'declined', wallet, venue: tell.venue, decline: tell.decline, found: tell.found })
    else if (tell.kind === 'looking') this.set({ phase: 'loading', wallet, progress: { step: 'looking', since } })
    else if (tell.kind === 'asking') this.set({ phase: 'loading', wallet, progress: { step: 'asking', since, venue: tell.venue } })
    else if (tell.kind === 'receiving') this.set({ phase: 'loading', wallet, progress: { step: 'receiving', since, received: tell.received, total: tell.total } })
    else if (tell.kind === 'paging') this.set({ phase: 'loading', wallet, progress: { step: 'paging', since, part: tell.part, requests: tell.requests, rows: tell.rows } })
    else if (tell.kind === 'pausing') this.set({ phase: 'loading', wallet, progress: { step: 'pausing', since, seconds: tell.seconds } })
    else this.set({ phase: 'loading', wallet, progress: { step: 'replaying', since, venue: tell.venue, fills: tell.fills } })
  }

  ask(wallet: string | null, rules: ReplayRules, venue?: Venue) {
    if (!wallet) {
      if (this.state.phase === 'loading') this.post({ kind: 'stop' })
      this.id += 1
      return this.set(IDLE)
    }
    this.id += 1
    const shown = this.state.phase === 'done' && this.state.outcome.wallet === wallet && (venue === undefined || this.state.outcome.venue === venue)
    if (!shown) {
      this.since = performance.now()
      this.set({ phase: 'loading', wallet, progress: { step: 'looking', since: this.since } })
    }
    this.post({ kind: 'load', id: this.id, wallet, rules, venue })
  }

  dispose() {
    this.worker?.terminate()
    this.worker = null
    this.id += 1
    this.state = IDLE
  }
}

/** One wallet's history under the rules given. `attempt` asks again after a failure. With no venue named, Phoenix leads. */
export function useReplay(wallet: string | null, weeklyLoss: number, maxLeverage: number | undefined, attempt: number, venue?: Venue): ReplayState {
  const [runner] = useState(() => new Runner())
  useEffect(() => {
    runner.ask(wallet, { weeklyLoss, maxLeverage }, venue)
  }, [runner, wallet, weeklyLoss, maxLeverage, attempt, venue])
  useEffect(() => () => runner.dispose(), [runner])
  return useSyncExternalStore(runner.subscribe, runner.read)
}
