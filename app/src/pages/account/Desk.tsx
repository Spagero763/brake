import { openBets, viewVault, type Vault } from 'brake-sdk'
import { useCallback, useMemo, useState } from 'react'
import { useCluster } from '@/chain/cluster'
import { heldOn } from '@/chain/deskPreview'
import { useExchange } from '@/chain/phoenix'
import type { Signer } from '@/chain/send'
import type { Snapshot } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { clock, timeOfDay, toNumber, usd, usdNumber } from '@/lib/format'
import { Gauge, type Strike } from '@/ui/Gauge'
import { Roll } from '@/ui/Roll'
import { Feed } from './Feed'
import { FundedPanel } from './FundedPanel'
import { Funds } from './Funds'
import { Key } from './Key'
import { LockPanel } from './LockPanel'
import { Markets } from './Markets'
import { Notice } from './parts'
import { Elsewhere } from './phoenix/Elsewhere'
import { LocalPanel } from './phoenix/LocalPanel'
import { PhoenixDesk } from './phoenix/PhoenixDesk'
import { Positions } from './Positions'
import { RulesPanel } from './RulesPanel'
import { Ticket, type Considered } from './Ticket'

interface DeskProps {
  account: Account
  /** The key the page signs with: the owner's, or the second key when the account names one made here. */
  signer: Signer
  snapshot: Snapshot
  vault: Vault
  now: number
}

/** Where the money at risk is, as one sentence. */
function whereabouts(phoenix: bigint, jupiter: bigint, outcomes: bigint): string | null {
  const places = [phoenix > 0n && `${usd(phoenix)} at Phoenix`, jupiter > 0n && `${usd(jupiter)} at Jupiter`, outcomes > 0n && `${usd(outcomes)} on outcomes`].filter(Boolean)
  return places.length > 0 ? `At risk: ${places.join(', ')}.` : null
}

