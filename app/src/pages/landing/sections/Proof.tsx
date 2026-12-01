import { PROOF, type Binary } from '@/data/proof'
import { count, utcDayMonth } from '@/lib/format'
import { Section } from '@/ui/Section'
import { Tally } from '../proof/Tally'
import { Walks } from '../proof/Walks'

const PROGRAM: Record<string, string> = {
  'jupiter/perps.so': 'Jupiter Perps',
  'phoenix/eternal.so': 'Phoenix, the exchange',
  'phoenix/ember.so': 'Phoenix, its USDC wrapper',
  'predict/pm_amm.so': 'Prediction-market AMM',
  'predict/token_metadata.so': 'Token metadata',
}

const PROVEN = [
  'A trade over the limit is refused, and one over the leverage cap, against the real Jupiter Perps and prediction-market binaries.',
  'A liquidation is booked in full and locks new risk for 24 hours. A close still goes through.',
  'Loosening a rule is refused at 72 hours less one second and accepted at 72 hours.',
  'A position and a bet count against the same limit.',
  "On a local exchange running Phoenix's mainnet program code, an address with no key, signed for only by a program, held the trading account, deposited, traded and withdrew.",
  'There, a trade that broke its rule reverted the whole transaction, and anyone could liquidate the position with no call into the program.',
]

const NOT_PROVEN = [
  'Nothing runs on mainnet. No Brake transaction has touched real money.',
  "The Phoenix exchange was freshly initialised, not a copy of mainnet. Its authorities, prices, markets and USDC were local stand-ins under Phoenix's real program code.",
  "A new Phoenix account needs Phoenix's own sign-off. Locally a stand-in key gave it. The real one was not exercised.",
  "Jupiter's keepers have never served this program.",
  'The venue programs are closed and can be upgraded. Brake reads their accounts at fixed places, so a changed layout breaks it.',
  'A second wallet goes around everything. Brake binds an account, not a person.',
  'After a liquidation on Phoenix the program cannot see why the position vanished, so it books everything it had there as lost for the week, even though what is left of the margin comes back.',
  'Gains still on the exchange can be given back by positions that were already open. They can never open a new one.',
  'Funding that a position pays and then gets back before anyone looks at the account is not counted as a loss. The exchange keeps only one running total for each position, so nothing is left to count it from. Anyone can make the program look by calling its sync.',
  'Nothing is audited. A review was run and is not an audit.',
]

const shortHash = (hash: string) => `${hash.slice(0, 8)}..${hash.slice(-4)}`

