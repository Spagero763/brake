import { useAnimate, useReducedMotion } from 'motion/react'
import { useEffect, type RefObject } from 'react'
import { BRAKE } from '@/lib/motion'
import type { Step } from './script'

interface FeedProps {
  step: Step
  index: number
  limit: number
  /** Pixels the track has for the whole limit. */
  span: number
  /** Called the instant a block meets the limit line. */
  onImpact: () => void
  /** Where a refused block comes down, past the line. Absent on a narrow screen. */
  landing: RefObject<HTMLElement | null>
}

/**
 * The trade in play, as a block the size of what it asks for. It slides
 * along the track and seats against what is already there. One that is too
 * wide for the room meets the limit line at speed and is thrown past it.
 */
export function Feed({ step, index, limit, span, onImpact, landing }: FeedProps) {
  const [scope, animate] = useAnimate<HTMLDivElement>()
  const still = useReducedMotion()
  const width = (step.block / limit) * span
  const used = ((step.lost + step.risk) / limit) * span

  useEffect(() => {
    const block = scope.current
    if (!block || span === 0) return
    const red = block.firstElementChild!
    const settled = { y: 0, rotate: 0, scale: 1, scaleX: 1 }
    let live = true

    const run = async () => {
      if (step.kind === 'ask') {
        void animate(red, { opacity: 0 }, { duration: 0 })
        if (still) return void animate(block, { ...settled, x: used, opacity: 1 }, { duration: 0 })
        await animate(block, { ...settled, x: [-width - 24, used, used], scaleX: [1, 0.96, 1], opacity: 1 }, { duration: 0.6, times: [0, 0.55, 1], ease: [BRAKE, 'easeOut'] })
      } else if (step.kind === 'seat') {
        // the gauge has taken the block into the money at risk, so the copy on top of it goes
        await animate(block, { ...settled, x: used - width, opacity: [1, 1, 0] }, { duration: still ? 0 : 0.3, times: [0, 0.6, 1] })
      } else if (step.kind === 'hit') {
        const stop = span - width
        void animate(red, { opacity: 0 }, { duration: 0 })
        if (still) {
          void animate(red, { opacity: 1 }, { duration: 0 })
          return void animate(block, { ...settled, x: stop, opacity: 1 }, { duration: 0 })
        }
        await animate(block, { ...settled, x: [-width - 24, stop], opacity: 1 }, { duration: 0.38, ease: 'linear' })
        if (!live) return
        onImpact()
        void animate(red, { opacity: 1 }, { duration: 0.08 })
        await animate(block, { x: [stop, stop - 14, stop - 5], scaleX: [0.88, 1.02, 1] }, { duration: 0.42, ease: 'easeOut' })
      } else if (step.kind === 'thrown') {
        const from = span - width - 5
        const frame = block.parentElement!.getBoundingClientRect()
        const spot = landing.current?.offsetParent ? landing.current.getBoundingClientRect() : null
        const to = spot ? { x: spot.left - frame.left, y: spot.top - frame.top } : { x: span + 12, y: -110 }
        void animate(red, { opacity: 1 }, { duration: 0 })
        if (still) return void animate(block, { opacity: 0 }, { duration: 0 })
        await animate(
          block,
          { x: [from, span + 10, to.x], y: [0, Math.min(-60, to.y * 0.55), to.y], rotate: [0, 9, 0], scale: [1, 0.8, 0.45], opacity: [1, 1, 0] },
          { duration: 0.62, times: [0, 0.4, 1], ease: ['easeOut', 'easeIn'] },
        )
      } else {
        void animate(block, { opacity: 0 }, { duration: 0.1 })
      }
    }
    void run()
    return () => {
      live = false
    }
    // a step is played once, when it is reached
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, span])

  return (
    <div
      ref={scope}
      className="hatch-risk pointer-events-none absolute left-0 top-0 h-full origin-right bg-risk-wash opacity-0 outline outline-[1.5px] -outline-offset-1 outline-risk"
      style={{ width }}
      aria-hidden
    >
      <div className="hatch-refused absolute inset-0 bg-signal-wash opacity-0 outline outline-2 -outline-offset-1 outline-signal" />
    </div>
  )
}
