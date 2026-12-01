import { useAnimate, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { ATTEMPTS, KEYS, type Attempt, type KeyRole } from '@/data/funded'
import { BRAKE } from '@/lib/motion'

const ROLES: KeyRole[] = ['funder', 'trader']
const BETWEEN = 1_100

// the two keys take turns, trader first, so both lanes are seen working
const TURNS: Attempt[] = (() => {
  const [funder, trader] = ROLES.map((role) => ATTEMPTS.filter((attempt) => attempt.key === role))
  return trader.flatMap((attempt, i) => (funder[i] ? [attempt, funder[i]] : [attempt])).concat(funder.slice(trader.length))
})()

type Verdicts = Record<string, 'passed' | 'refused'>

function List({ role, verdicts, busy, onFire }: { role: KeyRole; verdicts: Verdicts; busy: string | null; onFire: (attempt: Attempt) => void }) {
  return (
    <div>
      <h3 className="head">{KEYS[role].name}</h3>
      <p className="mt-1 text-ink-2">{KEYS[role].holds}</p>
      <ul className="mt-4 border-t border-rule">
        {ATTEMPTS.filter((attempt) => attempt.key === role).map((attempt) => {
          const verdict = verdicts[attempt.id]
          const mark = verdict === 'passed' ? 'bg-ink outline-ink' : verdict === 'refused' ? 'bg-signal outline-signal' : 'outline-rule-2'
          return (
            <li key={attempt.id} className="border-b border-rule">
              <button
                type="button"
                onClick={() => onFire(attempt)}
                disabled={busy !== null}
                className="group flex w-full items-start gap-3 py-3 text-left transition-colors disabled:cursor-default"
              >
                <span className={`mt-[0.4375rem] size-2.5 shrink-0 outline outline-1 -outline-offset-1 transition-colors duration-150 ${mark}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium underline decoration-transparent underline-offset-4 transition-colors group-hover:decoration-ink group-disabled:decoration-transparent">
                    {attempt.asks}
                  </span>
                  <span className="mt-0.5 block text-[0.9375rem] leading-snug text-ink-2">{attempt.why}</span>
                </span>
                <span className={`num shrink-0 pt-[0.1875rem] text-[0.8125rem] ${attempt.passes ? 'text-ink' : 'text-signal-ink'}`}>{attempt.passes ? 'passes' : 'refused'}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * Both keys ask the program for things. What a key may do passes the
 * program's line into the account. What it may not is stopped at the line
 * and thrown back.
 */
export function Gate() {
  const [scope, animate] = useAnimate<HTMLDivElement>()
  const seen = useInView(scope, { once: true, amount: 0.45 })
  const still = useReducedMotion()
  const [verdicts, setVerdicts] = useState<Verdicts>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [shown, setShown] = useState<Attempt>(ATTEMPTS[0])
  const touched = useRef(false)

  const fire = async (attempt: Attempt) => {
    setBusy(attempt.id)
    setShown(attempt)
    const lane = scope.current.querySelector<HTMLElement>(`[data-lane="${attempt.key}"]`)!
    const block = lane.querySelector<HTMLElement>('[data-block]')!
    const red = block.querySelector<HTMLElement>('[data-red]')!
    // the label is set this render, so the block is measured on the next frame
    await new Promise((done) => requestAnimationFrame(done))
    const line = scope.current.querySelector<HTMLElement>('[data-zone]')!.offsetLeft
    const stop = line - block.offsetWidth
    const settled = { y: 0, rotate: 0, scaleX: 1, opacity: 1 }
    void animate(red, { opacity: 0 }, { duration: 0 })

    if (still) {
      void animate(red, { opacity: attempt.passes ? 0 : 1 }, { duration: 0 })
      void animate(block, { ...settled, x: attempt.passes ? line + 14 : stop - 10 }, { duration: 0 })
    } else if (attempt.passes) {
      await animate(block, { ...settled, x: [0, line + 14, line + 14], scaleX: [1, 0.96, 1] }, { duration: 0.7, times: [0, 0.6, 1], ease: [BRAKE, 'easeOut'] })
    } else {
      await animate(block, { ...settled, x: [0, stop] }, { duration: 0.34, ease: 'linear' })
      void animate(red, { opacity: 1 }, { duration: 0.08 })
      void animate('[data-line]', { x: [0, 9, -3, 1, 0], scaleX: [1, 3, 1.5, 1, 1] }, { duration: 0.5, ease: 'easeOut' })
      void animate('[data-flash]', { opacity: [0.7, 0] }, { duration: 0.7, ease: 'easeOut' })
      await animate(block, { x: [stop, stop - 16, stop - 8], scaleX: [0.88, 1.02, 1] }, { duration: 0.4, ease: 'easeOut' })
      await animate(block, { x: [stop - 8, stop * 0.45, 0], y: [0, -22, 0], rotate: [0, -6, 0] }, { duration: 0.5, times: [0, 0.5, 1], ease: 'easeOut' })
    }
    setVerdicts((was) => ({ ...was, [attempt.id]: attempt.passes ? 'passed' : 'refused' }))
    setBusy(null)
  }

  const next = useRef(0)
  useEffect(() => {
    if (!seen || still || busy !== null || touched.current || next.current >= ATTEMPTS.length) return
    const timer = setTimeout(() => void fire(TURNS[next.current++]), next.current === 0 ? 700 : BETWEEN)
    return () => clearTimeout(timer)
    // one attempt at a time: the next is set off when the last has landed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, still, busy])

  const press = (attempt: Attempt) => {
    touched.current = true
    void fire(attempt)
  }

  return (
    <div ref={scope}>
      <div className="flex overflow-hidden border border-rule bg-plate" aria-hidden>
        <div className="w-[4.75rem] shrink-0 border-r border-rule sm:w-[8.5rem]">
          <div className="h-11 sm:h-12" />
          {ROLES.map((role) => (
            <p key={role} className="flex h-[4.5rem] items-center border-t border-rule px-3 text-[0.8125rem] font-medium leading-tight sm:h-[5.5rem] sm:px-4 sm:text-[1.0625rem]">
              {KEYS[role].name}
            </p>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <div data-zone className="hatch-out absolute inset-y-0 left-[72%] right-0 border-l-2 border-signal sm:left-[64%]">
            <span data-flash className="absolute inset-0 bg-signal-wash opacity-0" />
            <span data-line className="absolute inset-y-0 -left-[2px] w-[2px] origin-left bg-signal" />
            <p className="absolute left-2 right-1 top-2 text-[0.75rem] leading-tight text-ink-2 sm:left-4 sm:top-3.5 sm:text-[0.9375rem]">
              <span className="max-sm:hidden">Past the check: </span>
              <span className="text-ink">the program does it</span>
            </p>
          </div>
          <p className="absolute right-[calc(28%+0.5rem)] top-2 text-[0.75rem] leading-tight text-signal-ink sm:right-[calc(36%+0.75rem)] sm:top-3.5 sm:text-[0.9375rem]">The program checks here</p>
          <div className="h-11 sm:h-12" />
          {ROLES.map((role) => (
            <div key={role} data-lane={role} className="relative h-[4.5rem] border-t border-rule sm:h-[5.5rem]">
              <span className="absolute inset-y-3 left-0 right-[28%] bg-well sm:inset-y-4 sm:right-[36%]" />
              <div
                data-block
                className={`absolute inset-y-3 left-0 flex items-center gap-2 whitespace-nowrap border-[1.5px] border-ink bg-plate px-2 text-[0.75rem] font-medium sm:inset-y-4 sm:gap-3 sm:px-4 sm:text-[1.0625rem] ${
                  shown.key === role ? '' : 'invisible'
                }`}
              >
                <span data-red className="absolute -inset-[1.5px] border-2 border-signal bg-signal-wash opacity-0" />
                <span className={`relative size-2.5 shrink-0 ${role === 'funder' ? 'bg-ink' : 'hatch-risk bg-risk-wash outline outline-1 -outline-offset-1 outline-risk'}`} />
                <span className="relative">{shown.key === role ? shown.asks : KEYS[role].name}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-8 grid gap-x-[clamp(1.5rem,4vw,4rem)] gap-y-10 md:grid-cols-2">
        {ROLES.map((role) => (
          <List key={role} role={role} verdicts={verdicts} busy={busy} onFire={press} />
        ))}
      </div>
    </div>
  )
}
