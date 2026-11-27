import { viewVault, type Vault } from 'brake-sdk'
import { useMemo, useState } from 'react'
import { useCluster } from '@/chain/cluster'
import type { Signer } from '@/chain/send'
import type { Snapshot } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { clock, shortKey, toNumber, usd, usdNumber } from '@/lib/format'
import { Gauge } from '@/ui/Gauge'
import { Roll } from '@/ui/Roll'
import { Feed } from './Feed'
import { Funds } from './Funds'
import { KeyPanel } from './KeyPanel'
import { LockPanel } from './LockPanel'
import { Markets } from './Markets'
import { Positions } from './Positions'
import { RulesPanel } from './RulesPanel'
import { Ticket, type Considered } from './Ticket'

interface DeskProps {
  account: Account
  signer: Signer
  snapshot: Snapshot
  vault: Vault
  now: number
}

/** The open account: the gauge, and everything that moves it. */
export function Desk({ account, signer, snapshot, vault, now }: DeskProps) {
  const { cluster } = useCluster()
  const [trade, setTrade] = useState<Considered | null>(null)
  const [stake, setStake] = useState<Considered | null>(null)
  // the rules and the lock are read as of this second, not as of the last poll
  const view = useMemo(() => viewVault(vault, now), [vault, now])
  const live = useMemo(() => ({ ...snapshot, view }), [snapshot, view])
  const considered = trade ?? stake
  const looser = view.queued && view.queued.weeklyLoss > view.rules.weeklyLoss ? toNumber(view.queued.weeklyLoss) : null

  return (
    <>
      <div className="cols gap-y-[clamp(2.5rem,5vw,4.5rem)] pt-[clamp(2rem,5vw,4rem)]">
        <div className="col-span-12 lg:col-span-8">
          <span className="label">Room left this week</span>
          <div className="num -ml-[0.07em] mt-4 text-[clamp(3.25rem,10.5vw,9.5rem)] leading-[0.85] tracking-[-0.07em]">
            <Roll value={usd(view.room)} />
          </div>
          {view.locked ? (
            <p className="mt-6 text-[0.9375rem] text-signal">
              Locked for <span className="num">{clock(view.lockSeconds)}</span>. New trades are refused. Closing still works.
            </p>
          ) : (
            <p className="mt-6 max-w-[34rem] text-[0.9375rem] leading-snug text-bone-2">
              Account <span className="num text-bone">{shortKey(vault.address)}</span> may lose {usd(view.rules.weeklyLoss)} in any seven days. Lost and at risk count
              together.
            </p>
          )}
        </div>
        {/* below the desktop width the gauge comes before the money form */}
        <div className="order-last col-span-12 sm:col-span-8 lg:order-none lg:col-span-4 lg:col-start-9">
          <span className="label">In the account</span>
          <div className="num mb-5 mt-3 text-[clamp(1.75rem,2.6vw,2.5rem)] leading-none">
            <Roll value={usd(snapshot.balance)} />
          </div>
          <Funds account={account} signer={signer} vault={vault} balance={snapshot.balance} walletUsdc={snapshot.walletUsdc} />
        </div>
        <div className="col-span-12">
          <Gauge
            limit={toNumber(view.rules.weeklyLoss)}
            lost={toNumber(view.lost)}
            risk={toNumber(vault.atRisk)}
            queued={looser}
            ghost={considered?.amount ?? 0}
            refusal={considered?.refusal ?? null}
            note={
              considered && !considered.refusal ? (
                <p className="text-sm text-bone-2">Dashed: what you are considering. It would take {usdNumber(considered.amount)} of the room.</p>
              ) : looser !== null ? (
                <p className="text-sm text-bone-2">Dotted: the looser limit of {usd(view.queued!.weeklyLoss)}, not in force yet.</p>
              ) : null
            }
          />
        </div>
      </div>

      <div className="cols rule mt-10 gap-y-14 pt-[clamp(2rem,4vw,3.5rem)] lg:mt-4">
        <div className="col-span-12 lg:col-span-7">
          {cluster.perps ? (
            <Ticket account={account} signer={signer} snapshot={live} onConsider={setTrade} />
          ) : (
            <p className="max-w-[34rem] leading-relaxed text-bone-2">Perps are not available on {cluster.name}: Jupiter Perps runs on mainnet only, and this page reaches it through the local copy.</p>
          )}
        </div>
        <div className="col-span-12 flex flex-col gap-12 lg:col-span-4 lg:col-start-9">
          <LockPanel account={account} signer={signer} vault={vault} now={now} />
          <RulesPanel account={account} signer={signer} vault={vault} view={view} />
          <KeyPanel account={account} signer={signer} vault={vault} />
        </div>
      </div>

      {snapshot.venue && (
        <div className="mt-[clamp(3rem,6vw,5.5rem)]">
          <Positions account={account} signer={signer} vault={vault} venue={snapshot.venue} held={snapshot.held} now={now} />
        </div>
      )}
      <div className="mt-[clamp(3rem,6vw,5.5rem)]">
        <Markets account={account} signer={signer} snapshot={live} now={now} onConsider={setStake} />
      </div>
      <div className="mt-[clamp(3rem,6vw,5.5rem)]">
        <Feed entries={account.feed} />
      </div>
    </>
  )
}
