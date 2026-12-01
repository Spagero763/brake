import { motion, useInView, useReducedMotion } from 'motion/react'
import { lazy, Suspense, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { SUBJECT } from '@/data/subject'
import { count, dollars, megabytes, signed, usdNumber, utcDay } from '@/lib/format'
import { BRAKE } from '@/lib/motion'
import { EXAMPLES, PHOENIX_EXAMPLES, isAddress, type Example } from '@/pages/replay/address'
import { declineWords } from '@/pages/replay/decline'
import { VENUE_NAME, type Decline, type Fault, type Found, type Outcome, type Venue } from '@/pages/replay/protocol'
import { useReplay, type Progress } from '@/pages/replay/useReplay'
import { Address } from '@/ui/Address'
import { Section } from '@/ui/Section'

const Connect = lazy(() => import('../try/Connect'))

const LIMITS = [50, 100, 200, 500]

const FAULT: Record<Fault['kind'], string> = {
  empty: 'This wallet has no perps history on Phoenix or on Jupiter.',
  'too-large': 'This history is too long to read in a browser.',
  silent: 'The venue stopped answering. Try again in a moment.',
  limited: 'The venue asked for a pause. Try again in a moment.',
  status: 'The venue turned the request down.',
  unreachable: 'The venue could not be reached from here.',
  unreadable: 'The venue sent something that could not be read.',
}

const PART = { trades: 'fills', collateral: 'deposits and withdrawals', funding: 'funding payments', account: 'the account itself' }

function waiting(progress: Progress): string {
  switch (progress.step) {
    case 'looking':
      return 'Looking for the wallet on Phoenix and on Jupiter'
    case 'asking':
      return `Asking ${VENUE_NAME[progress.venue]} for the history`
    case 'receiving':
      return `Reading the history, ${megabytes(progress.received)}`
    case 'paging':
      return progress.part === 'account' ? 'Reading the account itself from Phoenix' : `Reading ${PART[progress.part]} from Phoenix, ${count(progress.rows)} so far`
    case 'pausing':
      return `Phoenix asked for a pause of ${Math.ceil(progress.seconds)} seconds`
    case 'replaying':
      return `Running ${count(progress.fills)} fills through the limit`
  }
}

/** Two bars for the worst seven days: the real one runs on, the other is held near the limit line. */
function Worst({ outcome }: { outcome: Outcome }) {
  const still = useReducedMotion()
  const limit = outcome.rules.weeklyLoss
  const real = Math.abs(outcome.real.worstSevenDays)
  const held = Math.abs(outcome.replayed.worstSevenDays)
  const full = Math.max(real, limit * 1.5)
  const line = (limit / full) * 100
  const key = `${outcome.wallet}${limit}`

  // a bar is a full-width strip scaled from its left end, so nothing is laid out again while it grows
  const bar = (value: number, colour: string, stops: boolean) => (
    <span className="relative block h-7 overflow-hidden bg-well">
      <motion.span
        key={key}
        className={`absolute inset-y-0 left-0 block origin-left ${colour}`}
        style={{ width: `${(value / full) * 100}%` }}
        initial={{ scaleX: still ? 1 : 0 }}
        animate={{ scaleX: 1 }}
        transition={stops ? { duration: 0.5, ease: BRAKE, delay: 0.15 } : { duration: 0.9, ease: 'linear', delay: 0.15 }}
      />
    </span>
  )

  return (
    <div>
      <p className="label">Worst seven days</p>
      <div className="relative mt-2">
        <span className="hatch-out absolute inset-y-0 right-0" style={{ left: `${line}%` }} aria-hidden />
        <div className="relative flex flex-col gap-1.5">
          {bar(real, 'bg-ink', false)}
          {bar(held, 'hatch-risk bg-risk-wash outline outline-1 -outline-offset-1 outline-risk', true)}
        </div>
        <span className="absolute -inset-y-1.5 w-[2px] bg-signal" style={{ left: `${line}%` }} aria-hidden />
      </div>
      <dl className="mt-2.5 grid grid-cols-2 gap-x-4">
        <div>
          <dt className="label flex items-center gap-2">
            <span className="size-2.5 bg-ink" aria-hidden />
            As it went
          </dt>
          <dd className="num mt-1 text-[1.25rem] leading-none">{signed(outcome.real.worstSevenDays)}</dd>
        </div>
        <div>
          <dt className="label flex items-center gap-2">
            <span className="hatch-risk size-2.5 bg-risk-wash outline outline-1 -outline-offset-1 outline-risk" aria-hidden />
            Under {dollars(limit)} a week
          </dt>
          <dd className="num mt-1 text-[1.25rem] leading-none">{signed(outcome.replayed.worstSevenDays)}</dd>
        </div>
      </dl>
      {held > limit + 0.005 && (
        <p className="mt-2 text-[0.8125rem] leading-snug text-ink-2">
          This is the lowest result over seven days in a row, gains included. It passes the limit by gains that were won and then given back. The limit is on the money
          put in.
        </p>
      )}
    </div>
  )
}

function Row({ label, real, held }: { label: string; real: string; held: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-4 border-t border-rule py-2">
      <dt className="text-[0.9375rem] text-ink-2">{label}</dt>
      <dd className="num w-[5.5rem] text-right text-[0.875rem] text-ink-2">{real}</dd>
      <dd className="num w-[5.5rem] text-right text-[0.875rem]">{held}</dd>
    </div>
  )
}

function Result({ outcome, onVenue }: { outcome: Outcome; onVenue: (venue: Venue) => void }) {
  const { real, replayed, refusedBy, venue } = outcome
  const refused = outcome.refused.length
  const worse = replayed.net < real.net
  const elsewhere: Venue = venue === 'phoenix' ? 'jupiter' : 'phoenix'
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[0.9375rem] leading-snug text-ink-2">
        <Address value={outcome.wallet} name="Wallet" /> on {VENUE_NAME[venue]}, {count(outcome.fills)} fills from {utcDay(outcome.first)} to {utcDay(outcome.last)}.
        {outcome.found[elsewhere] && (
          <>
            {' '}
            <button type="button" onClick={() => onVenue(elsewhere)} className="text-ink underline decoration-rule-2 underline-offset-4 hover:decoration-ink">
              It also traded on {VENUE_NAME[elsewhere]}
            </button>
          </>
        )}
      </p>
      <Worst outcome={outcome} />
      <dl>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 pb-1.5">
          <span />
          <span className="label w-[5.5rem] text-right">As it went</span>
          <span className="label w-[5.5rem] text-right">Under the limit</span>
        </div>
        <Row label={venue === 'phoenix' ? 'Result after fees and funding' : 'Result after fees'} real={signed(real.net, 0)} held={signed(replayed.net, 0)} />
        <Row label="Liquidations" real={count(real.liquidations)} held={count(replayed.liquidations)} />
        <Row label={venue === 'phoenix' ? 'Opening orders' : 'Opens and adds'} real={count(real.trades)} held={count(replayed.trades)} />
      </dl>
      <p className="border-l-[3px] border-signal bg-ground py-2 pl-3 pr-2 text-[0.9375rem] leading-snug">
        <span className="num">{count(refused)}</span> refused: <span className="num">{count(refusedBy.limit)}</span> at the limit, <span className="num">{count(refusedBy.lock)}</span>{' '}
        during a lock. <span className="num">{count(outcome.refusedWon)}</span> of them went on to win, so this result is partly luck of the path.
        {worse && ` Here the limit makes it worse by ${usdNumber(real.net - replayed.net)}.`}
      </p>
      <p className="text-[0.8125rem] leading-snug text-ink-3">
        The limit caps how much can be lost in a week. It does not make a trader profitable.
        {venue === 'phoenix' && ' Fees are understated where a trade went through a wallet app, and a liquidation on Phoenix leaves what remains of the margin.'}
      </p>
      <Link
        to={`/replay?wallet=${outcome.wallet}&limit=${outcome.rules.weeklyLoss}&venue=${venue}`}
        className="flex h-12 items-center justify-center rounded-[2px] border border-ink font-medium transition-colors hover:bg-ink hover:text-ground"
      >
        See it day by day
      </Link>
    </div>
  )
}

