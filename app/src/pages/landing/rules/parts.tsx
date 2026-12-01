import { useReducedMotion } from 'motion/react'
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { clock } from '@/lib/format'
import { Roll } from '@/ui/Roll'

const SWATCH = {
  lost: 'bg-ink',
  risk: 'hatch-risk bg-risk-wash outline outline-1 -outline-offset-1 outline-risk',
  room: 'bg-well outline outline-1 -outline-offset-1 outline-rule-2',
  limit: '!w-[3px] bg-signal',
  ask: 'hatch-risk bg-plate outline-dashed outline-1 -outline-offset-1 outline-risk',
  wait: 'hatch-wait bg-wait-wash',
}

export function Readout({ kind, label, value }: { kind: keyof typeof SWATCH; label: string; value: string }) {
  return (
    <div className="flex min-w-[5.5rem] flex-col gap-1.5">
      <dt className="label flex items-center gap-2 whitespace-nowrap">
        <span className={`size-2.5 shrink-0 ${SWATCH[kind]}`} aria-hidden />
        {label}
      </dt>
      <dd className={`num text-[1.125rem] leading-none ${kind === 'limit' ? 'text-signal-ink' : ''}`}>
        <Roll value={value} />
      </dd>
    </div>
  )
}

export function Press({ solid = false, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { solid?: boolean }) {
  return (
    <button
      type="button"
      className={`inline-flex h-10 items-center rounded-[2px] border border-ink px-4 text-[0.9375rem] font-medium transition-[transform,background-color,color] duration-100 ease-out active:scale-x-[0.975] disabled:pointer-events-none disabled:opacity-35 ${
        solid ? 'bg-ink text-ground hover:bg-black' : 'hover:bg-ink hover:text-ground'
      } ${className}`}
      {...rest}
    />
  )
}

/** One rule: what it says on the left, the thing to try on a plate beside it. */
export function Rule({ count, title, children, demo }: { count: number; title: string; children: ReactNode; demo: ReactNode }) {
  return (
    <li className="cols gap-y-6 border-t border-rule py-[clamp(2rem,5vh,3.5rem)] first:border-t-0 first:pt-0">
      <div className="col-span-12 lg:col-span-4">
        <p className="num text-[0.8125rem] text-ink-3">Rule {count} of 3</p>
        <h3 className="display mt-2 text-[clamp(1.75rem,2.6vw,2.5rem)]">{title}</h3>
        <div className="mt-4 flex max-w-[30rem] flex-col gap-3 text-ink-2">{children}</div>
      </div>
      <div className="col-span-12 border border-rule bg-plate p-4 sm:p-6 lg:col-span-8">{demo}</div>
    </li>
  )
}

interface CountdownProps {
  /** A new value starts the wait again. Null is no wait. */
  run: number | null
  /** How long the real wait is, in seconds. */
  seconds: number
  /** How long it is played in, in milliseconds. */
  over: number
  /** Marks along the tape, in hours. */
  marks: number[]
  onDone: () => void
  children?: ReactNode
}

/**
 * A wait as a tape drawn in from its full length to nothing, with the time
 * left counted beside it. The clock is run fast so the whole wait can be watched.
 */
export function Countdown({ run, seconds, over, marks, onDone, children }: CountdownProps) {
  const figure = useRef<HTMLSpanElement>(null)
  const tape = useRef<HTMLSpanElement>(null)
  const done = useRef(onDone)
  const still = useReducedMotion()
  useEffect(() => {
    done.current = onDone
  })

  useEffect(() => {
    const show = (left: number) => {
      if (figure.current) figure.current.textContent = clock(left)
      if (tape.current) tape.current.style.transform = `scaleX(${left / seconds})`
    }
    if (run === null) return show(0)
    if (still) {
      // nothing is drawn in, but the wait still ends
      show(seconds)
      const timer = setTimeout(() => done.current(), over)
      return () => clearTimeout(timer)
    }
    const began = performance.now()
    let frame = requestAnimationFrame(function tick(time) {
      const gone = Math.min(1, (time - began) / over)
      show(seconds * (1 - gone))
      if (gone < 1) frame = requestAnimationFrame(tick)
      else done.current()
    })
    return () => cancelAnimationFrame(frame)
  }, [run, seconds, over, still])

  const hours = seconds / 3_600
  return (
    <div>
      <div className="flex items-baseline justify-between gap-4">
        <p className="label">{children}</p>
        <p className={`num text-[1.75rem] leading-none ${run === null ? 'text-ink-3' : 'text-wait-ink'}`}>
          <span ref={figure}>{clock(0)}</span>
        </p>
      </div>
      <div className="relative mt-2 h-3 bg-well" aria-hidden>
        <span ref={tape} className="hatch-wait absolute inset-0 origin-left bg-wait-wash" style={{ transform: 'scaleX(0)' }} />
        {marks.map((mark) => (
          <span key={mark} className="absolute inset-y-0 w-px bg-ink/40" style={{ left: `${(mark / hours) * 100}%` }} />
        ))}
      </div>
      <div className="relative mt-1 h-4" aria-hidden>
        <span className="num absolute left-0 text-[0.6875rem] text-ink-3">now</span>
        {marks.map((mark) => (
          <span key={mark} className="num absolute -translate-x-full text-[0.6875rem] text-ink-3" style={{ left: `${(mark / hours) * 100}%` }}>
            {mark}h
          </span>
        ))}
      </div>
    </div>
  )
}
