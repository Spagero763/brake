import type { ReactNode } from 'react'

const RADIUS = 43
const LENGTH = 2 * Math.PI * RADIUS
const HOURS = Array.from({ length: 24 }, (_, hour) => hour)

/** The lock: a ring that drains as its hours run out. `left` is the share still to go, 0 to 1. */
export function Ring({ left, children, className = '' }: { left: number; children?: ReactNode; className?: string }) {
  const share = Math.max(0, Math.min(1, left))
  return (
    <div className={`relative aspect-square ${className}`}>
      <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden>
        {HOURS.map((hour) => (
          <line key={hour} x1="48.5" x2={hour % 6 === 0 ? '50' : '49.5'} y1="0" y2="0" stroke="var(--color-line-2)" strokeWidth="0.5" transform={`translate(50 50) rotate(${hour * 15})`} />
        ))}
        <circle cx="50" cy="50" r={RADIUS} fill="none" stroke="var(--color-line)" strokeWidth="5" />
        <circle
          cx="50"
          cy="50"
          r={RADIUS}
          fill="none"
          className="braked"
          stroke="var(--color-signal)"
          strokeWidth="5"
          strokeDasharray={`${LENGTH * share} ${LENGTH}`}
          style={{ transition: 'stroke-dasharray 300ms var(--ease-brake)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-center">{children}</div>
    </div>
  )
}