/** A history that was read and is not replayed, with the engine's reason. An answer, not an error. */
function Declined({ wallet, venue, decline, found, onVenue }: { wallet: string; venue: Venue; decline: Decline; found: Found; onVenue: (venue: Venue) => void }) {
  const words = declineWords(decline)
  const elsewhere: Venue = venue === 'phoenix' ? 'jupiter' : 'phoenix'
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[0.9375rem] leading-snug text-ink-2">
        <Address value={wallet} name="Wallet" /> on {VENUE_NAME[venue]}: read, not replayed.
      </p>
      <div className="border-l-[3px] border-ink bg-ground py-3 pl-3 pr-2">
        <p className="head !text-[1.25rem]">{words.title}</p>
        <p className="mt-2 text-[0.9375rem] leading-snug">{words.reason}</p>
        {words.measured && <p className="mt-2 text-[0.875rem] leading-snug text-ink-2">{words.measured}</p>}
      </div>
      <p className="text-[0.875rem] leading-snug text-ink-2">{words.next} Nothing went wrong: the page shows no figures it cannot stand behind.</p>
      {found[elsewhere] && (
        <button type="button" onClick={() => onVenue(elsewhere)} className="h-12 rounded-[2px] border border-ink font-medium transition-colors hover:bg-ink hover:text-ground">
          See its {VENUE_NAME[elsewhere]} history
        </button>
      )}
    </div>
  )
}

