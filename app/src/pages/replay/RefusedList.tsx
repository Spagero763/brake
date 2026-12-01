import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { count, leverage, signed, span, usdNumber, utcMinute } from '@/lib/format'
import { Segmented } from '@/ui/Segmented'
import type { Outcome, Refusal, RefusedRow } from './protocol'
import { useWide } from './useWide'

type Why = 'all' | Refusal
type Went = 'all' | 'won' | 'lost'

const REASON: Record<Refusal, string> = {
  limit: 'Over the limit',
  lock: 'Locked',
  leverage: 'Over the leverage cap',
}

const WENT: { value: Went; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'won', label: 'Winners' },
  { value: 'lost', label: 'Losers' },
]

const ROW = { wide: 60, narrow: 128 }
const SPARE = 6

function behind(row: RefusedRow, cap: number | undefined): string {
  if (row.reason === 'limit') return row.needed === undefined ? `${usdNumber(row.collateral)} asked, ${usdNumber(row.room)} of room` : `${usdNumber(row.needed)} needed inside, ${usdNumber(row.room)} allowed`
  if (row.reason === 'lock') return row.lockedUntil === null ? 'A liquidation less than a day before' : `Until ${utcMinute(row.lockedUntil)}`
  const asked = row.collateral > 0 ? leverage(row.size / row.collateral) : ''
  return cap === undefined ? asked : `${asked} asked, cap ${leverage(cap)}`
}

function fate(row: RefusedRow): string {
  if (row.fate === 'open' || row.endedAt === null) return 'Still open'
  const after = span(row.endedAt - row.time)
  return row.fate === 'liquidated' ? `Liquidated ${after} later` : `Closed ${after} later`
}

function Trade({ row, cap, top, height }: { row: RefusedRow; cap: number | undefined; top: number; height: number }) {
  const won = row.result > 0
  return (
    <li
      className="absolute inset-x-0 grid grid-cols-[1fr_auto] content-center items-baseline gap-x-6 gap-y-1 border-t border-rule lg:grid-cols-[10.5rem_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)_7.5rem]"
      style={{ top, height }}
    >
      <a
        className="num text-xs text-ink-2 underline-offset-4 hover:text-ink hover:underline"
        href={`https://solscan.io/tx/${row.signature}`}
        target="_blank"
        rel="noreferrer"
        title="The transaction, on Solscan"
      >
        {utcMinute(row.time)}
      </a>
      <span className="row-span-2 self-center text-right lg:order-5 lg:row-span-1">
        <span className={`num text-[0.9375rem] ${won ? 'text-ink' : 'text-ink-2'}`}>{row.fate === 'open' && row.result === 0 ? 'open' : signed(row.result)}</span>
      </span>
      <span className="text-[0.9375rem] leading-snug">
        <span className="capitalize">{row.side}</span> {row.market.replace('-PERP', '')}
        <span className="num ml-2.5 text-xs text-ink-2">
          {row.needed !== undefined ? usdNumber(row.size) : row.size > 0 ? `${usdNumber(row.size)} on ${usdNumber(row.collateral)}` : `${usdNumber(row.collateral)} added`}
        </span>
      </span>
      <span className="col-span-2 leading-snug lg:col-span-1">
        <span className="label !text-signal-ink">{REASON[row.reason]}</span>
        <span className="num ml-2.5 text-xs text-ink-2">{behind(row, cap)}</span>
      </span>
      <span className={`col-span-2 text-[0.9375rem] leading-snug lg:col-span-1 ${won ? '' : 'text-ink-2'}`}>{fate(row)}</span>
    </li>
  )
}

interface RefusedListProps {
  outcome: Outcome
  /** Brings the first trade refused at or after a time to the top. */
  jump: { time: number; nonce: number } | null
}

