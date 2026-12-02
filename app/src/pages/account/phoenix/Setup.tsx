import type { Vault } from 'brake-sdk'
import type { ReactNode } from 'react'
import { register } from '@/chain/actions'
import type { Exchange } from '@/chain/phoenix'
import type { Signer } from '@/chain/send'
import type { Desk } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { Button } from '@/ui/Button'
import { Answer } from '../Answer'
import { Key } from '../Key'
import { useOrder } from '../useOrder'

type Stage = 'done' | 'now' | 'wait' | 'next'

const MARK: Record<Stage, string> = {
  done: 'bg-ink',
  now: 'outline outline-1 -outline-offset-1 outline-ink',
  wait: 'bg-wait',
  next: 'outline outline-1 -outline-offset-1 outline-rule-2',
}

function Step({ n, title, stage, state, children }: { n: number; title: string; stage: Stage; state: ReactNode; children: ReactNode }) {
  return (
    <li className="rule grid grid-cols-[1.75rem_minmax(0,1fr)] items-start gap-x-3 gap-y-3 py-4 sm:grid-cols-[1.75rem_minmax(0,1fr)_auto]">
      <span className="num pt-0.5 text-sm text-ink-3">{n}</span>
      <div className={stage === 'next' ? 'text-ink-3' : ''}>
        <p className="text-[1.0625rem] leading-snug">{title}</p>
        <p className={`mt-1 max-w-[34rem] text-sm leading-snug ${stage === 'next' ? '' : 'text-ink-2'}`}>{children}</p>
      </div>
      <div className="col-start-2 flex items-center gap-2 text-sm sm:col-start-3 sm:justify-end sm:pt-0.5">
        <span className={`size-2.5 shrink-0 ${MARK[stage]}`} aria-hidden />
        {state}
      </div>
    </li>
  )
}

interface SetupProps {
  account: Account
  signer: Signer
  vault: Vault
  desk: Desk | null
  /** Null while the keeper has not said which exchange this chain has. */
  exchange: Exchange | null
}

/** The way onto Phoenix, a step at a time: register, be activated, move money. Shown until the account is active. */
export function Setup({ account, signer, vault, desk, exchange }: SetupProps) {
  const order = useOrder(account, signer)
  const registered = desk !== null

  return (
    <div>
      <ol>
        <Step
          n={1}
          title="Register an account at Phoenix"
          stage={registered ? 'done' : 'now'}
          state={
            registered ? (
              <>
                Registered <Key value={vault.phoenix.trader} name="The account at Phoenix" />
              </>
            ) : (
              'Not registered'
            )
          }
        >
          The program opens it in the vault's name. Its trading key is the program's own address, so no wallet can trade it or withdraw from it, yours included.
        </Step>
        <Step n={2} title="Phoenix activates it" stage={registered ? 'wait' : 'next'} state={registered ? 'Frozen' : 'After registering'}>
          A new account is frozen. Only a key Phoenix holds can activate it, and on mainnet Phoenix does that through its own onboarding. On this chain the keeper
          holds a stand-in for that key. The control is in the local chain panel.
        </Step>
        <Step n={3} title="Move money there" stage="next" state="Once it is active">
          What moves counts against the weekly limit from that moment. The rest stays in the vault.
        </Step>
      </ol>
      {!registered && (
        <div className="rule flex flex-col items-start gap-3 pt-4">
          <Button onClick={() => exchange && void order.run(register(vault, signer.publicKey, exchange))} busy={order.busy} disabled={!exchange}>
            Register on Phoenix
          </Button>
          <Answer order={order} />
        </div>
      )}
    </div>
  )
}
