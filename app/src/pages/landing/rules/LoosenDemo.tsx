import { useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { dollars, usdNumber } from '@/lib/format'
import { useGaugeCanvas } from '@/ui/gauge/useGaugeCanvas'
import { Countdown, Press, Readout } from './parts'

const SCALE = 1_000
const LOST = 150
const RISK = 200
const FIRST = 500
const TIGHTEST = 400
const BY = 100
const WAIT = 72 * 3_600
/** The 72 hours are played in this many milliseconds. */
const PLAYED_IN = 7_000

/**
 * Two buttons. Tightening moves the line now. Loosening only queues the
 * looser limit, and it takes force when the 72 hour tape has run out.
 */
export function LoosenDemo() {
  const frame = useRef<HTMLDivElement>(null)
  const seen = useInView(frame, { once: true, amount: 0.6 })
  const still = useReducedMotion()
  const [limit, setLimit] = useState(FIRST)
  const [queued, setQueued] = useState<number | null>(null)
  const [run, setRun] = useState<number | null>(null)
  const [said, setSaid] = useState('Nothing is queued.')
  const touched = useRef(false)
  const canvas = useGaugeCanvas({ limit, lost: LOST, risk: RISK, ghost: 0, queued, refused: false, floor: SCALE }, 'full')

  const tighten = () => {
    const next = Math.max(TIGHTEST, limit - BY)
    setLimit(next)
    setQueued(null)
    setRun(null)
    setSaid(queued === null ? `Tightened to ${dollars(next)} at once.` : `Tightened to ${dollars(next)} at once. The queued limit is dropped.`)
  }
  const loosen = () => {
    const next = Math.min(SCALE, (queued ?? limit) + 2 * BY)
    setSaid(queued === null ? `${dollars(next)} is queued. Until the tape runs out the limit is still ${dollars(limit)}.` : `Asked again: ${dollars(next)} is queued and the 72 hours start over.`)
    setQueued(next)
    setRun((count) => (count ?? 0) + 1)
  }
  const arrive = () => {
    if (queued === null) return
    setLimit(queued)
    setQueued(null)
    setRun(null)
    setSaid(`72 hours on, the limit is ${dollars(queued)}.`)
  }

  useEffect(() => {
    if (!seen || still) return
    const timer = setTimeout(() => {
      if (!touched.current) loosen()
    }, 800)
    return () => clearTimeout(timer)
    // played once, the first time it is seen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, still])

  const press = (act: () => void) => () => {
    touched.current = true
    act()
  }

  return (
    <div ref={frame}>
      <dl className="flex flex-wrap gap-x-8 gap-y-4">
        <Readout kind="lost" label="Lost" value={usdNumber(LOST)} />
        <Readout kind="risk" label="At risk" value={usdNumber(RISK)} />
        <Readout kind="limit" label="Limit in force" value={usdNumber(limit)} />
        <Readout kind="wait" label="Queued limit" value={queued === null ? 'none' : usdNumber(queued)} />
      </dl>
      <canvas ref={canvas} className="mt-4 block w-full" role="img" aria-label={`The limit in force is ${usdNumber(limit)}. ${said}`} />
      <div className="mt-3">
        <Countdown run={run} seconds={WAIT} over={PLAYED_IN} marks={[24, 48, 72]} onDone={arrive}>
          {queued === null ? 'No wait running' : `Until ${dollars(queued)} takes force`}
        </Countdown>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Press onClick={press(tighten)} disabled={limit <= TIGHTEST}>
          Tighten by {dollars(BY)}
        </Press>
        <Press solid onClick={press(loosen)} disabled={limit >= SCALE}>
          {queued === null ? `Loosen by ${dollars(2 * BY)}` : 'Ask to loosen again'}
        </Press>
        <p className="min-h-[2.75rem] basis-full leading-snug sm:min-h-0" role="status">
          {said}
        </p>
      </div>
    </div>
  )
}
