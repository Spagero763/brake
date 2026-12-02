import type { Vault } from 'brake-sdk'
import { useState, type ReactNode } from 'react'
import { useCluster } from '@/chain/cluster'
import { activate, coinsOf, liquidate, liquidationBand, priceBy, priceFollow, priceTo, quotesTo, type ExchangeFeed, type Holding, type PhoenixStatus } from '@/chain/phoenix'
import type { Desk } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { toNumber, usdNumber } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Roll } from '@/ui/Roll'
import { Key } from '../Key'
import { Notice } from '../parts'

const STEPS = [-5, -1, 1, 5]

/** The maker's quotes as the keeper starts with them. */
const QUOTES = { lots: 4_000, spread: 0.1 }

function Control({ name, stands, children }: { name: string; stands: string; children: ReactNode }) {
  return (
    <div className="rule py-5">
      <h3 className="text-[1.0625rem] font-medium leading-snug">{name}</h3>
      <p className="mt-1 text-sm leading-snug text-ink-2">{stands}</p>
      <div className="mt-3 flex flex-col items-start gap-3">{children}</div>
    </div>
  )
}

interface Said {
  about: string
  text: ReactNode
}

interface LocalPanelProps {
  account: Account
  feed: ExchangeFeed
  vault: Vault
  desk: Desk | null
  held: Holding | null
}

/**
 * Everything on the page that only a local chain allows, in one place. Each control stands in for
 * something a page cannot do on mainnet, and says what.
 */
