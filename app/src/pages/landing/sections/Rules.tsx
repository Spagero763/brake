import { Section } from '@/ui/Section'
import { LimitDemo } from '../rules/LimitDemo'
import { LockDemo } from '../rules/LockDemo'
import { LoosenDemo } from '../rules/LoosenDemo'
import { Rule } from '../rules/parts'

export function Rules() {
  return (
    <Section
      id="rules"
      title="Three rules, set before the trade"
      intro="The program that holds the money checks them on every order. Each one is here to try. The figures in these three are examples, not anyone's account."
    >
      <ol>
        <Rule count={1} title="A weekly loss limit" demo={<LimitDemo />}>
          <p>It cannot lose more than the limit of the money put in, in any seven days. Money already lost and money at risk count together, and a trade is let through only if it fits in what is left.</p>
          <p>Losses, fees and funding count. Winnings never raise the limit. Gains still on the exchange can be given back by positions that were already open; they can never open a new one.</p>
        </Rule>
        <Rule count={2} title="Tightening is instant. Loosening waits 72 hours." demo={<LoosenDemo />}>
          <p>A tighter limit applies in the same transaction. A looser one is only queued, and takes force 72 hours later.</p>
          <p>Asking again starts the 72 hours over. Tightening drops whatever was queued.</p>
        </Rule>
        <Rule count={3} title="After a liquidation, a 24 hour lock" demo={<LockDemo />}>
          <p>When a position is liquidated, anything that adds risk is refused for 24 hours.</p>
          <p>Closing is never blocked. The lock can be made longer and cannot be made shorter.</p>
          <p>On Phoenix the exchange returns what is left of the margin, but the program cannot see why a position vanished. So it books everything it had there as lost for the week and locks. What is left still comes back to the vault.</p>
        </Rule>
      </ol>
      <p className="mt-2 max-w-[44rem] border-t border-rule pt-6 text-ink-2">
        Phoenix is where the account trades, with at most four positions open at once. Brake began on Jupiter Perps and a prediction-market AMM, and still supports both under the same limit.
      </p>
    </Section>
  )
}
