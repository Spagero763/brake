import { useState } from 'react'
import { accountCall, useLocalCopy } from '@/chain/local'
import { count } from '@/lib/format'
import { LinkButton } from '@/ui/Button'
import { Examples } from './Ask'
import { Day } from './Day'
import { DAY, type Outcome } from './protocol'
import { RefusedList } from './RefusedList'
import { Strip } from './Strip'
import { Unknown } from './Unknown'
import { Comparison, Headline } from './Verdict'

/** The day the strip opens on: the one that refused the most, or failing that the last. */
function busiest({ days }: Outcome): number {
  let best = days.count - 1
  let most = 0
  for (let day = 0; day < days.count; day++) {
    const refused = days.byLimit[day] + days.byLock[day] + days.byLeverage[day]
    if (refused > most) {
      most = refused
      best = day
    }
  }
  return best
}

interface ResultProps {
  outcome: Outcome
  /** A day named in the address bar, as unix seconds, if it is in the history. */
  day: number | null
  onDay(day: number): void
  search(wallet: string): string
  /** The same wallet on the other venue, as an address-bar query. */
  other: string
}

export function Result({ outcome, day, onDay, search, other }: ResultProps) {
  const { days } = outcome
  const [hovered, setHovered] = useState<number | null>(null)
  const away = useLocalCopy() === 'down'
  const [jump, setJump] = useState<{ time: number; nonce: number } | null>(null)
  const asked = day === null ? -1 : Math.floor((day - days.start) / DAY)
  const pinned = asked >= 0 && asked < days.count ? asked : busiest(outcome)
  const pointed = hovered !== null && hovered < days.count ? hovered : null

  return (
    <>
      <section className="rule mt-[clamp(2rem,5vw,4rem)] pt-[clamp(2rem,5vw,4rem)]" aria-live="polite">
        <Headline outcome={outcome} other={other} />
        <div className="cols mt-[clamp(2.5rem,5vw,4.5rem)] gap-y-16">
          <div className="col-span-12 lg:col-span-7">
            <Comparison outcome={outcome} />
          </div>
          <div className="col-span-12 lg:col-span-4 lg:col-start-9">
            <Unknown outcome={outcome} />
          </div>
        </div>
      </section>

      <section className="mt-[clamp(3.5rem,7vw,6.5rem)]" aria-labelledby="strip">
        <div className="rule flex items-baseline justify-between py-5">
          <h2 id="strip" className="label">
            Day by day
          </h2>
          <span className="label">{count(days.count)} days</span>
        </div>
        <Strip outcome={outcome} pinned={pinned} hovered={pointed} onHover={setHovered} onPin={(next) => onDay(days.start + next * DAY)} />
        <div className="mt-[clamp(2rem,4vw,3.5rem)]">
          <Day outcome={outcome} day={pointed ?? pinned} held={pointed === null || pointed === pinned} onShowRefused={(time) => setJump({ time, nonce: Date.now() })} />
        </div>
      </section>

      <section className="mt-[clamp(3.5rem,7vw,6.5rem)]" aria-labelledby="refused">
        <div className="rule py-5">
          <h2 id="refused" className="label">
            What was refused
          </h2>
        </div>
        <RefusedList key={`${outcome.wallet} ${outcome.rules.weeklyLoss} ${outcome.rules.maxLeverage}`} outcome={outcome} jump={jump} />
      </section>

      <section className="mt-[clamp(3.5rem,7vw,6.5rem)]">
        <Examples current={outcome.wallet} search={search} />
      </section>

      <section className="rule mt-[clamp(3.5rem,7vw,6.5rem)] pb-4 pt-[clamp(3.5rem,9vw,8rem)]" aria-labelledby="open">
        <h2 id="open" className="display max-w-[13ch] text-[clamp(2.75rem,8.6vw,9rem)]">
          The account makes you choose first.
        </h2>
        <div className="cols mt-[clamp(2rem,5vw,4rem)] gap-y-8">
          <p className="col-span-12 max-w-[30rem] leading-relaxed text-ink-2 md:col-span-7">
            Here the limit was picked after the trades. In the account you set it before them, the program that holds the money enforces it, and loosening it takes 72
            hours.{away && ' The account runs on a local copy of the chain. Its page says how to start one.'}
          </p>
          <div className="col-span-12 flex flex-wrap items-start gap-3 md:col-span-5 md:justify-end">
            <LinkButton to="/account">{accountCall(away)}</LinkButton>
            <LinkButton to="/" look="line">
              Read the three rules
            </LinkButton>
          </div>
        </div>
      </section>
    </>
  )
}
