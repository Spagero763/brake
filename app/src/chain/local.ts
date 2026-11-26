import { useEffect, useState } from 'react'
import { CLUSTERS } from './cluster'

/** Whether the local copy of the chain is there: still being asked, answering, or not. */
export type LocalCopy = 'asking' | 'up' | 'down'

const PATIENCE_MS = 1_200
const FRESH_MS = 5_000
const NEAR = /^(localhost|127(\.\d+){3}|\[::1\])$/

/**
 * Only a page served from this machine looks for the local copy unasked. From
 * a public address the browser would first ask the visitor for leave to reach
 * their machine, which is no way to greet someone who has no local copy.
 */
export const mayAskLocal = (): boolean => NEAR.test(window.location.hostname)

async function health(): Promise<boolean> {
  try {
    const response = await fetch(CLUSTERS.local.rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
      signal: AbortSignal.timeout(PATIENCE_MS),
    })
    const { result } = (await response.json()) as { result?: string }
    return result === 'ok'
  } catch {
    return false
  }
}

let last: { at: number; answer: Promise<boolean> } | null = null

/** Asks the local copy whether it is running. Pages opened together share one answer. */
export function askLocal(): Promise<boolean> {
  if (!last || Date.now() - last.at > FRESH_MS) last = { at: Date.now(), answer: health() }
  return last.answer
}

/** What the way into the account is called. With no local copy there is nothing to open yet, only something to run. */
export const accountCall = (away: boolean): string => (away ? 'Run the account' : 'Open the account')

export function useLocalCopy(): LocalCopy {
  const [state, setState] = useState<LocalCopy>(() => (mayAskLocal() ? 'asking' : 'down'))
  useEffect(() => {
    if (!mayAskLocal()) return
    let live = true
    void askLocal().then((up) => {
      if (live) setState(up ? 'up' : 'down')
    })
    return () => {
      live = false
    }
  }, [])
  return state
}