/** Every trade the rules would have refused, with what it went on to do in the real account. */
export function RefusedList({ outcome, jump }: RefusedListProps) {
  const { refused, refusedBy, rules } = outcome
  const [why, setWhy] = useState<Why>('all')
  const [went, setWent] = useState<Went>('all')
  const [top, setTop] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const wide = useWide('64rem')
  const height = wide ? ROW.wide : ROW.narrow

  // a jump from the strip clears the filters, so the day asked for is there to land on
  const [seen, setSeen] = useState(jump?.nonce)
  if (seen !== jump?.nonce) {
    setSeen(jump?.nonce)
    setWhy('all')
    setWent('all')
  }

  const tally = useMemo(() => {
    let won = 0
    let wonSum = 0
    let lost = 0
    let lostSum = 0
    let open = 0
    for (const row of refused) {
      if (row.fate === 'open') open += 1
      if (row.result > 0) {
        won += 1
        wonSum += row.result
      } else if (row.result < 0) {
        lost += 1
        lostSum += row.result
      }
    }
    return { won, wonSum, lost, lostSum, open }
  }, [refused])

  const rows = useMemo(
    () => refused.filter((row) => (why === 'all' || row.reason === why) && (went === 'all' || (went === 'won' ? row.result > 0 : row.result < 0))),
    [refused, why, went],
  )

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node || !jump) return
    const at = refused.findIndex((row) => row.time >= jump.time)
    node.scrollTop = Math.max(0, at) * height
    node.scrollIntoView({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.nonce])

  const reasons: { value: Why; label: string }[] = [
    { value: 'all', label: `All ${count(refused.length)}` },
    { value: 'limit', label: `Limit ${count(refusedBy.limit)}` },
    { value: 'lock', label: `Lock ${count(refusedBy.lock)}` },
    ...(rules.maxLeverage ? [{ value: 'leverage' as const, label: `Cap ${count(refusedBy.leverage)}` }] : []),
  ]

  const shown = Math.min(rows.length, wide ? 9 : 4)
  const first = Math.max(0, Math.floor(top / height) - SPARE)
  const last = Math.min(rows.length, Math.ceil(top / height) + shown + SPARE)

  if (refused.length === 0) {
    return <p className="rule py-5 text-[0.9375rem] text-ink-2">Nothing was refused. Every trade in this history fits inside the limit.</p>
  }

  return (
    <div>
      <p className="max-w-[44rem] text-[clamp(1rem,1.25vw,1.1875rem)] leading-relaxed">
        Of {count(refused.length)} refused trades, <span className="num">{count(tally.won)}</span> went on to make money in the real account,{' '}
        <span className="num whitespace-nowrap">{signed(tally.wonSum)}</span> between them, and <span className="num">{count(tally.lost)}</span> went on to lose{' '}
        <span className="num whitespace-nowrap">{signed(tally.lostSum)}</span>.{tally.open > 0 ? ` ${count(tally.open)} ${tally.open === 1 ? 'is' : 'are'} still open.` : ''} The limit cannot tell them apart.
      </p>
      <div className="mt-7 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Segmented<Why>
          wide={!wide}
          label="Reason"
          value={why}
          options={reasons}
          onChange={(next) => {
            setWhy(next)
            scroller.current?.scrollTo(0, 0)
          }}
        />
        <Segmented<Went>
          wide={!wide}
          label="What it went on to do"
          value={went}
          options={WENT}
          onChange={(next) => {
            setWent(next)
            scroller.current?.scrollTo(0, 0)
          }}
        />
      </div>
      <div className="mt-5 hidden grid-cols-[10.5rem_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)_7.5rem] gap-x-6 pb-3 lg:grid" aria-hidden>
        <span className="label">Refused at, UTC</span>
        <span className="label">Trade</span>
        <span className="label">Reason</span>
        <span className="label">In the real account</span>
        <span className="label text-right">Its result</span>
      </div>
      <div ref={scroller} className="strip-scroll mt-5 overflow-y-auto border-b border-rule lg:mt-0" style={{ height: shown * height + 1 }} onScroll={(event) => setTop(event.currentTarget.scrollTop)} tabIndex={0}>
        <ol className="relative" style={{ height: rows.length * height }} aria-label={`${count(rows.length)} refused trades`}>
          {rows.slice(first, last).map((row, i) => (
            <Trade key={row.signature} row={row} cap={rules.maxLeverage} top={(first + i) * height} height={height} />
          ))}
        </ol>
      </div>
      <p className="mt-3 text-sm text-ink-2">
        {rows.length === 0
          ? 'None of the refused trades match.'
          : `${count(rows.length)} ${rows.length === 1 ? 'trade' : 'trades'}, oldest first. A result is what the trade's own money made or lost after fees. For one still open, only what has been paid out.`}
      </p>
    </div>
  )
}
