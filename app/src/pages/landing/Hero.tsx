import { AnimatePresence, motion } from 'motion/react'
import { arrive } from '@/lib/motion'
import { reason } from '@/lib/reasons'
import { LinkButton } from '@/ui/Button'
import { Gauge } from '@/ui/Gauge'
import { useBeats, type Beat } from './useBeats'

const LIMIT = 500

interface Moment extends Beat {
  lost: number
  risk: number
  ghost: number
  line: string
  refused?: string
}

const OVER = reason('OverLimit')

const SCRIPT: Moment[] = [
  { hold: 2.4, lost: 60, risk: 0, ghost: 0, line: 'The limit is $500 in any seven days. $60 of it is already lost.' },
  { hold: 2, lost: 60, risk: 0, ghost: 180, line: 'A long is considered. It would put $180 at risk.' },
  { hold: 2.6, lost: 60, risk: 180, ghost: 0, line: 'It fits, so it opens. At risk and lost count together.' },
  { hold: 2.8, lost: 240, risk: 0, ghost: 0, line: 'Liquidated. The $180 is lost and the account locks for a day.' },
  { hold: 4.6, lost: 240, risk: 0, ghost: 420, line: 'A day later a trade asks for $420. There is $260 of room.', refused: '$420.00 asked, $260.00 of room' },
  { hold: 1.8, lost: 240, risk: 0, ghost: 0, line: 'Nothing moved.' },
  { hold: 2.6, lost: 240, risk: 120, ghost: 0, line: 'A smaller one fits.' },
  { hold: 2.8, lost: 240, risk: 0, ghost: 0, line: 'Closed in profit. Winnings never raise the limit.' },
  { hold: 2.6, lost: 60, risk: 0, ghost: 0, line: 'Seven days on, the old loss ages out and its room comes back.' },
]

const CLAMP = 4

export function Hero() {
  const [ref, moment, index] = useBeats(SCRIPT, CLAMP)

  return (
    <section className="page flex min-h-[calc(100svh-4rem)] flex-col justify-between gap-12 pb-10 pt-[clamp(1.5rem,5vh,4rem)]">
      <div>
        <h1 className="display max-w-[18ch] text-[clamp(2.5rem,6.5vw,6.75rem)]">A trading account that cannot lose more than the limit you set.</h1>
        <div className="cols mt-[clamp(1.75rem,4vh,3rem)] items-end gap-y-8">
          <p className="col-span-12 max-w-[34rem] text-[clamp(1rem,1.25vw,1.1875rem)] leading-relaxed text-bone-2 md:col-span-7">
            Three rules, enforced by the program that holds the money. It places your trades on Jupiter Perps and on the pm-AMM prediction market, and it
            refuses the ones that break them.
          </p>
          <div className="col-span-12 flex flex-wrap gap-3 md:col-span-5 md:justify-end">
            <LinkButton to="/account">Open the account</LinkButton>
            <LinkButton to="/replay" look="line">
              Replay a wallet
            </LinkButton>
          </div>
        </div>
      </div>

      <div ref={ref}>
        <Gauge
          size="hero"
          limit={LIMIT}
          lost={moment.lost}
          risk={moment.risk}
          ghost={moment.ghost}
          refusal={moment.refused ? { ...OVER, detail: moment.refused } : null}
          note={
            <div className="flex items-start gap-4">
              <span className="num pt-0.5 text-xs text-bone-3">
                {String(index + 1).padStart(2, '0')}/{String(SCRIPT.length).padStart(2, '0')}
              </span>
              <AnimatePresence mode="wait" initial={false}>
                <motion.p key={index} className="max-w-[30rem] origin-left text-[0.9375rem] leading-snug text-bone" {...arrive(-14)}>
                  {moment.line}
                </motion.p>
              </AnimatePresence>
            </div>
          }
        />
      </div>
    </section>
  )
}
