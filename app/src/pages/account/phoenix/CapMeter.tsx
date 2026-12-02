import { leverage } from '@/lib/format'

/** Share of the track the cap stands at. What is past it is the part an order may not reach. */
const CAP_AT = 2 / 3

interface CapMeterProps {
  /** Leverage of what would be open. Null for nothing open, infinite for nothing behind it. */
  value: number | null
  cap: number
}

const said = (value: number | null): string => (value === null ? '0x' : value === Infinity ? 'no backing' : leverage(value))

/** Leverage on the gauge's own terms: what fits lies left of the red line, what does not runs past it. */
export function CapMeter({ value, cap }: CapMeterProps) {
  const over = value !== null && value > cap
  const reach = value === null ? 0 : Math.min(1, (value / cap) * CAP_AT)
  const label = value === null ? 'Nothing open.' : `${value === Infinity ? 'Nothing backs it' : leverage(value)}, against a cap of ${leverage(cap)}.`
  return (
    <div className="relative mt-3 h-3" role="img" aria-label={label}>
      <div className="absolute inset-y-0 left-0 border-y border-l border-rule-2 bg-well" style={{ width: `${CAP_AT * 100}%` }} />
      <div className="hatch-out absolute inset-y-0 right-0 border-y border-rule" style={{ left: `${CAP_AT * 100}%` }} />
      <div
        className={`braked absolute inset-y-0 left-0 outline outline-1 -outline-offset-1 ${over ? 'hatch-refused bg-signal-wash outline-signal' : 'hatch-risk bg-risk-wash outline-risk'}`}
        style={{ width: `${reach * 100}%`, transition: 'width 420ms var(--ease-brake)' }}
      />
      <div className="absolute -inset-y-1 w-0.5 bg-signal" style={{ left: `calc(${CAP_AT * 100}% - 1px)` }} />
    </div>
  )
}

/** The leverage a preview would leave open, as a figure and on the meter. `shown` is off until there is something to judge. */
export function LeverageLine({ value, cap, shown }: CapMeterProps & { shown: boolean }) {
  return (
    <div className="rule py-3">
      <div className="flex items-baseline justify-between gap-6">
        <dt className="text-[0.9375rem] text-ink-2">Leverage it leaves open</dt>
        <dd className="num text-right text-[0.9375rem]">{shown ? `${said(value)} of ${leverage(cap)}` : '-'}</dd>
      </div>
      <CapMeter value={shown ? value : null} cap={cap} />
    </div>
  )
}
