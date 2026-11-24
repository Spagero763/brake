import gsap from 'gsap'
import { useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type RefObject } from 'react'

export interface Beat {
  /** Seconds the beat is held before the next one. */
  hold: number
}

// ?beat=3 holds every sequence on one beat, for looking at a single state
const held = new URLSearchParams(window.location.search).get('beat')
const HELD = held === null ? null : Number(held)

/**
 * Plays a scripted sequence on a loop while its element is on screen. With
 * reduced motion it does not play and rests on the beat that says the most.
 */
export function useBeats<T extends Beat>(beats: T[], rest: number): [RefObject<HTMLDivElement | null>, T, number] {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useInView(ref, { amount: 0.35 })
  const still = useReducedMotion()
  const fixed = HELD !== null ? Math.min(HELD, beats.length - 1) : still ? rest : null
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (fixed !== null || !seen) return
    const timeline = gsap.timeline({ repeat: -1 })
    let at = 0
    beats.forEach((beat, i) => {
      timeline.call(setIndex, [i], at)
      at += beat.hold
    })
    timeline.to({}, { duration: 0 }, at)
    return () => void timeline.kill()
  }, [beats, fixed, seen])

  const shown = fixed ?? index
  return [ref, beats[shown], shown]
}
