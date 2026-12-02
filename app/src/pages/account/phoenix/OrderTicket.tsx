import { LEVERAGE_ONE } from 'brake-sdk'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { marketOrder } from '@/chain/actions'
import { heldOn, previewOrder, type OrderPreview } from '@/chain/deskPreview'
import { lotsOf, type Exchange } from '@/chain/phoenix'
import type { Refused, Signer } from '@/chain/send'
import type { Snapshot } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { clock, leverage, toNumber, usd, usdNumber } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Fault, Refusal } from '@/ui/Refusal'
import { Segmented } from '@/ui/Segmented'
import { Line } from '../parts'
import type { Considered } from '../Ticket'
import { useOrder } from '../useOrder'
import { LeverageLine } from './CapMeter'

type Side = 'buy' | 'sell'

const SIDES = [
  { value: 'buy' as const, label: 'Buy, long' },
  { value: 'sell' as const, label: 'Sell, short' },
]

const coins = (n: number) => n.toFixed(2)

/** The figures behind a refusal, so the reason can be checked by eye. */
function figures(preview: OrderPreview, snapshot: Snapshot): string | undefined {
  switch (preview.refusal?.name) {
    case 'OverLeverage':
      return preview.leverage === Infinity ? 'nothing at Phoenix backs it' : `${leverage(preview.leverage ?? 0)} asked, cap ${leverage(preview.cap)}`
    case 'Locked':
      return `${clock(snapshot.view?.lockSeconds ?? 0)} to go`
    case 'PhoenixExcess':
      return `${usd(preview.uses)} of gains there, ${usd(snapshot.view?.room ?? 0n)} of room`
    case 'PhoenixOverdrawn':
      return 'bring home what is there first'
    default:
      return undefined
  }
}

function Verdict({ refused, preview, detail }: { refused: Refused | null; preview: OrderPreview | null; detail: string | undefined }) {
  if (refused) {
    return (
      <Refusal key="refused" verdict="Refused" by={refused.by} name={refused.name} code={refused.code} message={refused.message}>
        Nothing moved and no fee was paid. {refused.by === 'Brake' ? 'The answer came from the program itself.' : `The answer came from ${refused.by}, before the program looked.`}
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
  if (!preview) return <p className="text-[0.9375rem] leading-snug text-ink-2">A market order fills in the same transaction or does nothing. Nothing rests on the book.</p>

  const words = preview.thin
    ? 'Larger than everything quoted on that side. Phoenix would fill none of it.'
    : preview.venue
      ? "Inside the rules, but Phoenix's own margin would turn it down."
      : preview.reduce
        ? 'A way out. It only shrinks the position, so no lock and no limit is read for it.'
        : preview.uses > 0n
          ? `Inside the rules. The ${usd(preview.uses)} of gains at Phoenix would back it, so they count against the limit from then on.`
          : 'Inside the rules.'
  return (
    <motion.p key={words} className={`origin-left text-[0.9375rem] leading-snug ${preview.thin || preview.venue ? 'text-ink-2' : ''}`} {...arrive(-16)}>
      {words}
    </motion.p>
  )
}

interface OrderTicketProps {
  account: Account
  signer: Signer
  snapshot: Snapshot
  exchange: Exchange
  onConsider(considered: Considered | null): void
  /** Called with what was sent once the chain has answered, so the gauge can play it. */
  onStrike(amount: number, refused: boolean): void
}

/** One market order on SOL at Phoenix, judged against the rules as the program will judge it once it has filled. */
export function OrderTicket({ account, signer, snapshot, exchange, onConsider, onStrike }: OrderTicketProps) {
  const [side, setSide] = useState<Side>('buy')
  const [text, setText] = useState('')
  const order = useOrder(account, signer)
  const { vault } = snapshot
  const who = signer.publicKey

  const size = Number(text)
  const lots = text.trim() !== '' && Number.isFinite(size) && size > 0 ? lotsOf(exchange.market, size) : 0n
  const sell = side === 'sell'
  const preview = previewOrder(snapshot, exchange, sell, lots)
  const held = heldOn(snapshot, exchange)
  const detail = preview ? figures(preview, snapshot) : undefined
  const uses = preview ? toNumber(preview.uses) : 0
  const refusal = preview?.refusal ?? null

  useEffect(() => {
    onConsider(uses > 0 ? { amount: uses, refusal: refusal && { ...refusal, detail, verdict: 'Would be refused' } } : null)
    // the refusal is compared by name; its object is rebuilt on every poll
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uses, refusal?.name, detail, onConsider])

  if (!vault) return null

  const asking = <T,>(set: (value: T) => void) => (value: T) => {
    set(value)
    order.clear()
  }

  const submit = async () => {
    if (!preview) return
    const answer = await order.run(marketOrder(vault, who, sell, lots, preview.reduce, exchange))
    if (uses > 0 && answer !== 'failed') onStrike(uses, answer === 'refused')
    if (answer === 'landed') setText('')
  }

  const cap = (snapshot.view?.rules.maxLeverageBps ?? LEVERAGE_ONE) / LEVERAGE_ONE
  const sized = coins(Number(lots) / 10 ** exchange.market.baseLotDecimals)

  return (
    <div>
      <h3 className="head">Order</h3>
      <div className="mt-4">
        <Segmented<Side> wide label="Side" value={side} options={SIDES} onChange={asking<Side>(setSide)} />
      </div>
      <div className="mt-5">
        <Field
          big
          label="Size"
          unit="SOL"
          value={text}
          onChange={asking(setText)}
          hint={
            held ? (
              <button type="button" className="text-left underline decoration-rule-2 underline-offset-4 hover:text-ink" onClick={() => asking(setText)(coins(held.coins))}>
                {coins(held.coins)} SOL {held.long ? 'long' : 'short'} is open
              </button>
            ) : (
              'Hundredths of a SOL'
            )
          }
        />
      </div>

      <dl className="mt-6">
        <Line label="Fills at about" lead>
          {preview ? usdNumber(preview.price) : '-'}
        </Line>
        <Line label="Worth">{preview ? usd(preview.notional) : '-'}</Line>
        <LeverageLine value={preview?.leverage ?? null} cap={cap} shown={preview !== null} />
        <Line label="Liquidated from about">{preview?.band ? usdNumber(preview.band.liquidation) : '-'}</Line>
      </dl>

      <div className="rule min-h-[6.5rem] pt-4">
        <Verdict refused={order.refused} preview={preview} detail={detail} />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
        <Button look={refusal ? 'line' : 'solid'} onClick={submit} busy={order.busy} disabled={!preview}>
          {refusal ? 'Send it anyway' : `${sell ? 'Sell' : 'Buy'}${lots > 0n ? ` ${sized}` : ''} SOL${preview?.reduce ? ' to reduce' : ''}`}
        </Button>
        {refusal && <span className="text-sm text-ink-2">The program will say no. You can watch it.</span>}
      </div>
      <div className="mt-4 empty:hidden">
        <Fault message={order.failed} />
      </div>
    </div>
  )
}
