import { useInView } from 'motion/react'
import { useRef } from 'react'
import { PROOF, type Suite } from '@/data/proof'
import { count } from '@/lib/format'

/** What each file of tests is run against. A file not named here still shows, with its results. */
const AGAINST: Record<string, string> = {
  'accounting.rs': "Random walks over the program's own books, with no chain.",
  'jupiter.rs': 'Against the Jupiter Perps binary dumped from mainnet.',
  'phoenix.rs': "Against Phoenix's mainnet program code on a fresh local exchange.",
  'predict.rs': 'Against the prediction-market binary dumped from mainnet.',
  'review.rs': 'One test for each finding of the review.',
  'unmet.rs': "One guarantee about funding settled between two of the program's calls, written down as tests.",
  'replay.test.ts': 'Checks of the replay engine this page runs.',
}

const name = (suite: Suite) => suite.file.split('/').pop()!
const size = (suite: Suite) => suite.passed + suite.failed

/** A test is named in the code with underscores between its words. */
const words = (test: string) => test.replace(/_/g, ' ')

/** How many squares come before each file's, so the squares fill in one run from first to last. */
const BEFORE = PROOF.suites.map((_, i) => PROOF.suites.slice(0, i).reduce((sum, suite) => sum + size(suite), 0))

function Row({ suite, shown, from }: { suite: Suite; shown: boolean; from: number }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] content-start gap-x-6 gap-y-2.5 border-t border-ink py-4">
      <div>
        <p className="num text-[0.8125rem] text-ink">{name(suite)}</p>
        <p className="mt-1 text-[0.875rem] leading-snug text-ink-2">{AGAINST[name(suite)] ?? (suite.kind === 'program' ? 'Tests of the program.' : 'Checks of the engine.')}</p>
      </div>
      <div className="text-right">
        <p className="num text-[2rem] leading-none">{count(suite.passed)}</p>
        {suite.failed > 0 && <p className="num mt-1.5 whitespace-nowrap text-[0.875rem] text-signal-ink">{count(suite.failed)} failed</p>}
      </div>
      <div className="col-span-2 flex flex-wrap gap-[3px]" aria-hidden>
        {Array.from({ length: size(suite) }, (_, i) => (
          <span
            key={i}
            className={`braked size-2.5 transition-[background-color,transform] duration-200 ease-brake ${shown ? (i < suite.passed ? 'bg-ink' : 'bg-signal') : 'scale-50 bg-well'}`}
            style={{ transitionDelay: shown ? `${(from + i) * 14}ms` : '0ms' }}
          />
        ))}
      </div>
      {suite.failures.length > 0 && (
        <ul className="col-span-2 border-l-[3px] border-signal pl-3 text-[0.875rem] leading-snug text-signal-ink">
          {suite.failures.map((test) => (
            <li key={test} className="py-0.5">
              Did not pass: {words(test)}
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

/** Every test of the saved run as one square, file by file: ink where it passed, the refusal red where it did not. */
export function Tally() {
  const ref = useRef<HTMLOListElement>(null)
  const shown = useInView(ref, { amount: 0.25, once: true })
  return (
    <ol ref={ref} className="grid gap-x-[clamp(1.5rem,3vw,3rem)] border-b border-rule sm:grid-cols-2 lg:grid-cols-3">
      {PROOF.suites.map((suite, i) => (
        <Row key={suite.file} suite={suite} shown={shown} from={BEFORE[i]} />
      ))}
    </ol>
  )
}
