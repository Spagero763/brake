import type { ReactNode } from 'react'

const HOURS = 72
const DAYS = [24, 48, 72]

/**
 * A queued rule: a tape pulled in from 72 hours to none. Its length is the
 * wait that is left, and the rule takes force when the end reaches the stop.
 */
export function Tape({ left, children }: { left: number; children?: ReactNode }) {
  const share = Math.max(0, Math.min(1, left))
  return (
    <div className="pt-7" aria-hidden>
      <div className="relative h-5">
        <div
          className="absolute inset-0"
          style={{ backgroundImage: `repeating-linear-gradient(90deg, var(--color-line-2) 0 1px, transparent 1px calc(100% / ${HOURS}))` }}
        />
        <div className="absolute inset-y-0 left-0 w-px bg-bone" />
        <div className="braked absolute left-0 top-1.5 h-2 bg-bone" style={{ width: `${share * 100}%`, transition: 'width 300ms var(--ease-brake)' }} />
        <div className="braked absolute -top-7 bottom-0 w-0 border-l border-bone" style={{ left: `${share * 100}%`, transition: 'left 300ms var(--ease-brake)' }}>
          {/* the figure sits on whichever side of the end has room for it */}
          <div className={`absolute top-0 whitespace-nowrap ${share > 0.6 ? 'right-0 pr-2' : 'left-0 pl-2'}`}>{children}</div>
        </div>
      </div>
      <div className="relative mt-1.5 h-4">
        <span className="label absolute left-0">Now</span>
        {DAYS.map((hours) => (
          <span key={hours} className="label absolute -translate-x-full" style={{ left: `${(hours / HOURS) * 100}%` }}>
            {hours}h
          </span>
        ))}
      </div>
    </div>
  )
}
