import { count } from '@/lib/format'
import type { Outcome } from './protocol'

interface Limit {
  title: string
  body: string
}

function limits({ caveats }: Outcome): Limit[] {
  const { closesWithoutOpen, stillOpen } = caveats
  const list: Limit[] = [
    {
      title: "After Jupiter's fees, and no others.",
      body: 'Every figure is money back less money put in, with all that Jupiter charged taken out. Swap fees and network fees are in neither column.',
    },
    {
      title: 'A refused trade is treated as never made.',
      body: 'The trader might have waited out the day, traded smaller or gone to another venue. The replay models none of that.',
    },
    {
      title: 'After a refused add, the same exit.',
      body: 'What is left of the position is assumed to end when the real one did. With less in it, it could have been liquidated sooner, or not at all.',
    },
    {
      title: 'One wallet in five or six comes out behind.',
      body: 'A limit refuses by size and timing, not by merit, so it turns away winning trades as readily as losing ones. Across 423 measured wallets, 85 did worse under a $50 limit, 71 under $200 and 73 under $1,000.',
    },
    {
      title: 'Tighter is not steadily better.',
      body: 'Which trades get through depends on the path. The same wallet can do better at $200 than at $50 or at $1,000.',
    },
    {
      title: 'You are choosing with hindsight.',
      body: 'You picked this limit after seeing the history. In the account it is set before the trades, and loosening it takes 72 hours.',
    },
    {
      title: 'History before January 2024 may be missing.',
      body:
        closesWithoutOpen > 0
          ? `Jupiter's record may not reach further back, and this one does not: ${count(closesWithoutOpen)} of its closes have no open. See the note under the headline.`
          : "Jupiter's record may not reach further back. Every close in this history has its open, so nothing is missing that the replay can detect.",
    },
  ]
  if (stillOpen > 0) {
    list.push({
      title: stillOpen === 1 ? 'One position is still open.' : `${count(stillOpen)} positions are still open.`,
      body: `What ${stillOpen === 1 ? 'it holds' : 'they hold'} counts as at risk, not as lost or won. Only results that have landed are in the figures.`,
    })
  }
  return list
}

/** What the replay cannot know, set beside its figures. */
export function Unknown({ outcome }: { outcome: Outcome }) {
  return (
    <section aria-labelledby="unknown">
      <h2 id="unknown" className="display text-[clamp(1.875rem,3.3vw,3.25rem)] !leading-[0.98] tracking-[-0.035em]">
        What this cannot know
      </h2>
      <ol className="mt-6">
        {limits(outcome).map((limit, i) => (
          <li key={limit.title} className="rule grid grid-cols-[2.5rem_1fr] gap-y-1.5 py-5">
            <span className="num pt-1 text-xs text-bone-3">{String(i + 1).padStart(2, '0')}</span>
            <h3 className="text-[1.0625rem] font-medium leading-snug">{limit.title}</h3>
            <p className="col-start-2 max-w-[32rem] leading-relaxed text-bone-2">{limit.body}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}
