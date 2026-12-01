import { useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Step } from './script'

// ?step=7 holds the gauge on one step, for looking at a single state
const held = new URLSearchParams(window.location.search).get('step')
const HELD = held === null ? null : Number(held)

export interface Playback {
  ref: RefObject<HTMLDivElement | null>
  index: number
  step: Step
  playing: boolean
  toggle: () => void
  /** Goes to a step and stays there. */
  show: (index: number) => void
}

/**
 * Plays the steps on a loop while the gauge is on screen. With reduced motion
 * it does not play: it rests on the step that says the most and moves only
 * when asked.
 */
export function usePlayback(steps: Step[], rest: number): Playback {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useInView(ref, { amount: 0.3 })
  const still = useReducedMotion()
  const [index, setIndex] = useState(HELD === null ? 0 : Math.min(HELD, steps.length - 1))
  const [stopped, setStopped] = useState(HELD !== null)
  const [moved, setMoved] = useState(false)
  const playing = seen && !stopped && !still

  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => setIndex((at) => (at + 1) % steps.length), steps[index].hold)
    return () => clearTimeout(timer)
  }, [playing, index, steps])

  const shown = still && !moved && HELD === null ? rest : index
  return {
    ref,
    index: shown,
    step: steps[shown],
    playing,
    toggle: () => setStopped((was) => !was),
    show: (to) => {
      setMoved(true)
      setStopped(true)
      setIndex(((to % steps.length) + steps.length) % steps.length)
    },
  }
}