export function LocalPanel({ account, feed, vault, desk, held }: LocalPanelProps) {
  const { cluster } = useCluster()
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const [price, setPrice] = useState('')
  const status = feed.exchange?.status ?? null
  const market = feed.exchange?.market ?? null

  // one call to the keeper at a time; what it answers is shown under the control that asked
  async function ask<T>(about: string, call: () => Promise<T>, answer: (value: T) => ReactNode | void) {
    setBusy(about)
    setSaid(null)
    try {
      const text = answer(await call())
      if (text) setSaid({ about, text })
      account.refresh()
    } catch (e) {
      setSaid({ about, text: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  const moved = (next: PhoenixStatus) => feed.take(next)
  const answer = (about: string) => said?.about === about && <p className="text-sm leading-relaxed text-ink">{said.text}</p>

  const wanted = Number(price)
  const band = held && desk?.trader ? liquidationBand(held, toNumber(desk.trader.collateral)) : null
  const middle = band ? Math.round(((band.liquidation + band.zero) / 2) * 100) / 100 : null
  const registered = desk !== null
  const active = desk?.view.activated ?? false
  const near = status && market ? coinsOf(market, BigInt(status.lots)).toFixed(2) : ''
  const far = status && market ? coinsOf(market, (BigInt(status.lots) * 5n) / 4n).toFixed(2) : ''

  return (
    <aside aria-labelledby="local-panel" className="border border-rule bg-plate px-5 pt-5">
      <h2 id="local-panel" className="head">
        Local chain
      </h2>
      <p className="mb-5 mt-2 text-sm leading-snug text-ink-2">
        These controls exist only on the local chain. Each stands in for something no page can do on mainnet. The keeper at {cluster.keeper?.replace(/^https?:\/\//, '')} carries
        them out.
      </p>

      {!status ? (
        <p className="rule py-5 text-[0.9375rem] leading-snug text-ink-2">
          {feed.down ? 'The keeper is not answering, so none of them can run. Start it with pnpm keeper.' : 'Asking the keeper.'}
        </p>
      ) : (
        // with the keeper silent every control would fail, so they are all closed at once
        <fieldset disabled={feed.down !== null} className="m-0 min-w-0 border-0 p-0">
          {feed.down && (
            <div className="rule py-4">
              <Notice tone="wait" title="The keeper has stopped answering">
                These are the last figures it gave. No control runs until it is back.
              </Notice>
            </div>
          )}
          <Control name="Price of SOL at Phoenix" stands="Stands in for the market. The keeper writes the price to the oracle and moves its quotes to it.">
            <p className="flex items-baseline gap-3">
              <Roll className="num text-[1.75rem] leading-none" value={usdNumber(status.sol)} />
              <span className="text-sm text-ink-2">{status.mode === 'mirror' ? 'following the local SOL price' : 'held where it was set'}</span>
            </p>
            <div className="flex w-full items-end gap-3">
              <div className="min-w-0 flex-1">
                <Field label="Set it to" unit="USD" value={price} onChange={setPrice} />
              </div>
              <Button look="line" className="!h-11 !px-4" busy={busy === 'price'} disabled={!(wanted > 0)} onClick={() => void ask('price', () => priceTo(cluster, wanted), moved)}>
                Set
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {STEPS.map((step) => (
                <button
                  key={step}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void ask('price', () => priceBy(cluster, step), moved)}
                  className="num h-9 rounded-[2px] border border-rule-2 px-3 text-xs text-ink transition-colors hover:border-ink disabled:opacity-35"
                >
                  {step > 0 ? '+' : '−'}
                  {Math.abs(step)}%
                </button>
              ))}
            </div>
            {band && middle !== null && (
              <p className="text-sm leading-snug text-ink-2">
                The open position is liquidated between <span className="num text-ink">{usdNumber(Math.min(band.liquidation, band.zero))}</span> and{' '}
                <span className="num text-ink">{usdNumber(Math.max(band.liquidation, band.zero))}</span>. Past that the account is empty and Phoenix turns a liquidation down, so
                step the price in.{' '}
                <button type="button" className="underline decoration-rule-2 underline-offset-4 hover:text-ink" onClick={() => setPrice(String(middle))}>
                  Use {usdNumber(middle)}
                </button>
              </p>
            )}
            {status.mode === 'held' && (
              <Button look="text" className="!h-8" disabled={busy !== null} onClick={() => void ask('price', () => priceFollow(cluster), moved)}>
                Follow the SOL price again
              </Button>
            )}
            {answer('price')}
          </Control>

          <Control name="Maker's quotes" stands="Stands in for everyone else on the order book. Without them an order has nothing to fill against.">
            <p className="text-sm leading-snug">
              {status.lots > 0 ? (
                <>
                  <span className="num">{near}</span> SOL at <span className="num">{usdNumber(status.spread)}</span> either side of the price, and <span className="num">{far}</span>{' '}
                  SOL at <span className="num">{usdNumber(status.spread * 5)}</span>.
                </>
              ) : (
                'Pulled. The book is empty.'
              )}
            </p>
            <Button
              look="text"
              className="!h-8"
              busy={busy === 'quotes'}
              disabled={busy !== null}
              onClick={() => void ask('quotes', () => quotesTo(cluster, status.lots > 0 ? 0 : QUOTES.lots, status.lots > 0 ? status.spread : QUOTES.spread), moved)}
            >
              {status.lots > 0 ? 'Pull the quotes' : 'Put the quotes back'}
            </Button>
            {answer('quotes')}
          </Control>

          <Control
            name="Activation"
            stands="Stands in for Phoenix's onboarding key. On mainnet only Phoenix can activate an account, and it does so itself. Here the keeper signs with a key of its own."
          >
            <p className="text-sm leading-relaxed">
              The stand-in <Key value={status.onboarder} name="The stand-in for Phoenix's onboarding key" />
            </p>
            <Button look={registered && !active ? 'solid' : 'line'} busy={busy === 'activate'} disabled={!registered || active || busy !== null} onClick={() => void ask('activate', () => activate(cluster, vault.address), () => undefined)}>
              {active ? 'The account is active' : registered ? 'Activate the account' : 'Register first'}
            </Button>
            {answer('activate')}
          </Control>

          <Control name="Liquidation" stands="Stands in for any liquidator. The keeper's key has no account at Phoenix and no permission from it, and tries to take the whole position.">
            <Button
              look="line"
              busy={busy === 'liquidate'}
              disabled={!held || busy !== null}
              onClick={() =>
                void ask(
                  'liquidate',
                  () => liquidate(cluster, vault.address),
                  (done) =>
                    done.liquidated ? (
                      <>
                        Liquidated by <Key value={done.by} name="The keeper's key" />. The program was not called, so its books do not know yet.
                      </>
                    ) : (
                      `Phoenix said no: ${done.reason ?? 'no reason given'}.`
                    ),
                )
              }
            >
              {held ? 'Try to liquidate it' : 'Nothing open to liquidate'}
            </Button>
            {answer('liquidate')}
          </Control>

          <p className="rule py-4 text-sm leading-snug text-ink-2">
            Funding has no control here. Phoenix charges it on the chain's own clock, and a local chain's clock cannot be hurried.
          </p>
        </fieldset>
      )}
    </aside>
  )
}
