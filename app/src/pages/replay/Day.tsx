import type { ReactNode } from 'react'
import { count, usdNumber, utcDay } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Gauge } from '@/ui/Gauge'
import { DAY, type Outcome } from './protocol'

function Line({ label, children, sub = false }: { label: string; children: ReactNode; sub?: boolean }) {
  return (
    <div className={`rule flex items-baseline justify-between gap-6 ${sub ? 'py-2' : 'py-3'}`}>
      <dt className={`text-[0.9375rem] text-bone-2 ${sub ? 'pl-5' : ''}`}>{label}</dt>
      <dd className="num text-right text-[0.9375rem]">{children}</dd>
    </div>
  )
}

/** Seconds of the day that fall inside a lock. */
function lockedFor(locks: [number, number][], from: number): number {
  let seconds = 0
  for (const [start, end] of locks) seconds += Math.max(0, Math.min(end, from + DAY) - Math.max(start, from))
  return seconds
}

function lockWords(seconds: number): string {
  if (seconds === 0) return 'No'
  if (seconds >= DAY - 60) return 'All day'
  const hours = Math.round(seconds / 3_600)
  return hours < 1 ? 'Under an hour' : `${hours} of 24 hours`
}

interface DayProps {
  outcome: Outcome
  day: number
  /** Whether the day is held or only pointed at. */
  held: boolean
  onShowRefused(time: number): void
}

/** One day of the replay on the gauge itself, as the account would have stood when the day ended. */
export function Day({ outcome, day, held, onShowRefused }: DayProps) {
  const { days, rules, locks } = outcome
  const from = days.start + day * DAY
  const lost = days.lost[day]
  const risk = days.atRisk[day]
  const refused = days.byLimit[day] + days.byLock[day] + days.byLeverage[day]
  const locked = lockedFor(locks, from)

  return (
    <div className="cols gap-y-2 lg:gap-y-10">
      <div className="col-span-12 lg:col-span-7">
        <div className="flex items-baseline justify-between gap-6 pb-6">
          <h3 className="num text-[clamp(1.5rem,2.4vw,2.25rem)] leading-none">{utcDay(from)}</h3>
          <span className="label text-right">{held ? 'Held' : 'Pointing'}, as the day ended</span>
        </div>
        <Gauge
          limit={rules.weeklyLoss}
          lost={lost}
          risk={risk}
          scale={Math.max(rules.weeklyLoss, lost + risk)}
          note={
            <p className="max-w-[34rem] text-sm text-bone-2">
              Under the limit. Lost counts the seven days that end with this one. At risk is what the open positions held at midnight.
            </p>
          }
        />
      </div>
      <dl className="col-span-12 self-start lg:col-span-4 lg:col-start-9">
        <Line label="Trades made">{count(days.made[day])}</Line>
        <Line label="Trades refused">
          <span className={refused > 0 ? 'text-signal' : ''}>{count(refused)}</span>
        </Line>
        {days.byLimit[day] > 0 && (
          <Line sub label="by the limit">
            {count(days.byLimit[day])}
          </Line>
        )}
        {days.byLock[day] > 0 && (
          <Line sub label="by the lock">
            {count(days.byLock[day])}
          </Line>
        )}
        {days.byLeverage[day] > 0 && (
          <Line sub label="by the leverage cap">
            {count(days.byLeverage[day])}
          </Line>
        )}
        <Line label="Liquidations">
          {count(days.liquidations[day])}
          <span className="text-bone-3"> of {count(days.realLiquidations[day])} real</span>
        </Line>
        <Line label="Locked">
          <span className={locked > 0 ? 'text-signal' : ''}>{lockWords(locked)}</span>
        </Line>
        <Line label="The real account, lost in the window">{usdNumber(days.realLost[day])}</Line>
        <Line label="The real account, at risk">{usdNumber(days.realAtRisk[day])}</Line>
        {refused > 0 && (
          <div className="rule pt-1">
            <Button look="text" onClick={() => onShowRefused(from)}>
              See what was refused that day
            </Button>
          </div>
        )}
      </dl>
    </div>
  )
}
