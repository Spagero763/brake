import { AnimatePresence, motion, useAnimate } from 'motion/react'
import { useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { SUBJECT } from '@/data/subject'
import { WEEK } from '@/data/week'
import { dollars, signed, usdNumber, utcClock, utcDayMonth, utcSpan, utcWeekday } from '@/lib/format'
import { arrive, BRAKE } from '@/lib/motion'
import { useWidth } from '@/lib/useWidth'
import { Address } from '@/ui/Address'
import { EDGE } from '@/ui/gauge/draw'
import { REACH, trackHeight, useGaugeCanvas } from '@/ui/gauge/useGaugeCanvas'
import { Roll } from '@/ui/Roll'
import { Feed } from './hero/Feed'
import { LockClock } from './hero/LockClock'
import { script } from './hero/script'
import { usePlayback } from './hero/usePlayback'
import { WeekStrip } from './hero/WeekStrip'

const DAY = 86_400

const SWATCH = {
  lost: 'bg-ink',
  risk: 'hatch-risk bg-risk-wash outline outline-1 -outline-offset-1 outline-risk',
  room: 'bg-well outline outline-1 -outline-offset-1 outline-rule-2',
  limit: '!w-[3px] bg-signal',
}

function Reading({ kind, label, value }: { kind: keyof typeof SWATCH; label: string; value: string }) {
  return (
    <div className={`flex min-w-[6.25rem] flex-col gap-1.5 sm:min-w-[7.5rem] ${kind === 'limit' ? 'lg:hidden' : ''}`}>
      <dt className="label flex items-center gap-2">
        <span className={`size-2.5 ${SWATCH[kind]}`} aria-hidden />
        {label}
      </dt>
      <dd className={`num text-[clamp(1.125rem,1.7vw,1.5rem)] leading-none ${kind === 'limit' ? 'text-signal-ink' : ''}`}>
        <Roll value={value} />
      </dd>
    </div>
  )
}

const FATE = { liquidated: 'was liquidated', closed: 'was closed', open: 'is still open' }
const WHY = { limit: 'Over the limit', lock: 'Locked', leverage: 'Over the leverage cap' }
const REFUSED = WEEK.fills.filter((fill) => fill.refused)
// on a venue that keeps margin on the account an order has a size and no collateral of its own
const ON_ACCOUNT = SUBJECT.venue === 'phoenix'

/** What was turned away, on the far side of the limit line. Each says what the real trade went on to do. */
function Refused({ shown, landing }: { shown: number; landing?: RefObject<HTMLLIElement | null> }) {
  return (
    <div>
      <p className="label flex items-baseline justify-between">
        <span>Refused this week</span>
        <span className="num text-ink">
          {shown} of {REFUSED.length}
        </span>
      </p>
      <ol className="mt-2.5 flex flex-col gap-2">
        <AnimatePresence initial={false}>
          {REFUSED.slice(0, shown).map((fill) => {
            const verdict = fill.verdict as keyof typeof WHY
            return (
              <motion.li key={fill.signature} className="relative origin-left bg-plate py-2 pl-4 pr-3" {...arrive(-22)} transition={{ ...arrive(-22).transition, delay: 0.45 }}>
                <span className="absolute left-0 top-0 h-full w-[3px] bg-signal" aria-hidden />
                <p className="flex items-baseline justify-between gap-3">
                  <span className={`num whitespace-nowrap leading-none text-signal-ink ${ON_ACCOUNT ? 'text-[0.9375rem]' : 'text-[1.0625rem]'}`}>{ON_ACCOUNT ? `${dollars(Math.round(fill.size))} ${fill.market} ${fill.side}` : usdNumber(fill.collateral)}</span>
                  <span className="num shrink-0 text-[0.6875rem] text-ink-3">
                    {utcWeekday(fill.time).split(' ')[0]} {utcClock(fill.time)}
                  </span>
                </p>
                <p className="mt-1.5 text-[0.8125rem] leading-snug text-ink-2">
                  {WHY[verdict]}. The real trade {FATE[fill.refused!.fate]}
                  {fill.refused!.fate !== 'open' && <span className="num whitespace-nowrap text-ink"> {signed(fill.refused!.result)}</span>}.
                </p>
              </motion.li>
            )
          })}
        </AnimatePresence>
        <li ref={landing} className="h-px" aria-hidden />
      </ol>
    </div>
  )
}

function Control({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="grid size-9 place-items-center rounded-[2px] border border-rule-2 text-ink transition-colors hover:border-ink">
      <svg viewBox="0 0 12 12" className="size-3" fill="currentColor" aria-hidden>
        {children}
      </svg>
    </button>
  )
}

export function Hero() {
  const steps = useMemo(() => script(WEEK), [])
  // at rest the gauge shows the first trade thrown past the line
  const rest = Math.max(0, steps.findIndex((step) => step.kind === 'thrown'))
  const { ref, index, step, playing, toggle, show } = usePlayback(steps, rest)
  const [knock, setKnock] = useState(0)
  const [line, animateLine] = useAnimate<HTMLDivElement>()
  const [frame, width] = useWidth<HTMLDivElement>()
  const landing = useRef<HTMLLIElement>(null)

  const locked = step.lockedUntil > 0
  const canvas = useGaugeCanvas({ limit: WEEK.limit, lost: step.lost, risk: step.risk, ghost: 0, queued: null, refused: false, floor: 0, locked, knock }, 'hero', 0.3)
  const room = Math.max(0, WEEK.limit - step.lost - step.risk)
  const next = steps[(index + 1) % steps.length]
  const pick = (fill: number) => show(steps.findIndex((other) => other.fill === fill))
  const summary = `Lost ${usdNumber(step.lost)}, at risk ${usdNumber(step.risk)}, room ${usdNumber(room)} of a limit of ${dollars(WEEK.limit)} in seven days. ${step.line}`
  const marker = step.tone === 'refused' ? 'bg-signal' : step.tone === 'wait' ? 'bg-wait' : 'bg-ink'

  const impact = () => {
    setKnock((count) => count + 1)
    void animateLine(line.current, { x: [0, 9, -3, 1, 0] }, { duration: 0.5, ease: 'easeOut' })
    void animateLine('[data-flash]', { opacity: [0.55, 0] }, { duration: 0.7, ease: 'easeOut' })
  }

  const lockClock = step.lockedUntil > 0 && (
    <motion.div key="lock" className="origin-left" {...arrive(-22)}>
      <LockClock until={step.lockedUntil} from={step.time} to={next.time > step.time ? next.time : step.time} hold={step.hold} running={playing} />
    </motion.div>
  )

  return (
    <section className="hero relative overflow-x-clip border-b border-rule">
      <div className="hero-grid">
        <motion.div
          ref={line}
          className="hatch-out relative col-start-2 row-span-2 row-start-1 w-[calc(var(--beyond)+50vw)] origin-top border-l-2 border-signal"
          initial={{ scaleY: 0 }}
          animate={{ scaleY: 1 }}
          transition={{ duration: 0.7, ease: BRAKE }}
          aria-hidden
        >
          <span data-flash className="absolute inset-0 bg-signal-wash opacity-0" />
        </motion.div>

        <div className="col-start-1 row-start-1 pb-[clamp(1.5rem,3.4vh,2.25rem)] pr-4 pt-[clamp(1.25rem,3.5vh,2.25rem)] lg:pr-12">
          <p className="flex items-start gap-2.5 text-[0.9375rem] leading-snug text-ink-2">
            <span className="mt-[0.3125rem] size-2.5 shrink-0 bg-wait" aria-hidden />
            <span>
              Nothing here runs on mainnet yet.{' '}
              <Link to="/#proof" className="text-ink underline decoration-rule-2 underline-offset-4 hover:decoration-ink">
                What is proven and what is not
              </Link>
            </span>
          </p>
          <h1 className="display mt-[clamp(1rem,2.4vh,1.5rem)] max-w-[21ch] overflow-hidden pb-[0.08em] text-[clamp(2.5rem,min(6vw,8.7vh),6.25rem)]">
            <motion.span className="block" initial={{ y: '104%' }} animate={{ y: 0 }} transition={{ duration: 0.65, ease: BRAKE, delay: 0.05 }}>
              An account on Phoenix that cannot lose more than its weekly limit.
            </motion.span>
          </h1>
          <div className="mt-[clamp(1.25rem,2.6vh,1.75rem)] flex flex-col gap-x-12 gap-y-6 xl:flex-row xl:items-end xl:justify-between">
            <div className="max-w-[41rem]">
              <p className="text-[clamp(1.25rem,1.7vw,1.5rem)] font-medium leading-tight">Set it for yourself, or fund it for someone else.</p>
              <p className="mt-2.5 text-ink-2">
                A program holds the money and is the only thing that can trade or withdraw on the account. It moves into Phoenix only what is left of the limit, so the
                exchange cannot take what is not there.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              <Link
                to="/#try"
                className="relative inline-flex h-12 items-center rounded-[2px] bg-ink pl-6 pr-[1.875rem] font-medium text-ground transition-transform duration-100 ease-out hover:bg-black active:scale-x-[0.975]"
              >
                Try it on your own history
                <span className="absolute inset-y-0 right-0 w-[5px] rounded-r-[2px] bg-signal" aria-hidden />
              </Link>
              <Link to="/#rules" className="inline-flex h-12 items-center rounded-[2px] border border-ink px-6 font-medium transition-colors duration-100 hover:bg-ink hover:text-ground">
                How it works
              </Link>
            </div>
          </div>
        </div>

        <div className="col-start-2 row-span-2 row-start-1 hidden flex-col gap-5 pb-8 pl-7 pr-(--gutter) pt-[clamp(1.25rem,3.5vh,2.25rem)] lg:flex">
          <div>
            <p className="label">The limit</p>
            <p className="num mt-2 text-[clamp(2.5rem,4.2vw,3.75rem)] leading-none text-signal-ink">{dollars(WEEK.limit)}</p>
            <p className="mt-2 text-balance text-[0.9375rem] leading-snug text-ink-2">of the money put in, in any seven days. Losses, fees and funding count. Winnings never raise it.</p>
          </div>
          <Refused shown={step.refusals} landing={landing} />
          <AnimatePresence initial={false}>{lockClock}</AnimatePresence>
        </div>

        <div
          ref={ref}
          className="col-start-1 row-start-2 -ml-(--gutter) mb-[clamp(1.5rem,3.5vh,2.5rem)] grid grid-cols-[minmax(0,1fr)] border-y border-rule bg-plate pb-5 pl-(--gutter) xl:grid-cols-[auto_minmax(0,1fr)]"
          role="group"
          aria-label="A real week played through the gauge"
        >
          <dl className="order-1 flex flex-wrap gap-x-[clamp(1.25rem,3vw,3rem)] gap-y-4 pb-1 pr-4 pt-4">
            <Reading kind="lost" label="Lost" value={usdNumber(step.lost)} />
            <Reading kind="risk" label="At risk" value={usdNumber(step.risk)} />
            <Reading kind="room" label="Room" value={usdNumber(room)} />
            <Reading kind="limit" label="Limit, 7 days" value={usdNumber(WEEK.limit)} />
          </dl>

          <div className="order-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pr-4 pt-5 xl:col-start-2 xl:row-start-1 xl:justify-end xl:self-end xl:pb-1 xl:pt-4 lg:pr-12">
            <p className="text-[0.9375rem] text-ink-2">
              A real week: wallet <Address value={WEEK.wallet} name="Wallet" />, {utcSpan(WEEK.start, WEEK.start + 6 * DAY)}
            </p>
            <div className="flex items-center gap-1.5">
              <Control label="Previous step" onClick={() => show(index - 1)}>
                <path d="M2 1.5h1.8v9H2zM10.5 1.5v9L4.5 6z" />
              </Control>
              <Control label={playing ? 'Pause' : 'Play'} onClick={toggle}>
                {playing ? <path d="M2.5 1.5h2.5v9H2.5zM7 1.5h2.5v9H7z" /> : <path d="M3 1.5v9l7-4.5z" />}
              </Control>
              <Control label="Next step" onClick={() => show(index + 1)}>
                <path d="M8.2 1.5H10v9H8.2zM1.5 1.5v9l6-4.5z" />
              </Control>
            </div>
          </div>

          <div ref={frame} className="relative z-10 order-2 xl:col-span-2 xl:row-start-2" style={{ marginRight: -(EDGE + 1) }}>
            <canvas ref={canvas} className="block w-full" role="img" aria-label={summary} />
            <div className="absolute left-0" style={{ top: REACH.hero, height: trackHeight('hero', width), width: Math.max(0, width - EDGE) }}>
              <Feed step={step} index={index} limit={WEEK.limit} span={Math.max(0, width - EDGE)} onImpact={impact} landing={landing} />
            </div>
          </div>

          <div className="order-3 flex min-h-[6.5rem] flex-wrap content-start items-baseline gap-x-3 gap-y-1 pr-4 pt-1.5 sm:min-h-[3.25rem] sm:flex-nowrap xl:col-span-2 xl:row-start-3 lg:pr-12">
            <span className={`size-2.5 shrink-0 transition-colors duration-150 ${marker}`} aria-hidden />
            <p className="num shrink-0 text-[0.8125rem] text-ink-3 max-sm:basis-[calc(100%-1.5rem)]">
              {utcWeekday(step.time)}, {utcClock(step.time)}
            </p>
            <AnimatePresence mode="wait" initial={false}>
              <motion.p key={index} className={`max-w-[47rem] origin-left leading-snug ${step.tone === 'refused' ? 'text-signal-ink' : ''}`} {...arrive(-14)}>
                {step.line}
              </motion.p>
            </AnimatePresence>
          </div>

          <div className="order-4 pr-4 pt-2 xl:col-span-2 xl:row-start-4 lg:pr-12">
            <WeekStrip week={WEEK} step={step} onPick={pick} />
          </div>

          <div className="order-6 flex flex-col gap-4 pr-4 pt-7 lg:hidden">
            <AnimatePresence initial={false}>{lockClock}</AnimatePresence>
            <Refused shown={step.refusals} />
          </div>

          <p className="order-7 max-w-[62rem] pr-4 pt-5 text-[0.8125rem] leading-relaxed text-ink-3 xl:col-span-2 xl:row-start-5 lg:pr-12">
            This is {SUBJECT.venueName} history, read from the venue's public record on {utcDayMonth(Date.parse(WEEK.readAt) / 1_000)} and run through Brake's own replay
            engine. {ON_ACCOUNT && 'At risk is the money held on the exchange. '}This week was picked because it shows all three behaviours: money that fits, money and
            orders refused, and a lock. Over the whole history {WEEK.whole.won} of the {WEEK.whole.refused} refused orders would have won, so a result under a limit is
            partly luck of the path. The limit caps what can be lost in a week. It does not make a trader profitable. Times are UTC.
          </p>
        </div>
      </div>
    </section>
  )
}
