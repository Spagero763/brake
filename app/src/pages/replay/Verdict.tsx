import { AnimatePresence, motion } from 'motion/react'
import type { ReactNode } from 'react'
import { count, leverage, shortKey, signed, usdNumber, utcDay } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Roll } from '@/ui/Roll'
import type { Outcome } from './protocol'

/** Under a cent either way is the same result. */
const SAME = 0.005

// pulled left by the sign's side bearing, so the ink starts over its label
const FIGURE = 'num -ml-[0.05em] text-[clamp(2.75rem,5.6vw,5.25rem)] leading-[0.85] tracking-[-0.06em]'

type Reading = 'unchanged' | 'worse' | 'same' | 'ahead' | 'less' | 'more'

function read(outcome: Outcome): Reading {
  const real = outcome.real.net
  const replayed = outcome.replayed.net
  if (outcome.refused.length === 0 && outcome.leftOut === 0) return 'unchanged'
  if (replayed < real - SAME) return 'worse'
  if (replayed <= real + SAME) return 'same'
  if (real < 0) return replayed >= 0 ? 'ahead' : 'less'
  return 'more'
}

const HEADLINE: Record<Reading, string> = {
  unchanged: 'This limit would have refused nothing.',
  worse: 'Under this limit the wallet does worse.',
  same: 'Under this limit the wallet ends in the same place.',
  ahead: 'Under this limit the wallet ends ahead.',
  less: 'Under this limit the wallet loses less.',
  more: 'Under this limit the wallet makes more.',
}

const made = (net: number) => `${net < 0 ? 'lost' : 'made'} ${usdNumber(Math.abs(net))}`

function Sentence({ outcome, reading }: { outcome: Outcome; reading: Reading }) {
  const { real, replayed, rules } = outcome
  const gap = Math.abs(replayed.net - real.net)
  const terms = `${usdNumber(rules.weeklyLoss)} in any seven days${rules.maxLeverage ? ` and ${leverage(rules.maxLeverage)} at most` : ''}`
  if (reading === 'unchanged') {
    return (
      <>
        It {made(real.net)} after fees. Every trade in this history fits inside {terms}, so the replay and the record are the same. Try a tighter limit.
      </>
    )
  }
  return (
    <>
      It {made(real.net)} after fees. Held to {terms}, the same history would have {made(replayed.net)}
      {reading === 'same' ? '.' : `: ${usdNumber(gap)} ${reading === 'worse' ? 'worse' : 'better'}.`}
      {reading === 'worse' && ' The limit turned away trades that went on to win.'}
      {reading === 'ahead' && ' That is the luck of which trades got through, not proof that a limit makes money.'}
    </>
  )
}

function Row({ label, was, now, sub = false, signal = false }: { label: ReactNode; was: string | null; now: string; sub?: boolean; signal?: boolean }) {
  return (
    <tr className="rule">
      <th scope="row" colSpan={was === null ? 2 : 1} className={`py-3 pr-4 text-left text-[0.9375rem] font-normal ${sub ? 'pl-5 text-bone-2' : ''}`}>
        {label}
      </th>
      {was !== null && (
        <td className="num py-3 pl-2 text-right text-[0.9375rem] text-bone-2">
          <Roll value={was} />
        </td>
      )}
      <td className={`num py-3 pl-2 text-right text-[0.9375rem] ${signal ? 'text-signal' : ''}`}>
        <Roll value={now} />
      </td>
    </tr>
  )
}

/** Whose history it is and how it comes out, said plainly either way. */
export function Headline({ outcome }: { outcome: Outcome }) {
  const { caveats } = outcome
  const reading = read(outcome)

  return (
    <div>
      <p className="label">
        <span className="num normal-case tracking-normal text-bone">{shortKey(outcome.wallet)}</span> / {count(outcome.fills)} fills / {utcDay(outcome.first)} to {utcDay(outcome.last)}
      </p>
      <AnimatePresence mode="wait" initial={false}>
        <motion.h1 key={reading} className="display mt-5 max-w-[15ch] origin-left text-[clamp(2.5rem,6.2vw,6.25rem)]" {...arrive(-18)}>
          {HEADLINE[reading]}
        </motion.h1>
      </AnimatePresence>
      <p className="mt-6 max-w-[38rem] text-[clamp(1rem,1.25vw,1.1875rem)] leading-relaxed text-bone-2">
        <Sentence outcome={outcome} reading={reading} />
      </p>

      {caveats.closesWithoutOpen > 0 && (
        <div className="mt-8 max-w-[44rem] border-l-2 border-bone pl-4" role="note">
          <p className="text-[1.0625rem] font-medium leading-snug">
            This history is missing its beginning: {count(caveats.closesWithoutOpen)} {caveats.closesWithoutOpen === 1 ? 'close has' : 'closes have'} no open.
          </p>
          <p className="mt-1.5 leading-relaxed text-bone-2">
            Jupiter's record starts after those positions were opened. Their losses land in both columns without ever having counted as at risk, so here the replayed
            worst seven days can pass the limit, and nothing below is as firm as it is for a whole history.
          </p>
        </div>
      )}
    </div>
  )
}

/** What happened against what the limit would have let happen, after fees. */
export function Comparison({ outcome }: { outcome: Outcome }) {
  const { real, replayed, rules, refusedBy } = outcome
  const refused = outcome.refused.length

  return (
    <div>
      <div className="flex flex-wrap items-end gap-x-[clamp(1.5rem,4vw,4rem)] gap-y-8">
        <div>
          <div className={`${FIGURE} text-bone-2`}>
            <Roll value={signed(real.net, 0)} />
          </div>
          <div className="label mt-4">What happened</div>
        </div>
        <div>
          <div className={FIGURE}>
            <Roll value={signed(replayed.net, 0)} />
          </div>
          <div className="label mt-4 !text-signal">Under a limit of {usdNumber(rules.weeklyLoss)}</div>
        </div>
      </div>

      <table className="mt-[clamp(2rem,4vw,3.5rem)] w-full">
        <thead>
          <tr>
            <th scope="col" className="label pb-3 text-left font-normal">
              After Jupiter's fees
            </th>
            <th scope="col" className="label w-[6.5rem] pb-3 text-right font-normal sm:w-36">
              What happened
            </th>
            <th scope="col" className="label w-[6.5rem] pb-3 text-right font-normal !text-signal sm:w-36">
              Under the limit
            </th>
          </tr>
        </thead>
        <tbody>
          <Row label="Net result" was={signed(real.net)} now={signed(replayed.net)} />
          <Row label="Fees paid" was={usdNumber(real.fees)} now={usdNumber(replayed.fees)} />
          <Row label="Liquidations" was={count(real.liquidations)} now={count(replayed.liquidations)} />
          <Row label="Worst seven days" was={signed(real.worstSevenDays)} now={signed(replayed.worstSevenDays)} />
          <Row label="Trades made" was={count(real.trades)} now={count(replayed.trades)} />
          <Row label="Trades refused" was="0" now={count(refused)} signal={refused > 0} />
          <Row sub label="by the limit" was={null} now={count(refusedBy.limit)} />
          <Row sub label="by the 24 hour lock" was={null} now={count(refusedBy.lock)} />
          <Row sub label={rules.maxLeverage ? `by the ${leverage(rules.maxLeverage)} cap` : 'by a leverage cap'} was={null} now={rules.maxLeverage ? count(refusedBy.leverage) : 'none set'} />
          {outcome.leftOut > 0 && <Row sub label="left out: top-ups to positions it never opened" was={null} now={count(outcome.leftOut)} />}
        </tbody>
      </table>
    </div>
  )
}
