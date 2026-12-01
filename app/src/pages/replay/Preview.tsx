import { motion, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { count, dollars, shortKey, signed, utcDay } from '@/lib/format'
import { BRAKE } from '@/lib/motion'
import { SUBJECT } from '@/data/subject'
import { LinkButton } from '@/ui/Button'
import { DAY, VENUE_NAME, type Outcome } from './protocol'
import { BELOW, drawLane } from './strip/draw'
import { fit, lanesOf } from './strip/lanes'
import { useReplay } from './useReplay'

// the wallet of the case study, read on the venue it was measured on
const SAMPLE = SUBJECT
const VENUE = VENUE_NAME[SAMPLE.venue]
const REAL = { reach: 6, track: 40 }
const HELD = { reach: 16, track: 76 }

/** The day the most trades were refused on, and how many. */
function busiest({ days }: Outcome): { day: number; refused: number } {
  let best = { day: 0, refused: 0 }
  for (let day = 0; day < days.count; day++) {
    const refused = days.byLimit[day] + days.byLock[day] + days.byLeverage[day]
    if (refused > best.refused) best = { day, refused }
  }
  return best
}

function Fact({ label, children, lead = false }: { label: string; children: string; lead?: boolean }) {
  return (
    <div className="rule flex items-baseline justify-between gap-6 py-3">
      <dt className="text-[0.9375rem] text-ink-2">{label}</dt>
      <dd className={`num text-right leading-none ${lead ? 'text-[clamp(1.5rem,2.2vw,2rem)]' : 'text-[0.9375rem]'}`}>{children}</dd>
    </div>
  )
}

/** One real history drawn small, the way a replay draws it, with what each part means. */
function Picture({ outcome }: { outcome: Outcome }) {
  const { days, rules, locks } = outcome
  const box = useRef<HTMLDivElement>(null)
  const real = useRef<HTMLCanvasElement>(null)
  const held = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(0)
  const lanes = useMemo(() => lanesOf(days, rules.weeklyLoss, locks, REAL, HELD), [days, rules.weeklyLoss, locks])
  const most = busiest(outcome)
  const pitch = width / days.count

  useLayoutEffect(() => {
    const node = box.current
    if (!node) return
    const observer = new ResizeObserver(() => setWidth(node.clientWidth))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const frame = { width, pitch, count: days.count }
    const before = fit(real.current, width, REAL.reach + REAL.track + 1)
    if (before) drawLane(before, frame, lanes.before)
    const after = fit(held.current, width, HELD.reach + HELD.track + BELOW)
    if (after) drawLane(after, frame, lanes.after)
  }, [lanes, width, pitch, days.count])

  // the mark's own column, and which side of it the words have room on
  const x = (most.day + 0.5) * pitch
  const right = x > width / 2

  return (
    <div ref={box} className="relative">
      <p className="pb-1.5 text-sm text-ink-2">What the wallet really carried, day by day</p>
      <canvas ref={real} className="block" />
      <p className="pb-1 pt-5 text-sm text-ink-2">
        The same trades under a <span className="num text-signal">{dollars(rules.weeklyLoss)}</span> weekly limit
      </p>
      {/* the busiest day of refusals, named above its mark */}
      <div className="relative h-5" aria-hidden>
        {most.refused > 0 && width > 0 && (
          <div className="absolute -bottom-1 top-0.5 border-l border-ink" style={{ left: Math.round(x) }}>
            <span className={`num absolute top-0 whitespace-nowrap text-xs leading-none text-ink ${right ? 'right-0 pr-1.5' : 'left-0 pl-1.5'}`}>
              {count(most.refused)} refused on {utcDay(days.start + most.day * DAY)}
            </span>
          </div>
        )}
      </div>
      <canvas ref={held} className="block" />
      <div className="mt-1.5 flex justify-between gap-4">
        <span className="num text-xs text-ink-3">{utcDay(days.start)}</span>
        <span className="num text-xs text-ink-3">{utcDay(days.start + (days.count - 1) * DAY)}</span>
      </div>
    </div>
  )
}

/**
 * Before any wallet is given: what a replay will show, drawn from the case
 * study's wallet under the limit chosen above.
 */
export function Preview({ limit, cap, search }: { limit: number; cap: number | undefined; search(wallet: string): string }) {
  const state = useReplay(SAMPLE.wallet, limit, cap, 0, SAMPLE.venue)
  const who = <span className="num text-ink">{shortKey(SAMPLE.wallet)}</span>
  const frame = useRef<HTMLDivElement>(null)
  // drawn in from the left once it is on screen, so the arrival is seen
  const seen = useInView(frame, { once: true, amount: 0.5 })
  const still = useReducedMotion()

  return (
    <section aria-labelledby="preview" data-preview={state.phase}>
      <div className="flex flex-col gap-2 pb-4 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
        <h2 id="preview" className="label">
          What a replay draws
        </h2>
        <p className="text-sm text-ink-2">
          Drawn from {who}, the wallet of the case study, read live from {VENUE}.
        </p>
      </div>

      <div className="cols rule gap-y-8 pt-6">
        <div ref={frame} className="col-span-12 min-h-[15rem] lg:col-span-8">
          {state.phase === 'done' ? (
            <motion.div
              className="opacity-80"
              initial={{ clipPath: 'inset(0 100% 0 0)' }}
              animate={{ clipPath: seen ? 'inset(0 0% 0 0)' : 'inset(0 100% 0 0)' }}
              transition={{ duration: still ? 0 : 0.5, ease: BRAKE }}
            >
              <Picture outcome={state.outcome} />
            </motion.div>
          ) : (
            <p className="text-[0.9375rem] leading-snug text-ink-2">
              {state.phase === 'failed' ? (
                `${VENUE} did not answer, so there is no picture to show. Each history below opens the same way.`
              ) : state.phase === 'declined' ? (
                `${VENUE} has this wallet's history, but it cannot be replayed honestly, so there is no picture to show. Each history below opens the same way.`
              ) : (
                <>
                  Reading {who} from {VENUE}.
                </>
              )}
            </p>
          )}
        </div>

        <div className="col-span-12 lg:col-span-4 lg:col-start-9">
          {state.phase === 'done' && (
            <>
              <dl>
                <Fact label="What it really did">{signed(state.outcome.real.net, 0)}</Fact>
                <Fact label={`Under ${dollars(limit)} a week`} lead>
                  {signed(state.outcome.replayed.net, 0)}
                </Fact>
                <Fact label={state.outcome.venue === 'phoenix' ? 'Orders refused' : 'Trades refused'}>{count(state.outcome.refused.length)}</Fact>
              </dl>
              <p className="rule pt-3 text-sm leading-relaxed text-ink-2">
                Solid is money lost in the last seven days, hatched is money at risk, the red marks on the line are days with trades refused, and the red bar under the floor is the 24 hour lock. Change the
                limit above and it is run again on the same history. Paste a wallet to draw its own.
              </p>
            </>
          )}
          <LinkButton look="text" className="mt-2" to={{ search: `${search(SAMPLE.wallet)}&venue=${SAMPLE.venue}` }}>
            Open this history in full
          </LinkButton>
        </div>
      </div>
    </section>
  )
}
