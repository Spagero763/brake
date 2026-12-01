import { AnimatePresence, motion, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import { arrive } from '@/lib/motion'
import { useWidth } from '@/lib/useWidth'
import { Section } from '@/ui/Section'
import { Diagram } from '../inside/Diagram'
import { beatAt, FLOWS } from '../inside/flows'
import { TALL, WIDE } from '../inside/layout'

// ?flow=trade&at=8.9 holds the diagram on one moment of one flow, for looking at a single state
const query = new URLSearchParams(window.location.search)
const FIRST = Math.max(0, FLOWS.findIndex((flow) => flow.id === query.get('flow')))
const HELD = query.get('at') === null ? null : Number(query.get('at'))

function Key({ children, label }: { children: ReactNode; label: string }) {
  return (
    <span className="flex items-center gap-2">
      <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden>
        {children}
      </svg>
      {label}
    </span>
  )
}

export function Inside() {
  const [frame, width] = useWidth<HTMLDivElement>()
  const seen = useInView(frame, { amount: 0.25 })
  const still = useReducedMotion()
  const [at, setAt] = useState({ flow: FIRST, time: HELD ?? 0 })
  const playing = seen && !still && HELD === null

  useEffect(() => {
    if (!playing) return
    let last = performance.now()
    let id = requestAnimationFrame(function tick(now) {
      const step = Math.min(0.1, (now - last) / 1_000)
      last = now
      setAt((was) => (was.time + step >= FLOWS[was.flow].length ? { flow: (was.flow + 1) % FLOWS.length, time: 0 } : { flow: was.flow, time: was.time + step }))
      id = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(id)
  }, [playing])

  const flow = FLOWS[at.flow]
  // with reduced motion nothing travels: each flow is shown as it ends, with all of its sentences
  const time = still ? flow.length : at.time
  const beat = beatAt(flow, time)
  const said = flow.beats.filter((line) => line.text !== undefined)
  const tone = flow.beats[beat].tone

  return (
    <Section
      id="inside"
      title="Where the money is, and who can move it"
      intro="Five parts. The money never sits in the owner's wallet while it is in the account, and the only signature Phoenix accepts for the trading account belongs to an address with no key."
    >
      <div className="cols gap-y-8">
        <div className="col-span-12 lg:col-span-5">
          <div className="grid grid-cols-2 border-l border-t border-ink sm:grid-cols-4 lg:grid-cols-2" role="tablist" aria-label="What to follow through the diagram">
            {FLOWS.map((other, i) => {
              const active = i === at.flow
              return (
                <button
                  key={other.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setAt({ flow: i, time: 0 })}
                  className={`relative h-12 border-b border-r border-ink px-4 text-left text-[0.9375rem] font-medium transition-colors duration-100 ${active ? 'bg-ink text-ground' : 'hover:bg-plate'}`}
                >
                  {other.name}
                  {active && <span className="absolute bottom-0 left-0 h-[3px] bg-signal" style={{ width: `${Math.min(1, time / other.length) * 100}%` }} aria-hidden />}
                </button>
              )
            })}
          </div>

          <p className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-[0.875rem] text-ink-2">
            <Key label="USDC">
              <rect x="3" y="3" width="10" height="10" fill="var(--color-ink)" />
            </Key>
            <Key label="an instruction">
              <rect x="3" y="3" width="10" height="10" fill="none" stroke="var(--color-ink)" strokeWidth="2" />
            </Key>
            <Key label="the program reading an account">
              <circle cx="8" cy="8" r="5" fill="none" stroke="var(--color-ink)" strokeWidth="2" strokeDasharray="3 2" />
            </Key>
          </p>
        </div>

        <div className="col-span-12 min-h-[8rem] lg:col-span-6 lg:col-start-7 lg:min-h-[6.5rem]" aria-live={still ? undefined : 'off'}>
          {still ? (
            <ol className="flex flex-col gap-2 text-[1.0625rem] leading-snug">
              {said.map((line) => (
                <li key={line.at}>{line.text}</li>
              ))}
            </ol>
          ) : (
            <AnimatePresence mode="wait" initial={false}>
              <motion.p key={`${flow.id}-${beat}`} className={`origin-left text-[clamp(1.125rem,1.7vw,1.5rem)] leading-snug ${tone === 'refused' ? 'text-signal-ink' : ''}`} {...arrive(-16)}>
                <span className={`mr-2.5 inline-block size-2.5 ${tone === 'refused' ? 'bg-signal' : tone === 'wait' ? 'bg-wait' : 'bg-ink'}`} aria-hidden />
                {flow.beats[beat].text}
              </motion.p>
            </AnimatePresence>
          )}
        </div>

        <div ref={frame} className="@container col-span-12">
          {width > 0 && <Diagram flow={flow} time={time} layout={width >= 900 ? WIDE : TALL} />}
        </div>

        <div className="col-span-12 grid gap-x-12 gap-y-4 border-t border-rule pt-6 text-[0.9375rem] leading-relaxed text-ink-2 md:grid-cols-3">
          <p>
            <span className="text-ink">What happens outside is never taken on trust.</span> Anyone can liquidate, funding accrues by the hour, and another trader can push
            collateral into the account. So the books are not a reading of the balance: money a stranger adds is never counted as money coming back.
          </p>
          <p>
            <span className="text-ink">The trading account has to be let in by Phoenix.</span> A new account starts frozen until a key Phoenix holds signs it off. In the
            local run a stand-in key did that. The real sign-off has not been exercised.
          </p>
          <p>
            <span className="text-ink">Phoenix leads. Two more venues sit under the same limit.</span> The account began on Jupiter Perps and a prediction-market AMM, and
            still trades both.
          </p>
        </div>
      </div>
    </Section>
  )
}
