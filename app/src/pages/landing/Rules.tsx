import { AnimatePresence, motion } from 'motion/react'
import type { ReactNode } from 'react'
import { clock, usdNumber } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { reason } from '@/lib/reasons'
import { Gauge } from '@/ui/Gauge'
import { Ring } from '@/ui/Ring'
import { Roll } from '@/ui/Roll'
import { Tape } from '@/ui/Tape'
import { useBeats, type Beat } from './useBeats'

function Caption({ id, children }: { id: number; children: ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.p key={id} className="origin-left text-[0.9375rem] leading-snug text-bone" {...arrive(-14)}>
        {children}
      </motion.p>
    </AnimatePresence>
  )
}

interface Week extends Beat {
  lost: number
  risk: number
  ghost: number
  line: string
}

const WEEK: Week[] = [
  { hold: 2.2, lost: 20, risk: 0, ghost: 0, line: '$20 was lost earlier this week.' },
  { hold: 2.6, lost: 20, risk: 50, ghost: 0, line: 'A position holds $50 at risk. Together they use $70 of the $100.' },
  { hold: 2.8, lost: 20, risk: 0, ghost: 0, line: 'It closes $35 up. The room comes back; the limit stays at $100.' },
  { hold: 4.2, lost: 20, risk: 0, ghost: 95, line: 'A trade asks for $95 against $80 of room.' },
  { hold: 1.6, lost: 20, risk: 0, ghost: 0, line: 'Refused. Nothing moved.' },
]

const OVER = { ...reason('OverLimit'), detail: '$95.00 asked, $80.00 of room' }

function LimitMini() {
  const [ref, beat, index] = useBeats(WEEK, 3)
  return (
    <div ref={ref}>
      <Gauge limit={100} lost={beat.lost} risk={beat.risk} ghost={beat.ghost} refusal={beat.ghost > 80 ? OVER : null} note={<Caption id={index}>{beat.line}</Caption>} />
    </div>
  )
}

interface Hour extends Beat {
  left: number
}

const OPEN_AGAIN = 3.4

// a day of lock played in nine seconds, an hour at a time, then the account open again
const DAY: Hour[] = [...Array.from({ length: 24 }, (_, i) => ({ hold: 0.38, left: 24 - i })), { hold: OPEN_AGAIN, left: 0 }]

const LOCKED = reason('Locked')

function Verdict({ action, refused }: { action: string; refused: boolean }) {
  return (
    <div className="rule flex items-baseline justify-between gap-6 py-3">
      <span className="text-[0.9375rem]">{action}</span>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={String(refused)} className={`label origin-right text-right ${refused ? '!text-signal' : '!text-bone'}`} {...arrive(12)}>
          {refused ? 'Refused: locked' : 'Goes through'}
        </motion.span>
      </AnimatePresence>
    </div>
  )
}

function LockMini() {
  const [ref, beat] = useBeats(DAY, 6)
  const locked = beat.left > 0
  return (
    <div ref={ref} className="flex flex-col gap-8 sm:flex-row sm:items-center sm:gap-12">
      <Ring left={beat.left / 24} className="w-44 shrink-0">
        <span className="label">{locked ? 'Locked' : 'Open'}</span>
        <Roll className="num text-xl" value={clock(beat.left * 3_600)} />
      </Ring>
      <div className="min-w-0 flex-1">
        <Verdict action="Open a new trade" refused={locked} />
        <Verdict action="Close a position" refused={false} />
        <p className="rule pt-3 text-sm text-bone-2 first-letter:uppercase">{locked ? `${LOCKED.message}.` : 'The day is over. New trades are judged against the limit again.'}</p>
        <p className={`num mt-1.5 text-[0.6875rem] text-bone-3 ${locked ? '' : 'invisible'}`}>
          Brake / {LOCKED.name} {LOCKED.code}
        </p>
      </div>
    </div>
  )
}

interface Change extends Beat {
  limit: number
  queued: number | null
  /** Hours of the wait still to run. */
  wait: number
  line: string
}

const CHANGES: Change[] = [
  { hold: 2.2, limit: 100, queued: null, wait: 0, line: 'The limit is $100.' },
  { hold: 3, limit: 60, queued: null, wait: 0, line: 'Tightened to $60. In force in the same transaction.' },
  { hold: 1.8, limit: 60, queued: 100, wait: 72, line: 'Asked to loosen it back to $100. The wait begins.' },
  { hold: 1.1, limit: 60, queued: 100, wait: 48, line: 'Two days to go. The limit is still $60.' },
  { hold: 1.1, limit: 60, queued: 100, wait: 24, line: 'One day to go. The limit is still $60.' },
  { hold: 0.9, limit: 60, queued: 100, wait: 0, line: 'The wait is over.' },
  { hold: 2.6, limit: 100, queued: null, wait: 0, line: 'The limit is $100 again, three days after it was asked for.' },
]

function DelayMini() {
  const [ref, beat, index] = useBeats(CHANGES, 3)
  return (
    <div ref={ref}>
      <div className="mb-3 flex items-baseline justify-between">
        <span className="label">Weekly limit</span>
        <Roll className="num text-xl text-signal" value={usdNumber(beat.limit)} />
      </div>
      <Gauge size="mini" legend={false} scale={100} limit={beat.limit} lost={25} risk={0} queued={beat.queued} />
      <div className={`transition-opacity duration-150 ${beat.queued ? 'opacity-100' : 'opacity-25'}`}>
        <Tape left={beat.wait / 72}>
          <span className="num text-xs text-bone">{beat.queued ? `${usdNumber(beat.queued)} in ${beat.wait}h` : 'Nothing queued'}</span>
        </Tape>
      </div>
      <div className="mt-5 min-h-[2.75rem]">
        <Caption id={index}>{beat.line}</Caption>
      </div>
    </div>
  )
}

const RULES = [
  {
    number: '01',
    title: 'The most it can lose in any seven days is your number.',
    body: 'Money at risk and money already lost count together. Winnings never raise the ceiling.',
    mini: <LimitMini />,
  },
  {
    number: '02',
    title: 'After a liquidation it locks new trades for 24 hours.',
    body: 'Closing is never blocked, so you can always get out. The lock can be made longer, never shorter.',
    mini: <LockMini />,
  },
  {
    number: '03',
    title: 'Tightening a rule is instant. Loosening one takes 72 hours.',
    body: 'You can always make it stricter on the spot. Making it looser has to survive three days of second thoughts.',
    mini: <DelayMini />,
  },
]

export function Rules() {
  return (
    <section className="page" aria-labelledby="rules">
      <div className="rule flex items-baseline justify-between py-5">
        <h2 id="rules" className="label">
          The three rules
        </h2>
        <span className="label">Enforced on chain</span>
      </div>
      {RULES.map((rule) => (
        <article key={rule.number} className="cols rule items-start gap-y-10 py-[clamp(3rem,7vw,6.5rem)]">
          <div className="col-span-12 lg:col-span-5">
            <span className="num text-sm text-bone-3">{rule.number}</span>
            <h3 className="display mt-4 text-[clamp(1.875rem,3.3vw,3.25rem)] !leading-[0.98] tracking-[-0.035em]">{rule.title}</h3>
            <p className="mt-5 max-w-[26rem] leading-relaxed text-bone-2">{rule.body}</p>
          </div>
          <div className="col-span-12 lg:col-span-6 lg:col-start-7 lg:pt-9">{rule.mini}</div>
        </article>
      ))}
    </section>
  )
}
