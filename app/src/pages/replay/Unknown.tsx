import { count, usdNumber } from '@/lib/format'
import type { Caveat, Outcome } from './protocol'

interface Limit {
  title: string
  body: string
}

/** What each of the engine's notes means, with how often it applied and to how much. */
function note({ code, count: times, amount = 0, markets = [] }: Caveat): Limit {
  const n = count(times)
  const one = times === 1
  const money = usdNumber(amount)
  switch (code) {
    case 'refused-never-made':
      return { title: 'A refused order is counted as never made.', body: `${n} here. Whatever the trader would have done instead is not in the replay.` }
    case 'same-exit':
      return { title: 'After a refused add, the same exit.', body: 'What is left of the position is assumed to end when the real one did. With less in it, it could have ended sooner, or not at all.' }
    case 'still-open':
      return { title: one ? 'One position was still open when the history ends.' : `${n} positions were still open when the history ends.`, body: 'What is unrealised is in neither total.' }
    case 'opens-outside-window':
      return { title: one ? 'One position was already open when the history begins.' : `${n} positions were already open when the history begins.`, body: 'Each is entered at its recorded cost on that date.' }
    case 'closes-without-open':
      return { title: one ? 'One close has no open in the history.' : `${n} closes have no open in the history.`, body: 'Their results are taken as they land.' }
    case 'collateral-rebuilt':
      return {
        title: 'The cash behind each order is rebuilt.',
        body: `Phoenix keeps margin on the account and not on the position, so the cash behind each of the ${n} opening orders is rebuilt from deposits, withdrawals, transfers and results.`,
      }
    case 'collateral-off-record':
      return { title: one ? 'One order rests on value the record does not show.' : `${n} orders rest on value the record does not show.`, body: 'The replay judges them at the highest leverage the venue allows.' }
    case 'collateral-unexplained':
      return { title: `${money} of rebuilt cash was not there.`, body: 'It was missing when the venue next stated the balance, and both results leave it out.' }
    case 'close-calls':
      return { title: one ? 'One order was a close call.' : `${n} orders were close calls.`, body: 'They were let through or refused by less than one percent of the limit, and a small error in the rebuilt cash would change them.' }
    case 'deposits-kept-out':
      return { title: `The limit kept ${money} out of the venue.`, body: `Across ${n} deposits.` }
    case 'thinner-than-real':
      return {
        title: 'The replayed positions ran with less behind them.',
        body: `${n} times money the trader added stayed out while the replay held positions, so they ran with less behind them than his did and are still closed where his were.`,
      }
    case 'losses-capped':
      return {
        title: one ? 'One loss was larger than the cash inside.' : `${n} losses were larger than the cash inside.`,
        body: `The replay stops such a loss there, closes the account out and starts the lock, ${money} short of the real loss.`,
      }
    case 'winnings-given-back':
      return {
        title: 'Gains still on the exchange can be given back.',
        body: `Positions that were already open gave back ${money} of earlier gains here, ${n} times. Those gains never opened a new position.`,
      }
    case 'excess-moved-out':
      return { title: 'Cash above the limit left the venue.', body: `It left as it landed, ${money} over the history.` }
    case 'liquidation-writes-off':
      return {
        title: 'A liquidation writes off everything that was inside.',
        body: `The program cannot see why a position vanished, so it books all it had on the venue as lost for the week and locks: ${n} times here, ${money} in all. What was left of the margin still comes back to the vault.`,
      }
    case 'position-slots':
      return { title: one ? 'One order found every slot taken.' : `${n} orders found every slot taken.`, body: 'The account holds at most four positions at once on Phoenix, and these would have been a fifth.' }
    case 'builder-fees-not-included':
      return {
        title: 'Fees are understated where a wallet app was used.',
        body: `${n} fills were funded in the slot they opened in, the mark of a wallet app that charges its own fee on top, and that fee is in neither result.`,
      }
    case 'funding-by-day':
      return { title: 'Funding is applied by day.', body: 'Across the whole account, not by the hour to the position that paid it.' }
    case 'funding-missing':
      return { title: 'Funding payments are not in these figures.', body: 'The venue did not give them for this wallet.' }
    case 'maker-fills':
      return { title: one ? 'One fill came from a resting order.' : `${n} fills came from resting orders.`, body: 'The account does not place those, and they are replayed as if taken at the same price.' }
    case 'liquidity-provider-markets':
      return { title: 'On some markets this wallet made the market.', body: `On ${markets.join(', ')} it rested orders for others to hit, so its results there are a market maker's.` }
    case 'partial-liquidations':
      return { title: one ? 'One liquidation closed part of a position.' : `${n} liquidations closed part of a position.`, body: 'They left the rest open, and each one starts the lock.' }
    case 'forced-reductions':
      return { title: one ? 'One fill was closed by the venue against a counterparty.' : `${n} fills were closed by the venue against a counterparty.`, body: 'The replay treats them as ordinary closes.' }
  }
}

function phoenixLimits(outcome: Outcome): Limit[] {
  const refused = outcome.refused.length
  return [
    {
      title: 'A limit caps the loss. It does not pick winners.',
      body: `Of the ${count(refused)} orders refused here, ${count(outcome.refusedWon)} went on to win in the real account and ${count(outcome.refusedLost)} to lose. So the result under a limit is partly luck of the path. The claim is only that the limit caps how much can be lost in a week.`,
    },
    { title: 'After the exchange fee and funding.', body: 'Every figure is after the exchange fee and funding, and before network fees.' },
    {
      title: 'A liquidation on Phoenix is not a wipe-out.',
      body: 'It closes the position at market and leaves what remains, so a liquidated account is locked, not emptied.',
    },
    {
      title: 'You are choosing with hindsight.',
      body: 'You pick the limit after seeing the history. In the account it is set beforehand and takes 72 hours to loosen.',
    },
    ...outcome.notes.map(note),
  ]
}

function limits(outcome: Outcome): Limit[] {
  if (outcome.venue === 'phoenix') return phoenixLimits(outcome)
  const { closesWithoutOpen, stillOpen } = outcome.caveats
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
            <span className="num pt-1 text-xs text-ink-3">{String(i + 1).padStart(2, '0')}</span>
            <h3 className="text-[1.0625rem] font-medium leading-snug">{limit.title}</h3>
            <p className="col-start-2 max-w-[32rem] leading-relaxed text-ink-2">{limit.body}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}
