import { motion, useInView } from 'motion/react'
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { accountCall, useLocalCopy } from '@/chain/local'
import { dollars, usdNumber } from '@/lib/format'
import { LinkButton } from '@/ui/Button'
import { Gauge } from '@/ui/Gauge'
import { EDGE } from '@/ui/gauge/draw'
import { Roll } from '@/ui/Roll'

const SCALE = 1_000
const LEAST = 10
const STEP = 10
const FIRST = 200
const MARKS = [0, 250, 500, 750, 1_000]

const KEYS: Record<string, (value: number) => number> = {
  ArrowLeft: (v) => v - STEP,
  ArrowDown: (v) => v - STEP,
  ArrowRight: (v) => v + STEP,
  ArrowUp: (v) => v + STEP,
  PageDown: (v) => v - 100,
  PageUp: (v) => v + 100,
  Home: () => LEAST,
  End: () => SCALE,
}

const settle = (value: number) => Math.max(LEAST, Math.min(SCALE, Math.round(value / STEP) * STEP))

const at = (value: number) => `calc((100% - ${EDGE}px) * ${value / SCALE})`

/** The figures along the top of the track, so the reach of the line can be read before it is moved. */
function Ruler() {
  return (
    <div className="relative h-6" aria-hidden>
      {MARKS.map((mark) => (
        <span
          key={mark}
          className={`num absolute top-0 text-xs text-bone-3 ${mark === 0 ? '' : mark === SCALE ? '-translate-x-full' : '-translate-x-1/2'}`}
          style={{ left: at(mark) }}
        >
          {dollars(mark)}
        </span>
      ))}
    </div>
  )
}

/** A gauge whose limit line is the control: dragged, or stepped with the keys. */
function Dial({ value, onChange }: { value: number; onChange(value: number): void }) {
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    if (event.type === 'pointermove' && event.buttons === 0) return
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture(event.pointerId)
    const box = event.currentTarget.getBoundingClientRect()
    onChange(settle(((event.clientX - box.left) / (box.width - EDGE)) * SCALE))
  }
  const step = (event: KeyboardEvent) => {
    const next = KEYS[event.key]
    if (!next) return
    event.preventDefault()
    onChange(settle(next(value)))
  }

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Weekly limit"
      aria-valuemin={LEAST}
      aria-valuemax={SCALE}
      aria-valuenow={value}
      aria-valuetext={`${usdNumber(value)} in any seven days`}
      className="cursor-ew-resize touch-pan-y select-none"
      onPointerDown={pick}
      onPointerMove={pick}
      onKeyDown={step}
    >
      <Ruler />
      <div className="relative">
        {/* the whole reach of the line, faint, under the track the gauge draws up to it */}
        <div className="absolute inset-y-3 left-0 border-y border-r border-line" style={{ right: EDGE }} aria-hidden />
        <Gauge size="full" legend={false} reserve={false} scale={SCALE} limit={value} lost={0} risk={0} />
      </div>
    </div>
  )
}

/** The close: the visitor sets a limit on the gauge, and both ways in carry it. */
export function Calls() {
  // with no local copy to open an account on, the replay leads: it needs nothing running
  const away = useLocalCopy() === 'down'
  const [limit, setLimit] = useState(FIRST)
  const frame = useRef<HTMLDivElement>(null)
  // the line is pulled in from the end of the scale the first time it is seen
  const seen = useInView(frame, { once: true, amount: 0.6 })
  const shown = seen ? limit : SCALE

  const stands = shown / SCALE
  const inward = stands < 0.5
  // on a wide screen the ways in hang from the limit line, as a refusal does
  const hang = {
    '--hang': inward ? `calc((100% - ${EDGE}px) * ${stands} - 1px)` : `calc((100% - ${EDGE}px) * ${1 - stands} + ${EDGE - 1}px)`,
  } as CSSProperties

  const query = `?limit=${shown}`
  const account = (
    <LinkButton key="account" to={`/account${query}`} look={away ? 'line' : 'solid'}>
      {accountCall(away)} at {dollars(shown)}
    </LinkButton>
  )
  const history = (
    <LinkButton key="replay" to={`/replay${query}`} look={away ? 'solid' : 'line'}>
      Replay a wallet at {dollars(shown)}
    </LinkButton>
  )

  return (
    <section className="page" aria-labelledby="calls">
      <div className="rule pt-[clamp(3.5rem,9vw,8rem)]">
        <div className="cols items-end gap-y-8">
          <h2 id="calls" className="display col-span-12 max-w-[12ch] text-[clamp(2.5rem,5.6vw,5.5rem)] lg:col-span-7">
            Set the limit before the trade.
          </h2>
          <div className="col-span-12 lg:col-span-4 lg:col-start-9">
            <span className="label !text-signal">Limit, 7 days</span>
            <div className="num -ml-[0.07em] mt-3 text-[clamp(3rem,6.4vw,6rem)] leading-[0.85] tracking-[-0.06em] text-signal">
              <Roll value={usdNumber(shown)} />
            </div>
            <p className="mt-4 max-w-[22rem] text-sm leading-snug text-bone-2">Drag the line to the most you could stand to lose in a week. Both ways in start from it.</p>
          </div>
        </div>

        <div ref={frame} className="mt-[clamp(2.5rem,5vw,4rem)]">
          <Dial value={shown} onChange={setLimit} />
          <motion.div
            style={hang}
            // the ways in are shown once the line has stopped where they hang from it
            initial={{ opacity: 0 }}
            animate={{ opacity: seen ? 1 : 0 }}
            transition={{ duration: 0.18, delay: seen ? 0.4 : 0 }}
            className={`flex flex-col gap-3 pt-5 sm:w-fit sm:max-w-[34rem] sm:border-signal ${
              inward ? 'sm:ml-[var(--hang)] sm:border-l-2 sm:pl-4' : 'sm:ml-auto sm:mr-[var(--hang)] sm:items-end sm:border-r-2 sm:pr-4 sm:text-right'
            }`}
          >
            <div className={`flex flex-col gap-3 sm:flex-row sm:flex-wrap ${inward ? '' : 'sm:justify-end'}`}>{away ? [history, account] : [account, history]}</div>
            <p className="max-w-[26rem] text-sm leading-snug text-bone-2">
              {away
                ? "The replay holds a real wallet's trades to it and needs nothing installed. The account runs on a local copy of the chain; its page says how."
                : "The account holds you to it from the first trade. The replay holds a real wallet's past trades to it."}
            </p>
          </motion.div>
        </div>
      </div>
    </section>
  )
}
