import { useReducedMotion } from 'motion/react'
import { useEffect, useRef } from 'react'
import { clock } from '@/lib/format'

const DAY = 86_400

interface LockClockProps {
  /** When the lock ends, unix seconds. */
  until: number
  /** The stretch of the week this step stands for. The clock runs through it while the step is held. */
  from: number
  to: number
  /** Milliseconds the step is held. */
  hold: number
  /** Off while the week is paused: the clock then shows where the step begins. */
  running: boolean
}

/** What is left of a 24 hour lock, counting down as the week plays, with the same time as a tape drawn in. */
export function LockClock({ until, from, to, hold, running }: LockClockProps) {
  const figure = useRef<HTMLSpanElement>(null)
  const tape = useRef<HTMLSpanElement>(null)
  const still = useReducedMotion()

  useEffect(() => {
    const show = (now: number) => {
      const left = Math.max(0, until - now)
      if (figure.current) figure.current.textContent = clock(left)
      if (tape.current) tape.current.style.transform = `scaleX(${left / DAY})`
    }
    if (still || !running) return show(from)
    const began = performance.now()
    let frame = requestAnimationFrame(function tick(time) {
      const done = Math.min(1, (time - began) / hold)
      show(from + (Math.min(to, until) - from) * done)
      if (done < 1) frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [until, from, to, hold, running, still])

  return (
    <div className="bg-plate p-3">
      <p className="label flex items-center gap-2">
        <span className="size-2.5 bg-wait" aria-hidden />
        Locked, time left
      </p>
      <p className="num mt-2 text-[1.75rem] leading-none text-wait-ink">
        <span ref={figure}>{clock(Math.max(0, until - from))}</span>
      </p>
      <span className="mt-2.5 block h-[5px] bg-well">
        <span ref={tape} className="hatch-wait block h-full origin-left" style={{ transform: `scaleX(${Math.max(0, until - from) / DAY})` }} />
      </span>
      <p className="mt-2 text-[0.8125rem] leading-snug text-ink-2">New risk is refused. Closing is not.</p>
    </div>
  )
}
