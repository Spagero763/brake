import { WIPEOUT_LOCK, type Vault } from 'brake-sdk'
import { lock } from '@/chain/actions'
import type { Signer } from '@/chain/send'
import type { Account } from '@/chain/useAccount'
import { clock } from '@/lib/format'
import { reason } from '@/lib/reasons'
import { Button } from '@/ui/Button'
import { Ring } from '@/ui/Ring'
import { Roll } from '@/ui/Roll'
import { Answer } from './Answer'
import { useOrder } from './useOrder'

const LOCKED = reason('Locked')

interface LockPanelProps {
  account: Account
  signer: Signer
  vault: Vault
  now: number
}

/** The 24 hour lock: a ring that drains, and what is and is not allowed while it does. */
export function LockPanel({ account, signer, vault, now }: LockPanelProps) {
  const order = useOrder(account, signer)
  const left = Math.max(0, vault.lockedUntil - now)
  const locked = left > 0

  return (
    <section aria-labelledby="lock-panel" className="flex items-center gap-6">
      <Ring left={left / WIPEOUT_LOCK} className="w-[7.5rem] shrink-0">
        <Roll className={`num text-[0.8125rem] ${locked ? 'text-signal' : 'text-bone-3'}`} value={clock(left)} />
      </Ring>
      <div className="min-w-0">
        <h2 id="lock-panel" className={`label ${locked ? '!text-signal' : ''}`}>
          {locked ? 'Locked' : 'Lock'}
        </h2>
        {locked ? (
          <>
            <p className="mt-2 text-[0.9375rem] leading-snug first-letter:uppercase">{LOCKED.message}.</p>
            <p className="num mt-1.5 text-[0.6875rem] text-bone-3">
              Brake / {LOCKED.name} {LOCKED.code}
            </p>
          </>
        ) : (
          <>
            <p className="mt-2 text-[0.9375rem] leading-snug text-bone-2">Open. A liquidation locks new trades for 24 hours.</p>
            <Button look="text" className="!h-9" busy={order.busy} onClick={() => void order.run(lock(vault, now + WIPEOUT_LOCK))}>
              Lock it yourself for a day
            </Button>
          </>
        )}
        <Answer order={order} />
      </div>
    </section>
  )
}
