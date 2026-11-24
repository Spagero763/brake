import { LEVERAGE_ONE } from 'brake-sdk'
import { useState } from 'react'
import { create } from '@/chain/actions'
import { useCluster } from '@/chain/cluster'
import type { Signer } from '@/chain/send'
import { useSession } from '@/chain/session'
import type { Account } from '@/chain/useAccount'
import { parseAmount, toNumber } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Gauge } from '@/ui/Gauge'
import { Answer } from './Answer'
import { useOrder } from './useOrder'

/** Rent for the account and its token account, and the float its positions need. */
const OPENING_LAMPORTS = 30_000_000

export function Create({ account, signer }: { account: Account; signer: Signer }) {
  const { cluster } = useCluster()
  const { burner } = useSession()
  const [limit, setLimit] = useState('100')
  const [cap, setCap] = useState('20')
  const order = useOrder(account, signer)

  const weeklyLoss = parseAmount(limit)
  const times = Number(cap)
  const valid = weeklyLoss !== null && Number.isFinite(times) && times >= 1
  const snapshot = account.snapshot
  const broke = snapshot !== null && snapshot.lamports < OPENING_LAMPORTS
  const absent = snapshot !== null && !snapshot.programLive

  const open = () => {
    if (!valid) return
    void order.run(create(signer.publicKey, { weeklyLoss, maxLeverageBps: Math.round(times * LEVERAGE_ONE) }))
  }

  return (
    <div className="py-[clamp(2rem,5vw,4.5rem)]">
      <div className="cols gap-y-10">
        <div className="col-span-12 lg:col-span-7">
          <h1 className="display max-w-[10ch] text-[clamp(2.75rem,7.4vw,7.5rem)]">Set the limit.</h1>
          <p className="mt-6 max-w-[30rem] leading-relaxed text-bone-2">
            The most this account may lose in any seven days, and the most leverage a position may carry. You can tighten either at once. Loosening takes 72
            hours.
          </p>
          {burner && (
            <p className="mt-4 max-w-[30rem] text-sm leading-relaxed text-bone-3">
              You are signing with a burner key: a throwaway key made in this browser, good only on the local copy.
            </p>
          )}
        </div>
        <div className="col-span-12 flex flex-col gap-7 self-end lg:col-span-4 lg:col-start-9">
          <Field big label="Weekly limit" unit="USDC" value={limit} onChange={setLimit} />
          <Field big label="Leverage cap" unit="x" value={cap} onChange={setCap} />
        </div>
      </div>

      <div className="mt-[clamp(2.5rem,6vw,5rem)]">
        <Gauge
          limit={weeklyLoss ? toNumber(weeklyLoss) : 0}
          lost={0}
          risk={0}
          note={
            <div className="flex max-w-[34rem] flex-col items-start gap-4">
              {absent && <p className="text-[0.9375rem] leading-snug text-bone-2">Brake is not deployed on {cluster.name} yet, so an account cannot be opened here. Switch to Local.</p>}
              {!absent && broke && (
                <p className="text-[0.9375rem] leading-snug text-bone-2">
                  This key holds no SOL to pay for the account. {cluster.keeper ? 'Get test funds from the faucet above first.' : 'Fund it first.'}
                </p>
              )}
              <Button onClick={open} busy={order.busy} disabled={!valid || broke || absent}>
                Open the account
              </Button>
              <Answer order={order} />
            </div>
          }
        />
      </div>
    </div>
  )
}
