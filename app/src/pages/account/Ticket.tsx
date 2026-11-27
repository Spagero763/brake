import type { Side } from 'brake-sdk'
import { motion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import { openPosition } from '@/chain/actions'
import { previewTrade, type TradePreview } from '@/chain/preview'
import type { Refused, Signer } from '@/chain/send'
import type { Snapshot } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { clock, leverage, parseAmount, toNumber, usd } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import type { GaugeRefusal } from '@/ui/Gauge'
import { Fault, Refusal } from '@/ui/Refusal'
import { Roll } from '@/ui/Roll'
import { Segmented } from '@/ui/Segmented'
import { useOrder } from './useOrder'

const SIDES = [
  { value: 'long' as const, label: 'Long' },
  { value: 'short' as const, label: 'Short' },
]

/** What a trade being typed would add to the gauge, and the refusal it would meet. */
export interface Considered {
  amount: number
  refusal: GaugeRefusal | null
}

/** The figures behind a refusal, so the reason can be checked by eye. */
function figures(preview: TradePreview, snapshot: Snapshot): string | undefined {
  switch (preview.refusal?.name) {
    case 'OverLimit':
      return `${usd(preview.uses)} asked, ${usd(preview.room)} of room`
    case 'OverLeverage':
      return `${leverage(preview.leverage)} asked, cap ${leverage(preview.cap)}`
    case 'Locked':
      return `${clock(snapshot.view?.lockSeconds ?? 0)} to go`
    default:
      return undefined
  }
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rule flex items-baseline justify-between gap-6 py-3">
      <dt className="text-[0.9375rem] text-bone-2">{label}</dt>
      <dd className="num text-right text-[0.9375rem]">{children}</dd>
    </div>
  )
}

/**
 * The answer to the trade as typed. Each answer replaces the last at once, so
 * figures typed fast never leave the space empty.
 */
function Verdict({ refused, preview, detail }: { refused: Refused | null; preview: TradePreview | null; detail: string | undefined }) {
  if (refused) {
    return (
      <Refusal key="refused" verdict="Refused" by={refused.by} name={refused.name} code={refused.code} message={refused.message}>
        Nothing moved and no fee was paid. The answer came from the program itself.
      </Refusal>
    )
  }
  if (preview?.refusal) {
    const { name, code, message } = preview.refusal
    return (
      <Refusal key={name} verdict="Would be refused" by="Brake" name={name} code={code} message={message}>
        {detail && <span className="num text-xs">{detail}</span>}
      </Refusal>
    )
  }
  if (!preview) {
    return <p className="text-[0.9375rem] leading-snug text-bone-2">Enter a size and what you will put in. What you put in is what counts against the limit.</p>
  }
  const short = preview.short > 0n
  return (
    <motion.p key={String(short)} className={`origin-left text-[0.9375rem] leading-snug ${short ? 'text-bone-2' : ''}`} {...arrive(-16)}>
      {short
        ? `Inside the rules, but the account holds ${usd(preview.short)} less than this needs. Deposit first.`
        : `Inside the rules. It would leave ${usd(preview.room - preview.uses)} of room this week.`}
    </motion.p>
  )
}

interface TicketProps {
  account: Account
  signer: Signer
  snapshot: Snapshot
  onConsider(considered: Considered | null): void
}

/** A new long or short on SOL, judged against the rules before it is sent. */
export function Ticket({ account, signer, snapshot, onConsider }: TicketProps) {
  const [side, setSide] = useState<Side>('long')
  const [sizeText, setSizeText] = useState('')
  const [collateralText, setCollateralText] = useState('')
  const order = useOrder(account, signer)
  const { vault, venue } = snapshot

  const size = parseAmount(sizeText)
  const collateral = parseAmount(collateralText)
  const preview = size !== null && collateral !== null ? previewTrade(snapshot, side, size, collateral) : null
  const detail = preview ? figures(preview, snapshot) : undefined
  const amount = preview ? toNumber(preview.uses) : 0
  const refusal = preview?.refusal ?? null

  useEffect(() => {
    onConsider(amount > 0 ? { amount, refusal: refusal && { ...refusal, detail, verdict: 'Would be refused' } } : null)
    // the refusal is compared by name; its object is rebuilt on every poll
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, refusal?.name, detail, onConsider])

  if (!vault || !venue) return null

  // a new question clears the last answer
  const asking = <T,>(set: (value: T) => void) => (value: T) => {
    set(value)
    order.clear()
  }

  const submit = async () => {
    if (size === null || collateral === null) return
    if (await order.run(openPosition(vault, side, size, collateral, venue.price))) {
      setSizeText('')
      setCollateralText('')
    }
  }

  return (
    <div>
      <div className="flex items-end justify-between gap-6">
        <div>
          <span className="label">Trade</span>
          <h2 className="display mt-2 text-[clamp(1.75rem,2.6vw,2.5rem)] tracking-[-0.035em]">SOL perpetual</h2>
        </div>
        <div className="text-right">
          <span className="label">Price here</span>
          <div className="num mt-2 text-[clamp(1.25rem,1.8vw,1.625rem)] leading-none">
            <Roll value={usd(venue.price)} />
          </div>
        </div>
      </div>

      <div className="mt-7">
        <Segmented<Side> wide label="Side" value={side} options={SIDES} onChange={asking<Side>(setSide)} />
      </div>
      <div className="mt-6 grid gap-6 sm:grid-cols-2">
        <Field big label="Size" unit="USD" value={sizeText} onChange={asking(setSizeText)} />
        <Field big label="You put in" unit="USDC" value={collateralText} onChange={asking(setCollateralText)} />
      </div>

      <dl className="mt-7">
        <Line label="Room it uses">{preview ? `${usd(preview.uses)} of ${usd(preview.room)}` : '-'}</Line>
        <Line label="Leverage">{preview ? `${leverage(preview.leverage)} of ${leverage(preview.cap)}` : '-'}</Line>
        <Line label="Liquidation price, estimated">{preview?.liquidation ? usd(preview.liquidation) : '-'}</Line>
      </dl>

      <div className="rule min-h-[7rem] pt-4">
        <Verdict refused={order.refused} preview={preview} detail={detail} />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
        <Button look={refusal ? 'line' : 'solid'} onClick={submit} busy={order.busy} disabled={!preview || (!refusal && preview.short > 0n)}>
          {refusal ? 'Send it anyway' : `Open ${side}`}
        </Button>
        {refusal && <span className="text-sm text-bone-2">The program will say no. You can watch it.</span>}
      </div>
      <div className="mt-4">
        <Fault message={order.failed} />
      </div>
    </div>
  )
}
