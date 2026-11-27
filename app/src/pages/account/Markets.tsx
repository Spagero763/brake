import { openBets, type Bet, type Market, type Vault } from 'brake-sdk'
import { useEffect, useState } from 'react'
import { buyOutcome, collect, redeemPairs, sellOutcome, writeOff } from '@/chain/actions'
import { useCluster } from '@/chain/cluster'
import { previewStake } from '@/chain/preview'
import type { Signer } from '@/chain/send'
import type { Snapshot } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { cents, parseAmount, span, toNumber, usd } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Refusal } from '@/ui/Refusal'
import { Roll } from '@/ui/Roll'
import { Answer } from './Answer'
import type { Considered } from './Ticket'
import { useOrder } from './useOrder'

const SHOWN = 8

function ending(market: Market, now: number): string {
  if (market.resolved) return `Resolved ${market.winner}`
  if (market.end <= now) return 'Ended, not yet resolved'
  return `Ends in ${span(market.end - now)}`
}

/** A price set large, with the side it buys after it in the text face. */
function Price({ side, price }: { side: 'yes' | 'no'; price: number }) {
  return (
    <p className="flex items-baseline gap-1.5">
      <Roll className="num text-[1.375rem] leading-none" value={cents(price)} />
      <span className="text-sm text-bone-2">{side}</span>
    </p>
  )
}

interface RowProps {
  market: Market
  bet: Bet | undefined
  now: number
  busy: boolean
  /** Null when there is no account to trade from. */
  vault: Vault | null
  stake: bigint | null
  run: ReturnType<typeof useOrder>['run']
}

function Row({ market, bet, now, busy, vault, stake, run }: RowProps) {
  const trading = !market.resolved && market.end > now
  // one yes and one no pay a unit back whatever state the market is in
  const pairs = bet ? (bet.yes < bet.no ? bet.yes : bet.no) : 0n
  return (
    <li className="rule grid grid-cols-2 items-center gap-x-6 gap-y-4 py-5 lg:grid-cols-[minmax(0,1.6fr)_6.5rem_6.5rem_minmax(0,1fr)_17.5rem]">
      <div className="col-span-2 min-w-0 lg:col-span-1">
        <p className="text-[1.0625rem] leading-snug">{market.name}</p>
        <p className="mt-1 text-sm text-bone-2">{ending(market, now)}</p>
      </div>
      <Price side="yes" price={market.yesPrice} />
      <Price side="no" price={market.noPrice} />
      <p className="col-span-2 text-sm leading-snug text-bone-2 empty:hidden lg:col-span-1 lg:empty:block">
        {bet && (
          <>
            Held: <span className="num text-bone">{usd(bet.cost)}</span> on{' '}
            <span className="num text-bone">{[bet.yes > 0n && `${toNumber(bet.yes).toFixed(2)} yes`, bet.no > 0n && `${toNumber(bet.no).toFixed(2)} no`].filter(Boolean).join(', ')}</span>
          </>
        )}
      </p>
      <div className="col-span-2 flex flex-wrap gap-2 empty:hidden lg:col-span-1 lg:min-h-12 lg:justify-end lg:empty:flex">
        {trading && vault && (
          <>
            <Button look="line" className="flex-1 !px-4 lg:flex-none" disabled={stake === null} busy={busy} onClick={() => void run(buyOutcome(vault, market, true, stake!))}>
              Buy yes
            </Button>
            <Button look="line" className="flex-1 !px-4 lg:flex-none" disabled={stake === null} busy={busy} onClick={() => void run(buyOutcome(vault, market, false, stake!))}>
              Buy no
            </Button>
          </>
        )}
        {trading && vault && bet && bet.yes > 0n && (
          <Button look="line" className="flex-1 !px-4 lg:flex-none" busy={busy} onClick={() => void run(sellOutcome(vault, market, true, bet.yes))}>
            Sell yes
          </Button>
        )}
        {trading && vault && bet && bet.no > 0n && (
          <Button look="line" className="flex-1 !px-4 lg:flex-none" busy={busy} onClick={() => void run(sellOutcome(vault, market, false, bet.no))}>
            Sell no
          </Button>
        )}
        {!market.resolved && vault && pairs > 0n && (
          <Button look="line" className="flex-1 !px-4 lg:flex-none" busy={busy} onClick={() => void run(redeemPairs(vault, market, pairs))}>
            Redeem pairs
          </Button>
        )}
        {!market.resolved && vault && bet && (
          <Button look="line" className="flex-1 !px-4 lg:flex-none" busy={busy} onClick={() => void run(writeOff(vault, market))}>
            Write off
          </Button>
        )}
        {market.resolved && vault && bet && (
          <Button look="line" className="flex-1 !px-4 lg:flex-none" busy={busy} onClick={() => void run(collect(vault, market))}>
            Collect
          </Button>
        )}
      </div>
    </li>
  )
}

