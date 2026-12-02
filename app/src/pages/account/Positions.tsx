import { REQUEST_LIFETIME, locatePosition, type Vault } from 'brake-sdk'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { cancel, closePosition } from '@/chain/actions'
import type { Signer } from '@/chain/send'
import type { Held, Venue } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { usd } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Button } from '@/ui/Button'
import { Roll } from '@/ui/Roll'
import { Answer } from './Answer'
import { useOrder } from './useOrder'

const Figure = ({ children }: { children: string }) => <span className="num text-ink">{children}</span>

function Position({ held, price, onClose, busy, waiting }: { held: Held; price: bigint; onClose(): void; busy: boolean; waiting: boolean }) {
  const { position, side } = held
  const moved = ((price - position.entryPrice) * position.sizeUsd) / position.entryPrice
  const result = side === 'long' ? moved : -moved
  return (
    <motion.li
      className="rule grid origin-left grid-cols-[1fr_auto] items-center gap-x-6 gap-y-4 py-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto_auto]"
      layout="position"
      {...arrive(-20)}
    >
      <p className="flex items-baseline gap-2.5">
        <span className="display text-2xl capitalize tracking-[-0.03em]">{side}</span>
        <span className="text-sm text-ink-2">SOL</span>
      </p>
      <div className="text-right lg:order-3">
        <Roll className="num text-[clamp(1.5rem,2.2vw,2rem)] leading-none" value={`${result < 0n ? '-' : '+'}${usd(result < 0n ? -result : result)}`} />
        <p className="mt-1.5 text-sm text-ink-2">so far</p>
      </div>
      <p className="col-span-2 max-w-[32rem] text-sm leading-relaxed text-ink-2 lg:order-2 lg:col-span-1">
        <Figure>{usd(position.sizeUsd)}</Figure> on <Figure>{usd(held.cost)}</Figure> put in, entered at <Figure>{usd(position.entryPrice)}</Figure>.{' '}
        {position.liquidationPrice !== null && (
          <>
            Liquidation at <Figure>{usd(position.liquidationPrice)}</Figure>.
          </>
        )}
      </p>
      <Button look="line" className="col-span-2 lg:order-4 lg:col-span-1" onClick={onClose} busy={busy} disabled={waiting}>
        Close
      </Button>
    </motion.li>
  )
}

type Outcome = 'filled' | 'handed back' | 'closed'

const SHOWN_MS = 9_000

const OUTCOMES: Record<Outcome, string> = {
  filled: "Filled by Jupiter's keeper.",
  'handed back': 'Handed back unfilled. The money and its room are back in the account.',
  closed: 'Closed. What came back is in the account.',
}

/** Reads the answer to the last request off the account: its cost stays on a fill and is released on a refund. */
function useOutcome(vault: Vault): Outcome | null {
  const before = useRef(vault)
  const fade = useRef(0)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  useEffect(() => {
    const was = before.current
    before.current = vault
    if (was.pending.kind === 'none' || vault.pending.kind !== 'none') return
    const slot = was.pending.slot
    const kept = vault.perps[slot].cost >= was.perps[slot].cost
    setOutcome(was.pending.kind === 'open' ? (kept ? 'filled' : 'handed back') : kept ? 'handed back' : 'closed')
    window.clearTimeout(fade.current)
    fade.current = window.setTimeout(() => setOutcome(null), SHOWN_MS)
  }, [vault])
  useEffect(() => () => window.clearTimeout(fade.current), [])
  return outcome
}

function Request({ vault, now, onCancel, busy }: { vault: Vault; now: number; onCancel(): void; busy: boolean }) {
  const { pending } = vault
  const side = locatePosition(vault.authority, vault.perps[pending.slot].position)?.side ?? ''
  const waited = Math.max(0, now - pending.requestedAt)
  const left = Math.max(0, REQUEST_LIFETIME - waited)
  return (
    <motion.li className="rule origin-left py-5" {...arrive(-20)}>
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
        <div>
          <span className="text-sm text-ink-2">Waiting on Jupiter's keeper</span>
          <p className="mt-2 text-[1.0625rem]">
            {pending.kind === 'open' ? `Open ${side} on ${usd(pending.amount)}` : `Close the ${side}`}
            <span className="num ml-3 text-sm text-ink-2">{waited}s</span>
          </p>
        </div>
        <Button look="line" onClick={onCancel} busy={busy} disabled={left > 0}>
          {left > 0 ? `Cancel in ${left}s` : 'Cancel the request'}
        </Button>
      </div>
      <div className="mt-4 h-0.5 bg-rule" aria-hidden>
        <div className="h-full bg-ink transition-[width] duration-1000 ease-linear" style={{ width: `${Math.min(100, (waited / REQUEST_LIFETIME) * 100)}%` }} />
      </div>
      <p className="mt-3 text-sm text-ink-2">
        {left > 0
          ? 'A keeper usually fills it within seconds. Deposits, withdrawals and bets go on as usual. Another open or close waits until it is answered.'
          : `No keeper took it in ${REQUEST_LIFETIME} seconds. You can take it back yourself.`}
      </p>
    </motion.li>
  )
}

interface PositionsProps {
  account: Account
  signer: Signer
  vault: Vault
  venue: Venue
  held: Held[]
  now: number
}

/** Open positions, and the one request the account may have waiting. */
export function Positions({ account, signer, vault, venue, held, now }: PositionsProps) {
  const order = useOrder(account, signer)
  const outcome = useOutcome(vault)
  const waiting = vault.pending.kind !== 'none'

  return (
    <section aria-labelledby="positions">
      <div className="flex items-baseline justify-between pb-4">
        <h2 id="positions" className="head">
          Jupiter positions
        </h2>
        <AnimatePresence>
          {outcome && (
            <motion.span key={outcome} className="origin-right text-sm" {...arrive(16)}>
              {OUTCOMES[outcome]}
            </motion.span>
          )}
        </AnimatePresence>
      </div>
      <ul>
        <AnimatePresence initial={false}>
          {waiting && <Request key="request" vault={vault} now={now} busy={order.busy} onCancel={() => void order.run(cancel(vault, signer.publicKey))} />}
          {held.map((h) => (
            <Position
              key={h.side}
              held={h}
              price={venue.price}
              waiting={waiting}
              busy={order.busy}
              onClose={() => void order.run(closePosition(vault, signer.publicKey, h.position.address, h.side, venue.price))}
            />
          ))}
        </AnimatePresence>
        {!waiting && held.length === 0 && <li className="rule py-5 text-[0.9375rem] text-ink-2">Nothing open at Jupiter. Nothing is at risk there.</li>}
      </ul>
      <div className="rule flex flex-col gap-3 pt-4 empty:hidden">
        <Answer order={order} />
      </div>
    </section>
  )
}
