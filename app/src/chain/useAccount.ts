import type { PublicKey } from '@solana/web3.js'
import type { Market } from 'brake-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useCluster } from './cluster'
import { diff, loadFeed, saveFeed, type Entry, type Tone } from './feed'
import { readDeployed, readMarkets, readSnapshot, type Snapshot } from './snapshot'

const POLL_MS = 2_000
const MARKETS_EVERY = 5

export interface Account {
  snapshot: Snapshot | null
  markets: Market[]
  feed: Entry[]
  /** Whether the program is on this chain. Null until the chain has said. */
  deployed: boolean | null
  /** Why the chain could not be read, when it could not. */
  down: string | null
  /** Reads again at once instead of waiting for the next poll. */
  refresh(): void
  /** Adds a line that is not a change of state, such as a refusal. */
  note(text: string, tone: Tone): void
}

/** Polls one owner's account and turns every change of its state into a feed line. */
export function useAccount(owner: PublicKey | null): Account {
  const { cluster, connection } = useCluster()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [markets, setMarkets] = useState<Market[]>([])
  const [feed, setFeed] = useState<Entry[]>([])
  const [deployed, setDeployed] = useState<boolean | null>(null)
  const [down, setDown] = useState<string | null>(null)
  const poll = useRef<() => void>(() => undefined)
  const last = useRef<Snapshot | null>(null)
  const listed = useRef<Market[]>([])
  const key = owner?.toBase58() ?? null

  const add = useCallback(
    (entries: Entry[]) => {
      const vault = last.current?.vault?.address.toBase58()
      if (!vault || entries.length === 0) return
      const newest = [...entries].reverse()
      setFeed((current) => {
        const next = [...newest, ...current]
        saveFeed(`${cluster.id}.${vault}`, next)
        return next
      })
    },
    [cluster.id],
  )

  useEffect(() => {
    last.current = null
    setSnapshot(null)
    setFeed([])
    setMarkets([])
    setDeployed(null)
    let live = true
    let busy = false
    let round = 0

    const readOwner = async (owner: PublicKey) => {
      const next = await readSnapshot(connection, cluster, owner)
      if (!live) return
      const before = last.current
      last.current = next
      if (!before && next.vault) setFeed(loadFeed(`${cluster.id}.${next.vault.address.toBase58()}`))
      if (before) add(diff(before, next, listed.current))
      setSnapshot(next)
      setDeployed(next.programLive)
    }

    const read = async () => {
      if (busy) return
      busy = true
      try {
        if (owner) await readOwner(owner)
        else if (round === 0) {
          const there = await readDeployed(connection)
          if (live) setDeployed(there)
        }
        // markets can be read with no key at all
        if (round++ % MARKETS_EVERY === 0) {
          const found = await readMarkets(connection, last.current?.now ?? Math.floor(Date.now() / 1_000))
          if (live) {
            listed.current = found
            setMarkets(found)
          }
        }
        if (live) setDown(null)
      } catch (e) {
        if (live) setDown((e as Error).message)
      } finally {
        busy = false
      }
    }

    poll.current = () => void read()
    void read()
    const timer = setInterval(read, POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
    // the owner is compared by address, not by object
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, cluster, connection, add])

  const refresh = useCallback(() => poll.current(), [])
  const note = useCallback(
    (text: string, tone: Tone) => {
      const at = last.current?.now ?? Math.floor(Date.now() / 1_000)
      add([{ id: `${at}-note-${Date.now()}`, at, tone, text }])
    },
    [add],
  )

  return { snapshot, markets, feed, deployed, down, refresh, note }
}

/** The chain's clock between polls: the last reading plus the seconds since. */
export function useChainNow(snapshot: Snapshot | null): number {
  const [opened] = useState(() => Math.floor(Date.now() / 1_000))
  const anchor = snapshot?.now
  // seconds counted since the reading they belong to
  const [since, setSince] = useState({ anchor, seconds: 0 })
  useEffect(() => {
    if (anchor === undefined) return
    const started = Date.now()
    const timer = setInterval(() => setSince({ anchor, seconds: Math.floor((Date.now() - started) / 1_000) }), 1_000)
    return () => clearInterval(timer)
  }, [anchor])
  if (anchor === undefined) return opened
  return anchor + (since.anchor === anchor ? since.seconds : 0)
}