function List({ title, items, proven }: { title: string; items: string[]; proven: boolean }) {
  return (
    <div>
      <h3 className="head flex items-center gap-2.5">
        <span className={`size-3 ${proven ? 'bg-ink' : 'bg-wait'}`} aria-hidden />
        {title}
      </h3>
      <ul className="mt-4">
        {items.map((item) => (
          <li key={item} className="border-t border-rule py-3 leading-snug text-ink-2 first:border-ink">
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}

function BinaryRow({ binary }: { binary: Binary }) {
  return (
    <tr className="border-t border-rule">
      <th scope="row" className="py-2.5 pr-4 text-left font-normal">
        {PROGRAM[`${binary.venue}/${binary.file}`] ?? binary.file}
      </th>
      <td className="num py-2.5 pr-4 text-[0.8125rem] text-ink-2 max-sm:hidden">{binary.file}</td>
      <td className="num py-2.5 pr-4 text-right text-[0.8125rem] text-ink-2">{count(binary.bytes)}</td>
      <td className="num py-2.5 text-right text-[0.8125rem]" title="The first and last characters of the file's SHA-256">
        {shortHash(binary.sha256)}
      </td>
    </tr>
  )
}

export function Proof() {
  const { program, engine } = PROOF
  const passed = PROOF.suites.reduce((sum, suite) => sum + suite.passed, 0)
  const failed = PROOF.suites.reduce((sum, suite) => sum + suite.failed, 0)
  const day = (run: { at: string }) => utcDayMonth(Date.parse(run.at) / 1_000)
  const jupiter = PROOF.snapshots.find((snapshot) => snapshot.venue === 'jupiter')
  return (
    <Section
      id="proof"
      title="What is proven, and what is not"
      plate
      intro="The limit is a rule in a program, so it can be tested like one. Below is the engine running in your browser, what a saved run of the tests reported, and the list of what none of this shows."
    >
      <div className="cols gap-y-12">
        <div className="col-span-12 lg:col-span-8">
          <Walks />
        </div>
        <div className="col-span-12 flex flex-col gap-4 lg:col-span-4 lg:pt-[3.75rem]">
          <p className="text-[1.0625rem] leading-relaxed">
            Each walk is a made-up trader who opens, wins, loses and is liquidated at random, judged by the same replay engine the rest of this page uses.
          </p>
          <p className="leading-relaxed text-ink-2">
            It is a demonstration, not the test.{' '}
            {PROOF.walks && (
              <>
                The test is in the program's accounting suite: {count(PROOF.walks.walks)} walks and {count(PROOF.walks.steps)} steps over the program's own books, checking after
                every step that real losses in the last seven days are within the limit.
              </>
            )}
          </p>
        </div>

        <div className="col-span-12">
          <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3 pb-5">
            <h3 className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
              <span className="num text-[clamp(3rem,6vw,4.75rem)] leading-none">{count(passed)}</span>
              <span className="head">tests and checks passed</span>
              {failed > 0 && (
                <>
                  <span className="num pl-4 text-[clamp(3rem,6vw,4.75rem)] leading-none text-signal-ink">{count(failed)}</span>
                  <span className="head text-signal-ink">did not</span>
                </>
              )}
            </h3>
            <p className="max-w-[36rem] text-[0.8125rem] leading-relaxed text-ink-3">
              Read from the output of a run of the program's tests saved on {day(program)}, on commit <span className="num text-ink-2">{program.commit}</span>
              {program.commitAssumed && ', which is the commit the tree stood on when the output was read, since the output names none'}
              {program.uncommitted && ', with work not yet committed'}. The engine's checks were run on {day(engine)}.
              {failed > 0 && ' What did not pass is shown in red, by name.'} Run them: <span className="num text-ink-2">pnpm test</span> and{' '}
              <span className="num text-ink-2">pnpm test:replay</span>.
            </p>
          </div>
          <Tally />
        </div>

        <div className="col-span-12 md:col-span-6">
          <List title="Proven" items={PROVEN} proven />
        </div>
        <div className="col-span-12 md:col-span-6">
          <List title="Not proven" items={NOT_PROVEN} proven={false} />
        </div>

        <div className="col-span-12 lg:col-span-8">
          <h3 className="head">The venue programs tested against</h3>
          <table className="mt-4 w-full border-b border-rule text-[0.9375rem]">
            <thead>
              <tr className="label text-left">
                <th className="pb-2 pr-4 font-normal">Program</th>
                <th className="pb-2 pr-4 font-normal max-sm:hidden">File</th>
                <th className="pb-2 pr-4 text-right font-normal">Bytes</th>
                <th className="pb-2 text-right font-normal">SHA-256</th>
              </tr>
            </thead>
            <tbody>
              {PROOF.binaries.map((binary) => (
                <BinaryRow key={`${binary.venue}/${binary.file}`} binary={binary} />
              ))}
            </tbody>
          </table>
          <p className="mt-3 max-w-[44rem] text-[0.8125rem] leading-relaxed text-ink-3">
            Dumped from mainnet and loaded unmodified by the tests. The files are not in the repository. The fetch scripts print each hash, so a different one means the
            program has been upgraded since.
            {jupiter?.time && ` The ${jupiter.accounts} Jupiter accounts the tests load are as they stood on ${utcDayMonth(jupiter.time)}.`}
          </p>
        </div>

        <div className="col-span-12 flex flex-col items-start gap-3 lg:col-span-3 lg:col-start-10">
          <h3 className="head">Read the code</h3>
          <p className="text-[0.9375rem] leading-snug text-ink-2">The program, the tests, the replay engine and this site are in one repository.</p>
          <a
            href={PROOF.repository}
            target="_blank"
            rel="noreferrer"
            className="group inline-flex h-9 items-center gap-2 rounded-full border border-rule-2 bg-ground px-4 text-[0.9375rem] transition-colors hover:border-ink"
          >
            Source code
            <svg viewBox="0 0 8 8" className="size-2.5 transition-transform duration-150 ease-brake group-hover:translate-x-px group-hover:-translate-y-px" aria-hidden>
              <path d="M1.5 6.5 6.5 1.5M2.5 1.5h4v4" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </a>
        </div>
      </div>
    </Section>
  )
}
