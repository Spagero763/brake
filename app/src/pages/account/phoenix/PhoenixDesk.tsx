import { BORNE_UNKNOWN, LEVERAGE_ONE, type Vault } from 'brake-sdk'
import { bringAllHome, bringHome, sync } from '@/chain/actions'
import type { Exchange, ExchangeFeed, Holding as Held } from '@/chain/phoenix'
import type { Signer } from '@/chain/send'
import type { Snapshot } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { leverage, usd, usdNumber } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Roll } from '@/ui/Roll'
import { Answer } from '../Answer'
import { Key } from '../Key'
import { Notice, Readout } from '../parts'
import type { Considered } from '../Ticket'
import { useOrder } from '../useOrder'
import { Holding } from './Holding'
import { Move } from './Move'
import { OrderTicket } from './OrderTicket'
import { Setup } from './Setup'

/** Why the account takes no new risk: it was written off, or it lost more than the vault had in it. */
function carried(written: boolean, leftover: bigint, borne: bigint): string {
  if (!written) {
    return `The Phoenix account lost ${usd(borne)} more than the vault had in it, so collateral that is not the vault's bore that. A gain there repays it before any of it is the vault's. Until it is repaid or the account is empty, anything that adds risk there is refused as PhoenixOverdrawn.`
  }
  const there =
    leftover > 0n
      ? `${usd(leftover)} of what the vault had counted there is still in the Phoenix account. Its loss is booked, and it stays counted at risk as well until it leaves.`
      : 'The Phoenix account was written off and is not empty yet.'
  return `${there} Until the account is empty, nothing it makes is counted and anything that adds risk there is refused as PhoenixOverdrawn.`
}

interface PhoenixDeskProps {
  account: Account
  signer: Signer
  snapshot: Snapshot
  vault: Vault
  feed: ExchangeFeed
  /** The vault's position in the desk's market. */
  held: Held | null
  onMove(considered: Considered | null): void
  onOrder(considered: Considered | null): void
  onStrike(amount: number, refused: boolean): void
}