interface MarketsProps {
  account: Account
  signer: Signer | null
  snapshot: Snapshot | null
  now: number
  onConsider(considered: Considered | null): void
}

/** Prediction markets on the pm-AMM. A stake counts against the limit in full, like collateral. */
export function Markets({ account, signer, snapshot, now, onConsider }: MarketsProps) {
  const { cluster } = useCluster()
  const [text, setText] = useState('')
  const order = useOrder(account, signer)
  const vault = snapshot?.vault ?? null
  const stake = parseAmount(text)
  const refusal = snapshot && stake !== null ? previewStake(snapshot, stake) : null
  const amount = stake === null ? 0 : toNumber(stake)
  const room = snapshot?.view?.room ?? 0n

  useEffect(() => {
    const detail = refusal?.name === 'OverLimit' ? `${usd(stake!)} asked, ${usd(room)} of room` : undefined
    onConsider(amount > 0 ? { amount, refusal: refusal && { ...refusal, detail, verdict: 'Would be refused' } } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, refusal?.name, room, onConsider])

  const bets = vault ? openBets(vault) : []
  const shown = account.markets.slice(0, SHOWN)

  return (
    <section aria-labelledby="markets">
      <div className="cols items-end gap-y-6 pb-5">
        <div className="col-span-12 lg:col-span-7">
          <h2 id="markets" className="head">
            Prediction markets
          </h2>
          <p className="mt-3 max-w-[34rem] text-[0.9375rem] leading-snug text-bone-2">
            Read from the pm-AMM program on {cluster.name}. A stake counts against the weekly limit in full. Selling is never blocked. Writing a stake off
            books what is left of it as lost.
          </p>
        </div>
        {vault && (
          <div className="col-span-12 sm:col-span-6 lg:col-span-4 lg:col-start-9">
            <Field
              label="Stake per buy"
              unit="USDC"
              value={text}
              onChange={(next) => {
                setText(next)
                order.clear()
              }}
            />
          </div>
        )}
      </div>

      <div className="rule flex flex-col gap-3 py-4 empty:hidden">
        {!order.refused && refusal && <Refusal verdict="Would be refused" by="Brake" name={refusal.name} code={refusal.code} message={refusal.message} />}
        <Answer order={order}>Nothing moved and no fee was paid.</Answer>
      </div>

      <ul>
        {shown.map((market) => (
          <Row
            key={market.address.toBase58()}
            market={market}
            now={now}
            vault={vault}
            stake={stake}
            busy={order.busy}
            run={order.run}
            bet={bets.find((bet) => bet.market.equals(market.address))}
          />
        ))}
        {shown.length === 0 && (
          <li className="rule py-5 text-[0.9375rem] text-bone-2">
            No markets on {cluster.name} yet.{cluster.keeper ? ' Create three with pnpm local markets seed.' : ''}
          </li>
        )}
      </ul>
      {account.markets.length > SHOWN && <p className="rule pt-4 text-sm text-bone-2">{account.markets.length - SHOWN} more markets are not shown.</p>}
    </section>
  )
}
