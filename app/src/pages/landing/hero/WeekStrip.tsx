import type { Week } from '@/data/week'
import { utcWeekday } from '@/lib/format'
import { useWidth } from '@/lib/useWidth'
import type { Step } from './script'

const DAY = 86_400
const DAYS = 7
/** Fills minutes apart would land on one pixel, so each is kept this far from the one before. */
const APART = { wide: 10, narrow: 6 }
const TALLEST = 26
const SHORTEST = 7

interface WeekStripProps {
  week: Week
  step: Step
  /** Called with the index of a fill when its mark is pressed. */
  onPick: (fill: number) => void
}

/**
 * The seven days as a strip chart. Orders and money going in stand above the
 * line, a liquidation drops below it, and a lock runs along it for its 24 hours.
 */
export function WeekStrip({ week, step, onPick }: WeekStripProps) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const span = DAYS * DAY
  const linear = (time: number) => ((time - week.start) / span) * width
  const apart = width < 520 ? APART.narrow : APART.wide
  // a block is never drawn wider than the limit, so a mark is never taller than the limit's
  const most = Math.min(week.limit, Math.max(1, ...week.fills.map((fill) => fill.collateral)))

  const places: number[] = []
  week.fills.forEach((fill, i) => places.push(Math.max(linear(fill.time), i > 0 ? places[i - 1] + apart : 0)))

  const reached = step.fill !== null ? places[step.fill] : Math.max(linear(step.time), ...week.fills.map((fill, i) => (fill.time <= step.time ? places[i] : 0)))
  const played = (i: number) => week.fills[i].time < step.time || (step.fill !== null && i <= step.fill)

  return (
    <div aria-hidden>
      <div ref={ref} className="relative h-[3.25rem]">
        {width > 0 && (
          <>
            {Array.from({ length: DAYS + 1 }, (_, day) => (
              <span key={day} className="absolute top-[1.375rem] h-4 w-px bg-rule-2" style={{ left: Math.min(width - 1, (width * day) / DAYS) }} />
            ))}
            <span className="absolute inset-x-0 top-[2.25rem] h-px bg-ink/50" />
            <span className="braked absolute top-0 h-full w-px bg-ink/30" style={{ left: 0, transform: `translateX(${Math.min(width - 1, reached)}px)`, transition: 'transform 450ms var(--ease-brake)' }}>
              <span className="absolute -left-[3px] top-0 size-[7px] bg-ink" />
            </span>
            {week.locks.map(([from, until]) => {
              const left = linear(from)
              const shown = step.time >= from
              return (
                <span
                  key={from}
                  className="hatch-wait braked absolute top-[2.4375rem] h-[5px] origin-left"
                  style={{
                    left,
                    width: Math.min(width, linear(until)) - left,
                    transform: `scaleX(${shown ? Math.min(1, Math.max(0.02, (step.time - from) / (until - from))) : 0})`,
                    transition: 'transform 500ms var(--ease-brake)',
                  }}
                />
              )
            })}
            {week.fills.map((fill, i) => {
              const done = played(i)
              const height = SHORTEST + (TALLEST - SHORTEST) * (Math.min(fill.collateral, most) / most)
              const refused = fill.verdict !== 'allowed'
              const colour = !done ? 'bg-rule-2' : refused ? 'bg-signal' : 'bg-ink'
              return (
                <button
                  key={fill.signature}
                  type="button"
                  tabIndex={-1}
                  onClick={() => onPick(i)}
                  className="absolute top-0 h-full w-[10px] -translate-x-1/2 cursor-pointer"
                  style={{ left: places[i] }}
                >
                  {fill.action === 'increase' || fill.action === 'deposit' ? (
                    <>
                      <span className={`absolute bottom-[1rem] left-1/2 w-[3px] -translate-x-1/2 transition-colors duration-150 ${colour}`} style={{ height }} />
                      {refused && <span className={`absolute left-1/2 h-[2px] w-[9px] -translate-x-1/2 transition-colors duration-150 ${colour}`} style={{ bottom: `calc(1rem + ${height}px)` }} />}
                    </>
                  ) : (
                    <span
                      className={`absolute left-1/2 top-[2.25rem] w-[3px] -translate-x-1/2 transition-colors duration-150 ${colour} ${fill.action === 'liquidation' ? 'h-[14px]' : 'h-[6px]'}`}
                    />
                  )}
                </button>
              )
            })}
          </>
        )}
      </div>
      <div className="grid grid-cols-7 pt-1">
        {Array.from({ length: DAYS }, (_, day) => {
          const [weekday, date] = utcWeekday(week.start + day * DAY).split(' ')
          return (
            <span key={day} className="num pl-1 text-[0.6875rem] text-ink-3">
              <span className="max-xs:hidden">{weekday} </span>
              {date}
            </span>
          )
        })}
      </div>
    </div>
  )
}
