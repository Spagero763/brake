import { Link } from 'react-router-dom'
import { shortKey } from '@/lib/format'
import { Examples } from './Ask'
import { declineWords } from './decline'
import { VENUE_NAME, type Decline, type Found, type Venue } from './protocol'

interface DeclinedProps {
  wallet: string
  venue: Venue
  decline: Decline
  found: Found
  /** The address of the same question asked of the other venue. */
  other: string
  search(wallet: string): string
}

/** A history the engine read and will not replay. It is an answer, so it is set like one: the reason, what was measured, what to do. */
export function Declined({ wallet, venue, decline, found, other, search }: DeclinedProps) {
  const words = declineWords(decline)
  const elsewhere: Venue = venue === 'phoenix' ? 'jupiter' : 'phoenix'
  return (
    <section className="rule mt-[clamp(2rem,5vw,4rem)] pt-[clamp(2rem,5vw,4rem)]" aria-live="polite">
      <p className="label">
        <span className="num text-ink">{shortKey(wallet)}</span> on {VENUE_NAME[venue]} / read, not replayed
      </p>
      <h1 className="display mt-5 max-w-[17ch] text-[clamp(2.25rem,5.4vw,5.25rem)]">{words.title}</h1>
      <div className="cols mt-[clamp(2rem,4vw,3.5rem)] gap-y-8">
        <div className="col-span-12 lg:col-span-7">
          <div className="border-l-[3px] border-ink bg-plate p-5 sm:p-7">
            <p className="max-w-[36rem] text-[clamp(1.125rem,1.5vw,1.375rem)] leading-snug">{words.reason}</p>
            {words.measured && <p className="mt-4 max-w-[36rem] leading-relaxed text-ink-2">{words.measured}</p>}
          </div>
        </div>
        <div className="col-span-12 flex flex-col gap-4 lg:col-span-4 lg:col-start-9">
          <p className="leading-relaxed text-ink-2">{words.next}</p>
          <p className="leading-relaxed text-ink-2">Nothing went wrong: the history was read in full. The page shows no figures it cannot stand behind.</p>
          {found[elsewhere] && (
            <Link to={{ search: other }} className="flex h-12 items-center justify-center rounded-[2px] border border-ink px-5 font-medium transition-colors hover:bg-ink hover:text-ground">
              See its {VENUE_NAME[elsewhere]} history
            </Link>
          )}
        </div>
      </div>
      <div className="mt-[clamp(3rem,6vw,5.5rem)]">
        <Examples current={wallet} search={search} />
      </div>
    </section>
  )
}
