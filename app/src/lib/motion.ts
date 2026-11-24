import type { TargetAndTransition, Transition } from 'motion/react'

/** Most of the distance in the first instant, then a dead stop. */
export const BRAKE = [0.08, 0.92, 0.12, 1] as const

const STOP: Transition = { duration: 0.44, times: [0, 0.5, 1], ease: [BRAKE, 'easeOut'] }

/**
 * Arrives from `distance` pixels away along one axis, stops dead, gives a
 * little in the direction it was travelling and settles.
 */
export function arrive(distance: number, axis: 'x' | 'y' = 'x') {
  const squash = axis === 'x' ? 'scaleX' : 'scaleY'
  // every value carries the same three keyframes: one with fewer is run back out to where it started
  const animate: TargetAndTransition = { opacity: [0, 1, 1], [axis]: [distance, 0, 0], [squash]: [1, 0.975, 1] }
  return {
    initial: { opacity: 0, [axis]: distance },
    animate,
    exit: { opacity: 0, transition: { duration: 0.12 } },
    transition: STOP,
  }
}
