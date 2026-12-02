import { LEVERAGE_ONE } from 'brake-sdk'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { bringAllHome, bringHome, moveIn } from '@/chain/actions'
import { previewHome, previewMove, type HomePreview, type MovePreview } from '@/chain/deskPreview'
import type { Exchange } from '@/chain/phoenix'
import type { Refused, Signer } from '@/chain/send'
import type { Snapshot } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { clock, leverage, parseAmount, toNumber, usd } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Fault, Refusal } from '@/ui/Refusal'
import { Segmented } from '@/ui/Segmented'
import { Line } from '../parts'
import type { Considered } from '../Ticket'
import { useOrder } from '../useOrder'
import { LeverageLine } from './CapMeter'

type Way = 'in' | 'out'

const WAYS = [
  { value: 'in' as const, label: 'To Phoenix' },
  { value: 'out' as const, label: 'Bring home' },
]

/** The figures behind a refusal, so the reason can be checked by eye. */
function figures(preview: MovePreview, amount: bigint, snapshot: Snapshot): string | undefined {
  switch (preview.refusal?.name) {
    case 'OverLimit':
      return `${usd(amount)} asked, ${usd(preview.room)} of room`
    case 'Locked':
      return `${clock(snapshot.view?.lockSeconds ?? 0)} to go`
    case 'PhoenixExcess':
      return `${usd(preview.uses)} would count, ${usd(preview.room)} of room`
    case 'ShareReserved':
      return `${usd(snapshot.vault?.funded.owed ?? 0n)} is owed`
    case 'PhoenixOverdrawn':
      return 'bring home what is there first'
    default:
      return undefined
  }
}

function Inward({ refused, preview, detail }: { refused: Refused | null; preview: MovePreview | null; detail: string | undefined }) {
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
  if (!preview) return <p className="text-[0.9375rem] leading-snug text-ink-2">What moves to Phoenix counts against the limit at once, whether or not it is traded.</p>
  const short = preview.short > 0n
  return (
    <motion.p key={String(short)} className={`origin-left text-[0.9375rem] leading-snug ${short ? 'text-ink-2' : ''}`} {...arrive(-16)}>
      {short ? `Inside the limit, but the vault can spare ${usd(preview.short)} less than this. Deposit first.` : `Inside the limit. It would leave ${usd(preview.room - preview.uses)} of room this week.`}
    </motion.p>
  )
}

function Homeward({ refused, preview, all }: { refused: Refused | null; preview: HomePreview | null; all: boolean }) {
  if (refused) {
    return (
      <Refusal key="refused" verdict="Refused" by={refused.by} name={refused.name} code={refused.code} message={refused.message}>
        Nothing moved and no fee was paid.{' '}
        {refused.name === 'OverLeverage' ? 'Close first, then bring it home: closing is never refused.' : refused.by !== 'Brake' ? `The answer came from ${refused.by}, before the program looked.` : ''}
      </Refusal>
    )
  }
  if (!preview) {
    return <p className="text-[0.9375rem] leading-snug text-ink-2">Bringing money home is a way out. No lock and no loss limit holds it back. With a position open it may not leave that position over the leverage cap.</p>
  }
  if (preview.short > 0n) return <p className="text-[0.9375rem] leading-snug text-ink-2">The Phoenix account holds {usd(preview.short)} less than this.</p>
  if (preview.venue) {
    return (
      <motion.p className="origin-left text-[0.9375rem] leading-snug text-ink-2" {...arrive(-16)}>
        Phoenix&apos;s own margin would turn this down first: with the position open it lets about {usd(preview.withdrawable ?? 0n)} out. Close first, then bring it home.
      </motion.p>
    )
  }
  if (preview.refusal) {
    const { name, code, message } = preview.refusal
    return (
      <Refusal key={name} verdict="Would be refused" by="Brake" name={name} code={code} message={message}>
        It would take collateral from under what is open. Close first, then bring it home: closing is never refused.{' '}
        <span className="num text-xs">
          {preview.leverage === Infinity ? 'nothing would back it' : `${leverage(preview.leverage ?? 0)} left open`}, cap {leverage(preview.cap)}
        </span>
      </Refusal>
    )
  }
  return (
    <motion.p className="origin-left text-[0.9375rem] leading-snug" {...arrive(-16)}>
      {all ? 'Everything, as the program reads it when the call runs, so the account ends empty. It comes back to the vault and nowhere else.' : 'A way out. It comes back to the vault and nowhere else.'}
    </motion.p>
  )
}

interface MoveProps {
  account: Account
  signer: Signer
  snapshot: Snapshot
  exchange: Exchange
  onConsider(considered: Considered | null): void
  /** Called with what was sent once the chain has answered, so the gauge can play it. */
  onStrike(amount: number, refused: boolean): void
}

