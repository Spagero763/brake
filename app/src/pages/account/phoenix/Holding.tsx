import type { Vault } from 'brake-sdk'
import { motion } from 'motion/react'
import { marketOrder } from '@/chain/actions'
import { liquidationBand, result, type Exchange, type Holding as Held, type Band } from '@/chain/phoenix'
import type { Signer } from '@/chain/send'
import type { Account } from '@/chain/useAccount'
import { signed, toNumber, usdNumber } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Button } from '@/ui/Button'
import { Roll } from '@/ui/Roll'
import { Answer } from '../Answer'
import { useOrder } from '../useOrder'

const Figure = ({ children }: { children: string }) => <span className="num text-ink">{children}</span>

interface PriceLineProps {
  held: Held
  mark: number
  band: Band | null
}

/**
 * The position on a line of prices: where it was entered, where the price is now, and the
 * stretch in which Phoenix liquidates it. Past the far end of that stretch the account is
 * empty and Phoenix turns a liquidation down.
 */
function PriceLine({ held, mark, band }: PriceLineProps) {
  const points = [held.entry, mark, ...(band ? [band.liquidation, band.zero] : [])]
  const low = Math.min(...points)
  const high = Math.max(...points)
  const pad = Math.max((high - low) * 0.12, held.entry * 0.01)
  const at = (price: number) => `${((price - (low - pad)) / (high - low + pad * 2)) * 100}%`
  const inside = band !== null && mark <= Math.max(band.liquidation, band.zero) && mark >= Math.min(band.liquidation, band.zero)
  const label = band
    ? `Entered at ${usdNumber(held.entry)}, price now ${usdNumber(mark)}. Liquidated between ${usdNumber(band.liquidation)} and ${usdNumber(band.zero)}.`
    : `Entered at ${usdNumber(held.entry)}, price now ${usdNumber(mark)}. No price above zero liquidates it.`

  return (
    <div role="img" aria-label={label}>
      <div className="relative h-5 border-y border-rule-2 bg-well">
        {band && (
          <>
            {/* past where the account is empty: off the road */}
            <div className="hatch-out absolute inset-y-0" style={held.long ? { left: 0, width: at(band.zero) } : { left: at(band.zero), right: 0 }} />
            <div
              className="braked absolute inset-y-0 bg-ink"
              style={{ left: at(Math.min(band.liquidation, band.zero)), width: `calc(${at(Math.max(band.liquidation, band.zero))} - ${at(Math.min(band.liquidation, band.zero))})`, transition: 'left 420ms var(--ease-brake), width 420ms var(--ease-brake)' }}
            />
          </>
        )}
        <div className="braked absolute -inset-y-1 w-px bg-ink" style={{ left: at(held.entry), transition: 'left 420ms var(--ease-brake)' }} />
        <div className="braked absolute -inset-y-1.5 w-[3px] -translate-x-1/2 bg-risk" style={{ left: at(mark), transition: 'left 420ms var(--ease-brake)' }} />
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm text-ink-2">
        <div className="flex items-center gap-2">
          <span className="h-3 w-[3px] bg-risk" aria-hidden />
          <dt>Price now</dt>
          <dd className={`num ${inside ? 'text-ink' : ''}`}>
            <Roll value={usdNumber(mark)} />
          </dd>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-3 w-px bg-ink" aria-hidden />
          <dt>Entered at</dt>
          <dd className="num">{usdNumber(held.entry)}</dd>
        </div>
        {band && (
          <div className="flex items-center gap-2">
            <span className="size-2.5 bg-ink" aria-hidden />
            <dt>Liquidated between</dt>
            <dd className="num">
              {usdNumber(Math.min(band.liquidation, band.zero))} and {usdNumber(Math.max(band.liquidation, band.zero))}
            </dd>
          </div>
        )}
      </dl>
    </div>
  )
}

interface HoldingProps {
  account: Account
  signer: Signer
  vault: Vault
  exchange: Exchange
  held: Held
  /** USDC in the Phoenix account, which is what stands behind the position there. */
  collateral: bigint
}

/** The open position at Phoenix, and the way out of it. */
export function Holding({ account, signer, vault, exchange, held, collateral }: HoldingProps) {
  const order = useOrder(account, signer)
  const mark = exchange.status.sol
  const so = result(held, mark)
  const band = liquidationBand(held, toNumber(collateral))

  return (
    <motion.div className="origin-left" {...arrive(-20)}>
      <div className="grid grid-cols-[1fr_auto] items-end gap-x-6 gap-y-4">
        <p className="flex items-baseline gap-2.5">
          <span className="display text-2xl tracking-[-0.03em]">{held.long ? 'Long' : 'Short'}</span>
          <span className="num text-[1.0625rem]">{held.coins.toFixed(2)}</span>
          <span className="text-sm text-ink-2">SOL</span>
        </p>
        <div className="text-right">
          <Roll className="num text-[clamp(1.5rem,2.2vw,2rem)] leading-none" value={signed(so)} />
          <p className="mt-1.5 text-sm text-ink-2">so far, before fees</p>
        </div>
      </div>
      <div className="mt-4">
        <PriceLine held={held} mark={mark} band={band} />
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <p className="max-w-[30rem] text-sm leading-relaxed text-ink-2">
          Worth <Figure>{usdNumber(held.coins * mark)}</Figure> on <Figure>{usdNumber(toNumber(collateral))}</Figure> in the Phoenix account. Closing is a way out: no
          lock and no limit holds it back.
        </p>
        <Button look="line" busy={order.busy} onClick={() => void order.run(marketOrder(vault, signer.publicKey, held.long, held.lots, true, exchange))}>
          Close it
        </Button>
      </div>
      <div className="mt-3 flex flex-col gap-3 empty:hidden">
        <Answer order={order} />
      </div>
    </motion.div>
  )
}