/** The Phoenix leg of the account: getting onto the exchange, money there and back, one market, and what happens to it between calls. */
export function PhoenixDesk({ account, signer, snapshot, vault, feed, held, onMove, onOrder, onStrike }: PhoenixDeskProps) {
  const { exchange } = feed
  const { desk, view } = snapshot
  const order = useOrder(account, signer)
  // an account that cannot be read says nothing about its positions either way
  const outside = Boolean(desk?.view.changedOutside && desk.trader)
  const who = signer.publicKey
  const active = desk?.view.activated ?? false
  const there = desk?.trader && desk.trader.collateral > 0n ? desk.trader.collateral : 0n
  const room = view?.room ?? 0n
  const excess = desk !== null && !outside && desk.view.winnings > room
  const leftover = desk !== null && !outside ? desk.view.held : 0n
  // a loss the vault's own money could not hold, or a write-off, which cannot say how much that was
  const borne = vault.phoenix.borne
  const written = borne === BORNE_UNKNOWN
  const overdrawn = desk !== null && !outside && borne > 0n

  const home = (ex: Exchange, amount: bigint) => void order.run(bringHome(vault, who, amount, ex))

  return (
    <section aria-labelledby="phoenix-desk">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <h2 id="phoenix-desk" className="display text-[clamp(1.75rem,2.6vw,2.5rem)] tracking-[-0.035em]">
          SOL perpetual on Phoenix
        </h2>
        {exchange && (
          <p className="flex items-baseline gap-2.5 text-sm text-ink-2">
            Price there
            <Roll className="num text-[1.0625rem] text-ink" value={usdNumber(exchange.status.sol)} />
          </p>
        )}
      </div>

      {!exchange && (
        <p className="mt-5 max-w-[38rem] text-[0.9375rem] leading-snug text-ink-2">
          {feed.down
            ? 'The local exchange cannot be reached. The keeper says which accounts it has, and it is not answering: start it with pnpm keeper. What the program has on its books is still shown.'
            : 'Asking the keeper which exchange this chain has.'}
        </p>
      )}

      {active ? (
        <p className="mt-4 text-[0.9375rem] leading-relaxed text-ink-2">
          Account <Key value={vault.phoenix.trader} name="The account at Phoenix" /> is active. Only the program can trade it or withdraw from it.
        </p>
      ) : (
        <div className="mt-5">
          <Setup account={account} signer={signer} vault={vault} desk={desk} exchange={exchange} />
        </div>
      )}

      {desk && (
        <dl className="rule mt-6 grid grid-cols-2 gap-x-6 gap-y-5 py-5 sm:grid-cols-4">
          {/* until the program is told of a change from outside, its books are all that can be shown for certain */}
          {outside ? <Readout label="Still on the program's books" value={usd(vault.phoenix.book)} /> : <Readout label="The vault's, at Phoenix" value={usd(desk.view.book)} />}
          <Readout label="Counted at risk" mark="risk" value={usd(desk.view.reserved + desk.view.held)} />
          {desk.view.held > 0n ? <Readout label="Left after the write-off" value={usd(desk.view.held)} /> : <Readout label="Gains there" value={usd(outside ? 0n : desk.view.winnings)} />}
          <Readout
            label="Leverage open"
            value={outside ? 'not known' : `${desk.view.leverageBps === null ? '0x' : leverage(desk.view.leverageBps / LEVERAGE_ONE)} of ${leverage((view?.rules.maxLeverageBps ?? LEVERAGE_ONE) / LEVERAGE_ONE)}`}
          />
        </dl>
      )}

      <div className="flex flex-col gap-6 empty:hidden">
        {outside && (
          <Notice
            tone="lost"
            title="Changed from outside"
            action={
              <Button onClick={() => void order.run(sync(vault))} busy={order.busy}>
                Send the sync
              </Button>
            }
          >
            The position at Phoenix is not the one the program left there. Only the program can trade this account, so somebody else closed it: a liquidation. The program has
            not been told. Anyone may tell it. It then books the {usd(desk!.view.reserved)} counted there as lost, once, and locks the account for 24 hours.
          </Notice>
        )}
        {overdrawn && (
          <Notice
            tone={leftover > 0n ? 'risk' : 'refusal'}
            title={written ? 'Written off. Bring the rest home' : 'It lost more than the vault had there'}
            action={
              exchange && (
                <Button look="line" onClick={() => void order.run(bringAllHome(vault, who, exchange))} busy={order.busy} disabled={held !== null || there === 0n}>
                  Bring all {usd(there)} home
                </Button>
              )
            }
          >
            {carried(written, leftover, borne)} {held ? 'Close what is open first: closing is never refused.' : 'Bringing everything home clears it, and the book starts afresh.'}
          </Notice>
        )}
        {excess && (
          <Notice
            tone="refusal"
            title="A win is waiting at Phoenix"
            action={
              exchange && (
                <Button look="line" onClick={() => home(exchange, desk.view.winnings)} busy={order.busy}>
                  Bring {usd(desk.view.winnings)} home
                </Button>
              )
            }
          >
            {usd(desk.view.winnings)} of gains are in the Phoenix account, and the limit has {usd(room)} of room. Gains left there are margin for the next trade, so they
            have to fit under the limit first. Until they are home, anything that adds risk at Phoenix is refused as PhoenixExcess. Closing is not.
          </Notice>
        )}
        {(outside || overdrawn || excess) && <Answer order={order} />}
      </div>

      {exchange && desk && held && desk.trader && (
        <div className="rule mt-6 pt-5">
          <Holding account={account} signer={signer} vault={vault} exchange={exchange} held={held} collateral={desk.trader.collateral} />
        </div>
      )}

      {exchange && desk && (
        <div className="rule mt-6 grid gap-x-[clamp(1.5rem,3vw,3rem)] gap-y-12 pt-6 md:grid-cols-2">
          <Move account={account} signer={signer} snapshot={snapshot} exchange={exchange} onConsider={onMove} onStrike={onStrike} />
          {active && <OrderTicket account={account} signer={signer} snapshot={snapshot} exchange={exchange} onConsider={onOrder} onStrike={onStrike} />}
        </div>
      )}
    </section>
  )
}
