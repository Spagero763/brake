import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Ask, Fault, Outcome, ReplayRules, Tell } from './protocol'

export type Progress =
  | { step: 'asking'; since: number }
  | { step: 'receiving'; since: number; received: number; total: number | null }
  | { step: 'replaying'; since: number; fills: number }

export type ReplayState =
  | { phase: 'idle' }
  | { phase: 'loading'; wallet: string; progress: Progress }
  | { phase: 'failed'; wallet: string; fault: Fault }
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
    // while a new limit is being run on a history already on screen, the last result stays up
    if (this.state.phase !== 'loading') return
    const { wallet } = this.state
    const since = this.since
    if (tell.kind === 'failed') this.set({ phase: 'failed', wallet, fault: tell.fault })
    else if (tell.kind === 'asking') this.set({ phase: 'loading', wallet, progress: { step: 'asking', since } })
    else if (tell.kind === 'receiving') this.set({ phase: 'loading', wallet, progress: { step: 'receiving', since, received: tell.received, total: tell.total } })
    else this.set({ phase: 'loading', wallet, progress: { step: 'replaying', since, fills: tell.fills } })
  }

  ask(wallet: string | null, rules: ReplayRules) {
    if (!wallet) {
      if (this.state.phase === 'loading') this.post({ kind: 'stop' })
      this.id += 1
      return this.set(IDLE)
    }
    this.id += 1
    const shown = this.state.phase === 'done' && this.state.outcome.wallet === wallet
    if (!shown) {
      this.since = performance.now()
      this.set({ phase: 'loading', wallet, progress: { step: 'asking', since: this.since } })
    }
    this.post({ kind: 'load', id: this.id, wallet, rules })
  }

  dispose() {
    this.worker?.terminate()
    this.worker = null
    this.id += 1
    this.state = IDLE
  }
}

/** One wallet's history under the rules given. `attempt` asks again after a failure. */
export function useReplay(wallet: string | null, weeklyLoss: number, maxLeverage: number | undefined, attempt: number): ReplayState {
  const [runner] = useState(() => new Runner())
  useEffect(() => {
    runner.ask(wallet, { weeklyLoss, maxLeverage })
  }, [runner, wallet, weeklyLoss, maxLeverage, attempt])
  useEffect(() => () => runner.dispose(), [runner])
  return useSyncExternalStore(runner.subscribe, runner.read)
}
