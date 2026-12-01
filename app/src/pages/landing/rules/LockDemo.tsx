import { AnimatePresence, motion, useAnimate, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { dollars, usdNumber } from '@/lib/format'
import { arrive, BRAKE } from '@/lib/motion'
import { reason } from '@/lib/reasons'
import { useWidth } from '@/lib/useWidth'
import { EDGE } from '@/ui/gauge/draw'
import { REACH, trackHeight, useGaugeCanvas } from '@/ui/gauge/useGaugeCanvas'
import { Refusal } from '@/ui/Refusal'
import { Countdown, Press, Readout } from './parts'

const LIMIT = 500
const LOST = 80
/** Two positions: the first is the one that gets liquidated. */
const POSITIONS = [160, 60]
const ASK = 100
const LOCK = 24 * 3_600
const PLAYED_IN = 9_000
const LOCKED = reason('Locked')
const OVER = reason('OverLimit')

type Said = { kind: 'plain'; text: string } | { kind: 'refused'; name: 'Locked' | 'OverLimit'; at: number }

const START = { lost: LOST, risk: POSITIONS[0] + POSITIONS[1], liquidated: false }

/**
 * A liquidation, then the day after it. The hatch collapses into lost, the
 * lock sweeps the room that is left, and for 24 hours a new trade is thrown
 * out while a close still goes through.
 */
export function LockDemo() {
  const [frame, width] = useWidth<HTMLDivElement>()
  const [scope, animate] = useAnimate<HTMLDivElement>()
  const seen = useInView(scope, { once: true, amount: 0.6 })
  const still = useReducedMotion()
  const [books, setBooks] = useState(START)
  const [lock, setLock] = useState<number | null>(null)
  const [knock, setKnock] = useState(0)
  const [said, setSaid] = useState<Said>({ kind: 'plain', text: 'Two positions are open. One of them is about to be liquidated.' })
  const touched = useRef(false)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])

  const locked = lock !== null
  const span = Math.max(0, width - EDGE)
  const at = (value: number) => (value / LIMIT) * span
  const room = Math.max(0, LIMIT - books.lost - books.risk)
  const canvas = useGaugeCanvas({ limit: LIMIT, lost: books.lost, risk: books.risk, ghost: 0, queued: null, refused: false, floor: 0, locked, knock }, 'full', 0.35)

  const later = (act: () => void, ms: number) => timers.current.push(setTimeout(act, ms))
  useEffect(() => () => timers.current.forEach(clearTimeout), [])

  const liquidate = () => {
    setBooks((was) => ({ lost: was.lost + POSITIONS[0], risk: was.risk - POSITIONS[0], liquidated: true }))
    setSaid({ kind: 'plain', text: `Liquidated. ${usdNumber(POSITIONS[0])} at risk is now lost.` })
    later(() => {
      setLock((count) => (count ?? 0) + 1)
      setSaid({ kind: 'plain', text: 'Locked for 24 hours. Try to open a trade, then close one.' })
    }, still ? 0 : 700)
  }

  const open = async () => {
    const block = at(ASK)
    const used = at(books.lost + books.risk)
    const refusal = locked ? 'Locked' : ASK > room ? 'OverLimit' : null
    const settled = { y: 0, rotate: 0, scale: 1, scaleX: 1, opacity: 1 }
    if (!refusal) {
      if (!still) await animate('[data-block]', { ...settled, x: [-block - 24, used, used], scaleX: [1, 0.96, 1] }, { duration: 0.55, times: [0, 0.55, 1], ease: [BRAKE, 'easeOut'] })
      setBooks((was) => ({ ...was, risk: was.risk + ASK }))
      setSaid({ kind: 'plain', text: `It fits. ${usdNumber(ASK)} more is at risk.` })
      return void animate('[data-block]', { opacity: [1, 1, 0] }, { duration: still ? 0 : 0.3 })
    }
    if (!still) {
      void animate('[data-red]', { opacity: 0 }, { duration: 0 })
      await animate('[data-block]', { ...settled, x: [-block - 24, span - block] }, { duration: 0.36, ease: 'linear' })
      setKnock((count) => count + 1)
      void animate('[data-red]', { opacity: 1 }, { duration: 0.08 })
    }
    setSaid({ kind: 'refused', name: refusal, at: Date.now() })
    if (still) return
    await animate('[data-block]', { x: [span - block, span - block - 14, span - block - 5], scaleX: [0.88, 1.02, 1] }, { duration: 0.4, ease: 'easeOut' })
    void animate('[data-block]', { x: [span - block - 5, span + 12, span + 40], y: [0, -46, -18], rotate: [0, 10, 22], opacity: [1, 1, 0] }, { duration: 0.55, times: [0, 0.5, 1], ease: 'easeOut' })
  }

  const close = () => {
    if (books.risk === 0) return setSaid({ kind: 'plain', text: 'Nothing is open to close.' })
    const back = Math.min(books.risk, books.liquidated ? POSITIONS[1] : ASK)
    setBooks((was) => ({ ...was, risk: was.risk - back }))
    setSaid({ kind: 'plain', text: locked ? `Closed. ${usdNumber(back)} is no longer at risk. The lock never blocks a close.` : `Closed. ${usdNumber(back)} is no longer at risk.` })
  }

  const again = () => {
    timers.current.forEach(clearTimeout)
    setBooks(START)
    setLock(null)
    setSaid({ kind: 'plain', text: 'Two positions are open. One of them is about to be liquidated.' })
  }

  // the tour below runs on timers, and must find the books as they stand when each one fires
  const acts = useRef({ liquidate, open, close })
  useEffect(() => {
    acts.current = { liquidate, open, close }
  })

  useEffect(() => {
    if (!seen || still) return
    const unless = (act: () => void) => () => {
      if (!touched.current) act()
    }
    later(unless(() => acts.current.liquidate()), 900)
    later(unless(() => void acts.current.open()), 3_300)
    later(unless(() => acts.current.close()), 6_400)
    // played once, the first time it is seen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, still])

  const press = (act: () => void) => () => {
    touched.current = true
    act()
  }
  const words = said.kind === 'refused' ? (said.name === 'Locked' ? LOCKED : OVER) : null

  return (
    <div ref={scope}>
      <dl className="flex flex-wrap gap-x-8 gap-y-4">
        <Readout kind="lost" label="Lost" value={usdNumber(books.lost)} />
        <Readout kind="risk" label="At risk" value={usdNumber(books.risk)} />
        <Readout kind="room" label="Room" value={usdNumber(room)} />
        <Readout kind="limit" label="Limit, 7 days" value={usdNumber(LIMIT)} />
      </dl>
      <div ref={frame} className="relative mt-4">
        <canvas ref={canvas} className="block w-full" role="img" aria-label={`Lost ${usdNumber(books.lost)}, at risk ${usdNumber(books.risk)}. ${locked ? 'Locked.' : 'Not locked.'}`} />
        <div className="pointer-events-none absolute left-0" style={{ top: REACH.full, height: trackHeight('full', width), width: span }} aria-hidden>
          <div data-block className="hatch-risk absolute left-0 top-0 h-full origin-right bg-risk-wash opacity-0 outline outline-[1.5px] -outline-offset-1 outline-risk" style={{ width: at(ASK) }}>
            <div data-red className="hatch-refused absolute inset-0 bg-signal-wash opacity-0 outline outline-2 -outline-offset-1 outline-signal" />
          </div>
        </div>
      </div>
      <div className="mt-3">
        <Countdown
          run={lock}
          seconds={LOCK}
          over={PLAYED_IN}
          marks={[6, 12, 18, 24]}
          onDone={() => {
            setLock(null)
            setSaid({ kind: 'plain', text: 'The lock has ended. New trades are judged by the limit again.' })
          }}
        >
          {locked ? 'Locked, time left' : 'Not locked'}
        </Countdown>
      </div>
      <div className="mt-5 flex flex-wrap gap-3">
        {books.liquidated ? (
          <Press onClick={press(again)}>Start again</Press>
        ) : (
          <Press solid onClick={press(liquidate)}>
            Liquidate a position
          </Press>
        )}
        <Press onClick={press(() => void open())}>Open a {dollars(ASK)} trade</Press>
        <Press onClick={press(close)}>Close a position</Press>
      </div>
      <div className="mt-4 min-h-[6.5rem] sm:min-h-[5.25rem]" role="status">
        <AnimatePresence mode="wait" initial={false}>
          {words && said.kind === 'refused' ? (
            <Refusal key={said.at} verdict="Refused" by="Brake" name={words.name} code={words.code} message={words.message} />
          ) : (
            said.kind === 'plain' && (
              <motion.p key={said.text} className="max-w-[34rem] origin-left leading-snug" {...arrive(-14)}>
                {said.text}
              </motion.p>
            )
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}