/** The whole route on one screen: an address, a limit, and what the limit would have done. */
function Phone() {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useInView(ref, { once: true, amount: 0.3 })
  const [text, setText] = useState('')
  const [asked, setAsked] = useState<string | null>(null)
  const [limit, setLimit] = useState(SUBJECT.limit)
  const [attempt, setAttempt] = useState(0)
  const [connecting, setConnecting] = useState(false)
  // set only by the switch on a result; a new address goes back to looking at both venues
  const [venue, setVenue] = useState<Venue | undefined>(undefined)

  // until someone gives an address, the example wallet shows what an answer looks like
  const wallet = asked ?? (seen ? SUBJECT.wallet : null)
  const state = useReplay(wallet, limit, undefined, attempt, venue)
  const typed = text.trim()
  const wrong = typed !== '' && !isAddress(typed)

  const run = (address: string) => {
    setText(address)
    setConnecting(false)
    if (!isAddress(address)) return
    setVenue(undefined)
    setAsked(address)
    setAttempt((n) => n + 1)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    run(typed)
  }

  return (
    <div ref={ref} className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex flex-col gap-2.5">
        <label htmlFor="try-wallet" className="label">
          A Solana wallet address
        </label>
        <div className="flex gap-2">
          <input
            id="try-wallet"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Paste an address"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={wrong}
            className="num h-12 min-w-0 flex-1 rounded-[2px] border border-rule-2 bg-ground px-3 text-[1rem] outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink focus:shadow-[inset_0_0_0_1px_var(--color-ink)]"
          />
          <button type="submit" disabled={!isAddress(typed)} className="h-12 shrink-0 rounded-[2px] bg-ink px-5 font-medium text-ground transition-transform duration-100 active:scale-x-[0.975] disabled:opacity-40">
            Run
          </button>
        </div>
        {wrong && <p className="text-[0.875rem] text-signal-ink">That is not a Solana address.</p>}
        {connecting ? (
          <Suspense fallback={<p className="text-[0.9375rem] text-ink-2">Looking for a wallet</p>}>
            <Connect onAddress={run} onClose={() => setConnecting(false)} />
          </Suspense>
        ) : (
          <button type="button" onClick={() => setConnecting(true)} className="flex h-12 items-center justify-center rounded-[2px] border border-ink font-medium transition-colors hover:bg-ink hover:text-ground">
            Or connect Solflare or Phantom
          </button>
        )}
      </form>

      <fieldset>
        <legend className="label">Weekly limit</legend>
        <div className="mt-2 grid grid-cols-4 gap-1.5">
          {LIMITS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={limit === value}
              onClick={() => setLimit(value)}
              className={`num h-11 rounded-[2px] border text-[0.9375rem] transition-colors ${limit === value ? 'border-ink bg-ink text-ground' : 'border-rule-2 hover:border-ink'}`}
            >
              {dollars(value)}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="min-h-[31rem] border-t border-ink pt-4" aria-live="polite">
        {asked === null && <p className="pb-3 text-[0.8125rem] leading-snug text-ink-3">An example until you give your own: the wallet from the case study above.</p>}
        {state.phase === 'loading' && (
          <div>
            <p className="text-[0.9375rem]">{waiting(state.progress)}</p>
            <span className="mt-3 block h-7 overflow-hidden bg-well">
              <motion.span className="hatch-risk block h-full w-1/3 bg-risk-wash" animate={{ x: ['-100%', '300%'] }} transition={{ duration: 1.1, ease: 'linear', repeat: Infinity }} />
            </span>
          </div>
        )}
        {state.phase === 'failed' && (
          <div className="flex flex-col gap-3">
            <p className="text-[0.9375rem] leading-snug">{state.fault.kind === 'empty' && state.venue ? `This wallet has no ${VENUE_NAME[state.venue]} history.` : FAULT[state.fault.kind]}</p>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="h-11 self-start rounded-[2px] border border-ink px-4 font-medium hover:bg-ink hover:text-ground">
              Try again
            </button>
          </div>
        )}
        {state.phase === 'declined' && <Declined wallet={state.wallet} venue={state.venue} decline={state.decline} found={state.found} onVenue={setVenue} />}
        {state.phase === 'done' && <Result outcome={state.outcome} onVenue={setVenue} />}
      </div>
    </div>
  )
}

function Wallets({ title, examples }: { title: string; examples: Example[] }) {
  return (
    <>
      <p className="label mt-5">{title}</p>
      <ul className="mt-2 flex flex-col">
        {examples.map((example) => (
          <li key={example.wallet} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-rule py-3">
            <span>
              <span className="font-medium">{example.shows}.</span> <span className="text-ink-2">{example.detail}</span>
            </span>
            <Link to={`/replay?wallet=${example.wallet}&limit=${SUBJECT.limit}`} className="num text-[0.8125rem] underline decoration-rule-2 underline-offset-4 hover:decoration-ink">
              {example.wallet.slice(0, 4)}..{example.wallet.slice(-4)}
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}

const CANNOT = [
  'A refused trade is counted as never made. You might have waited, traded smaller or gone elsewhere.',
  'You pick the limit here after seeing the history. In the account it is set before the trades and takes 72 hours to loosen.',
  'A limit refuses by size and timing, not by merit, so it turns away winners too. What comes out under a limit is partly luck of the path.',
  'The claim is only this: the limit caps how much can be lost in a week. It does not make a trader profitable.',
]

export function TryIt() {
  return (
    <Section
      id="try"
      title="Try it on your own history"
      intro="Two minutes, on a phone. Your browser reads a wallet's public perps history on Phoenix, or on Jupiter Perps where it has none there, and runs it through the limit and the lock. Nothing is signed, and the only requests made are for that history."
    >
      <div className="cols items-start gap-y-10">
        <div className="col-span-12 lg:order-2 lg:col-span-5 lg:col-start-8">
          <div className="mx-auto max-w-[26rem] border-rule-2 bg-plate p-4 max-lg:-mx-(--gutter) max-lg:max-w-none max-lg:border-y max-lg:px-(--gutter) lg:rounded-[2.5rem] lg:border-[10px] lg:border-ink lg:p-5 lg:pt-3">
            <span className="mx-auto mb-4 hidden h-1.5 w-16 rounded-full bg-ink lg:block" aria-hidden />
            <Phone />
          </div>
        </div>

        <div className="col-span-12 lg:order-1 lg:col-span-6">
          <ol className="flex flex-col">
            {['Paste a wallet address, or connect Solflare or Phantom. Connecting only shares the address.', 'Pick a weekly limit.', 'See what the limit would have refused, and what that would have changed.'].map(
              (line, i) => (
                <li key={line} className="flex gap-5 border-t border-rule py-4">
                  <span className="num w-6 shrink-0 pt-1 text-[0.875rem] text-ink-3">{i + 1}</span>
                  <span className="text-[clamp(1.125rem,1.5vw,1.375rem)] leading-snug">{line}</span>
                </li>
              ),
            )}
          </ol>

          <h3 className="head mt-10">What it cannot know</h3>
          <ul className="mt-3 flex flex-col">
            {CANNOT.map((line) => (
              <li key={line} className="flex gap-3 border-t border-rule py-3 text-ink-2">
                <span className="mt-[0.5rem] size-2 shrink-0 bg-wait" aria-hidden />
                {line}
              </li>
            ))}
          </ul>

          <h3 className="head mt-10">Wallets to try</h3>
          <p className="mt-2 text-[0.9375rem] text-ink-2">Public addresses that were measured. Nothing is known about who holds them. One is here because a limit makes it worse.</p>
          <Wallets title="On Phoenix" examples={PHOENIX_EXAMPLES} />
          <Wallets title="On Jupiter Perps" examples={EXAMPLES.slice(1, 3)} />
        </div>
      </div>
    </Section>
  )
}