/** Money between the vault and Phoenix. Going there it meets the limit. Coming home it meets nothing. */
export function Move({ account, signer, snapshot, exchange, onConsider, onStrike }: MoveProps) {
  const [way, setWay] = useState<Way>('in')
  const [text, setText] = useState('')
  // "everything" is asked of the program as such, so the field may show it in cents
  const [everything, setEverything] = useState(false)
  const order = useOrder(account, signer)
  const { vault, view, desk, balance } = snapshot
  const who = signer.publicKey

  const inward = way === 'in'
  const there = desk?.trader && desk.trader.collateral > 0n ? desk.trader.collateral : 0n
  const all = !inward && everything && there > 0n
  const amount = all ? there : parseAmount(text)
  const going = inward && amount !== null ? previewMove(snapshot, amount) : null
  const coming = !inward && amount !== null ? previewHome(snapshot, exchange, amount) : null
  const detail = going && amount !== null ? figures(going, amount, snapshot) : undefined
  const uses = going ? toNumber(going.uses) : 0
  const refusal = going?.refusal ?? null

  useEffect(() => {
    onConsider(uses > 0 ? { amount: uses, refusal: refusal && { ...refusal, detail, verdict: 'Would be refused' } } : null)
    // the refusal is compared by name; its object is rebuilt on every poll
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uses, refusal?.name, detail, onConsider])

  if (!vault || !view || !desk) return null
  const spare = balance > vault.funded.owed ? balance - vault.funded.owed : 0n
  const fits = spare < view.room ? spare : view.room
  const cap = view.rules.maxLeverageBps / LEVERAGE_ONE

  const asking = <T,>(set: (value: T) => void) => (value: T) => {
    set(value)
    setEverything(false)
    order.clear()
  }

  const takeAll = () => {
    asking(setText)((Math.floor(Number(there) / 1e4) / 100).toFixed(2))
    setEverything(true)
  }

  const submit = async () => {
    if (amount === null) return
    // all of it goes as everything, read inside the call, so the account ends empty whatever lands first
    const answer = await order.run(inward ? moveIn(vault, who, amount, exchange) : all ? bringAllHome(vault, who, exchange) : bringHome(vault, who, amount, exchange))
    if (inward && answer !== 'failed') onStrike(toNumber(amount), answer === 'refused')
    if (answer === 'landed') {
      setText('')
      setEverything(false)
    }
  }

  const blocked = amount === null || (inward ? !refusal && going !== null && going.short > 0n : coming !== null && coming.short > 0n)
  const foreseen = inward ? refusal : coming && coming.short === 0n && !coming.venue ? coming.refusal : null

  return (
    <div>
      <h3 className="head">Money at Phoenix</h3>
      <div className="mt-4">
        <Segmented<Way> wide label="To or from Phoenix" value={way} options={WAYS} onChange={asking<Way>(setWay)} />
      </div>
      <div className="mt-5">
        <Field
          big
          label={inward ? 'Move to Phoenix' : 'Bring home'}
          unit="USDC"
          value={text}
          onChange={asking(setText)}
          hint={
            <button type="button" className="text-left underline decoration-rule-2 underline-offset-4 hover:text-ink" onClick={() => (inward ? asking(setText)(String(toNumber(fits))) : takeAll())}>
              {inward ? `Room for ${usd(view.room)}. The vault can spare ${usd(spare)}` : `The Phoenix account holds ${usd(there)}`}
            </button>
          }
        />
      </div>

      {inward ? (
        <dl className="mt-6">
          <Line label="Fits under the limit" lead>
            {going ? usd(going.fits) : '-'}
          </Line>
          <Line label="The limit keeps in the vault">
            <span className={going && amount! > going.fits ? 'text-signal-ink' : ''}>{going ? usd(amount! - going.fits) : '-'}</span>
          </Line>
          <LeverageLine value={going?.leverage ?? null} cap={cap} shown={going !== null} />
          <Line label="Room left after">{going ? usd(going.room > going.uses ? going.room - going.uses : 0n) : '-'}</Line>
        </dl>
      ) : (
        <dl className="mt-6">
          <Line label="Counts as coming back" lead>
            {coming ? usd(coming.counted) : '-'}
          </Line>
          <Line label="Room it gives back">{coming ? usd(coming.frees) : '-'}</Line>
          <LeverageLine value={coming?.leverage ?? null} cap={cap} shown={coming !== null} />
          {vault.funded.shareBps > 0 ? (
            <Line label={`The second key's ${vault.funded.shareBps / 100}% of it`}>{coming ? usd(coming.share) : '-'}</Line>
          ) : (
            <Line label="Left at Phoenix">{coming ? usd(coming.left) : '-'}</Line>
          )}
        </dl>
      )}

      <div className="rule min-h-[6.5rem] pt-4">{inward ? <Inward refused={order.refused} preview={going} detail={detail} /> : <Homeward refused={order.refused} preview={coming} all={all} />}</div>

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
        <Button look={inward && !foreseen ? 'solid' : 'line'} onClick={submit} busy={order.busy} disabled={blocked}>
          {foreseen ? 'Send it anyway' : inward ? 'Move to Phoenix' : 'Bring it home'}
        </Button>
        {foreseen && <span className="text-sm text-ink-2">The program will say no. You can watch it.</span>}
      </div>
      <div className="mt-4 empty:hidden">
        <Fault message={order.failed} />
      </div>
    </div>
  )
}