/** The open account: the gauge, and everything that moves it. */
export function Desk({ account, signer, snapshot, vault, now }: DeskProps) {
  const { cluster } = useCluster()
  const feed = useExchange()
  const [move, setMove] = useState<Considered | null>(null)
  const [order, setOrder] = useState<Considered | null>(null)
  const [trade, setTrade] = useState<Considered | null>(null)
  const [stake, setStake] = useState<Considered | null>(null)
  const [strike, setStrike] = useState<Strike | null>(null)
  // the rules and the lock are read as of this second, not as of the last poll
  const view = useMemo(() => viewVault(vault, now), [vault, now])
  const live = useMemo(() => ({ ...snapshot, view }), [snapshot, view])
  const play = useCallback((amount: number, refused: boolean) => setStrike((last) => ({ id: (last?.id ?? 0) + 1, amount, refused })), [])

  const considered = move ?? order ?? trade ?? stake
  const looser = view.queued && view.queued.weeklyLoss > view.rules.weeklyLoss ? toNumber(view.queued.weeklyLoss) : null
  const asSecond = !signer.publicKey.equals(vault.owner)
  const held = feed.exchange ? heldOn(snapshot, feed.exchange) : null

  // the money at risk in the order it lies along the track: Phoenix, then Jupiter, then outcomes
  const atPhoenix = vault.phoenix.reserved + vault.phoenix.held
  const onOutcomes = openBets(vault).reduce((sum, bet) => sum + bet.cost, 0n)
  const atJupiter = vault.atRisk - atPhoenix - onOutcomes
  const where = whereabouts(atPhoenix, atJupiter, onOutcomes)

  return (
    <>
      {account.down && (
        <div className="pt-6">
          <Notice tone="wait" title={`${cluster.name} has stopped answering`}>
            What is shown was read at {timeOfDay(snapshot.now)} by the chain's clock. Nothing can be sent until it answers again. The page keeps asking.
          </Notice>
        </div>
      )}
      <div className="cols gap-y-[clamp(2.5rem,5vw,4.5rem)] pt-[clamp(2rem,5vw,4rem)]">
        <div className="col-span-12 lg:col-span-8">
          <span className="label">Room left this week</span>
          <div className="num -ml-[0.07em] mt-4 text-[clamp(3.25rem,10.5vw,9.5rem)] leading-[0.85] tracking-[-0.07em]">
            <Roll value={usd(view.room)} />
          </div>
          {view.locked ? (
            <p className="mt-6 max-w-[34rem] text-[0.9375rem] leading-snug text-wait-ink">
              Locked for <span className="num">{clock(view.lockSeconds)}</span>. Anything that adds risk is refused. Closing and bringing money home still work.
            </p>
          ) : view.room === 0n ? (
            <p className="mt-6 max-w-[34rem] text-[0.9375rem] leading-snug text-signal-ink">
              At the limit. No more money can be put at risk until some of it comes home or a loss is seven days old.
            </p>
          ) : (
            <p className="mt-6 max-w-[34rem] text-[0.9375rem] leading-relaxed text-ink-2">
              Account <Key value={vault.address} name="The account" /> may lose {usd(view.rules.weeklyLoss)} in any seven days. Lost and at risk count together.
            </p>
          )}
          {asSecond && (
            <p className="mt-4 max-w-[34rem] border-l-2 border-ink pl-4 text-[0.9375rem] leading-snug">
              Signing as the second key. It trades Phoenix inside the limit. Anything else it signs here is sent as it is, and the program refuses it.
            </p>
          )}
        </div>
        {/* below the desktop width the gauge comes before the money form */}
        <section aria-labelledby="vault-money" className="order-last col-span-12 sm:col-span-8 lg:order-none lg:col-span-4 lg:col-start-9">
          <h2 id="vault-money" className="label">
            In the vault
          </h2>
          <div className="num mb-5 mt-3 text-[clamp(1.75rem,2.6vw,2.5rem)] leading-none">
            <Roll value={usd(snapshot.balance)} />
          </div>
          <Funds account={account} signer={signer} vault={vault} balance={snapshot.balance} walletUsdc={asSecond ? (snapshot.second?.usdc ?? 0n) : snapshot.walletUsdc} />
        </section>
        <div className="col-span-12">
          <Gauge
            limit={toNumber(view.rules.weeklyLoss)}
            lost={toNumber(view.lost)}
            risk={toNumber(vault.atRisk)}
            queued={looser}
            ghost={considered?.amount ?? 0}
            refusal={considered?.refusal ?? null}
            locked={view.locked}
            strike={strike}
            parts={[toNumber(atPhoenix), toNumber(atJupiter), toNumber(onOutcomes)]}
            note={
              considered && !considered.refusal ? (
                <p className="text-sm text-ink-2">Dashed: what you are considering. It would take {usdNumber(considered.amount)} of the room.</p>
              ) : looser !== null ? (
                <p className="text-sm text-ink-2">Dotted: the looser limit of {usd(view.queued!.weeklyLoss)}, not in force yet.</p>
              ) : view.locked ? (
                <p className="text-sm text-ink-2">Barred in amber: the room that is left, closed to new risk until the lock runs out.</p>
              ) : where ? (
                <p className="text-sm text-ink-2">{where}</p>
              ) : null
            }
          />
        </div>
      </div>

      <div className="cols rule mt-10 gap-y-12 pt-[clamp(2rem,4vw,3.5rem)] lg:mt-4">
        {cluster.phoenix ? (
          <>
            <div className="col-span-12 lg:col-span-8">
              <PhoenixDesk account={account} signer={signer} snapshot={live} vault={vault} feed={feed} held={held} onMove={setMove} onOrder={setOrder} onStrike={play} />
            </div>
            <div className="col-span-12 lg:col-span-4">
              <LocalPanel account={account} feed={feed} vault={vault} desk={snapshot.desk} held={held} />
            </div>
          </>
        ) : (
          <div className="col-span-12">
            <Elsewhere />
          </div>
        )}
      </div>

      <div className="cols rule mt-[clamp(3rem,6vw,5.5rem)] gap-y-14 pt-[clamp(2rem,4vw,3.5rem)]">
        <div className="col-span-12 lg:col-span-7">
          {cluster.perps ? (
            <Ticket account={account} signer={signer} snapshot={live} onConsider={setTrade} onStrike={play} />
          ) : (
            <p className="max-w-[34rem] leading-relaxed text-ink-2">Jupiter Perps runs on mainnet only, and this page reaches it through the local chain.</p>
          )}
        </div>
        <div className="col-span-12 flex flex-col gap-12 lg:col-span-4 lg:col-start-9">
          <LockPanel account={account} signer={signer} vault={vault} now={now} />
          <RulesPanel account={account} signer={signer} vault={vault} view={view} />
          <FundedPanel account={account} signer={signer} vault={vault} second={snapshot.second} />
        </div>
      </div>

      {snapshot.venue && (
        <div className="mt-[clamp(3rem,6vw,5.5rem)]">
          <Positions account={account} signer={signer} vault={vault} venue={snapshot.venue} held={snapshot.held} now={now} />
        </div>
      )}
      <div className="mt-[clamp(3rem,6vw,5.5rem)]">
        <Markets account={account} signer={signer} snapshot={live} now={now} onConsider={setStake} onStrike={play} />
      </div>
      <div className="mt-[clamp(3rem,6vw,5.5rem)]">
        <Feed entries={account.feed} />
      </div>
    </>
  )
}
