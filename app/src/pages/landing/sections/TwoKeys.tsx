import { Section } from '@/ui/Section'
import { Gate } from '../keys/Gate'
import { Split } from '../keys/Split'

export function TwoKeys() {
  return (
    <Section
      id="keys"
      title="Set it for yourself, or fund it for someone else"
      intro="A funded account has two keys. The funder puts the money in and sets the rules. The trader trades it on Phoenix and is owed a share of what that trading brings home. Every request from either key goes through the program, and the program is the only thing the Phoenix account answers to."
    >
      <Gate />

      <div className="cols mt-[clamp(2.5rem,6vh,4rem)] gap-y-6 border-t border-rule pt-[clamp(2rem,5vh,3.5rem)]">
        <div className="col-span-12 lg:col-span-4">
          <h3 className="display text-[clamp(1.75rem,2.6vw,2.5rem)]">The trader&apos;s share cannot be held back</h3>
          <div className="mt-4 flex max-w-[30rem] flex-col gap-3 text-ink-2">
            <p>
              The share is reckoned on cash, on Phoenix trading only. When money comes home from the exchange and the vault has got back more than it ever had before, the program sets
              the trader&apos;s share of that rise aside as owed. Money still on the exchange counts as nothing.
            </p>
            <p>No instruction can take the vault below what is owed, and either key can send the claim that pays it to the trader key.</p>
            <p>
              Raising the share is instant. Lowering it is refused while the vault has anything on the exchange. Replacing the trader is refused until nothing is there and nothing
              is owed.
            </p>
            <p>The share and the gain shown are examples you can move.</p>
          </div>
        </div>
        <div className="col-span-12 lg:col-span-8">
          <Split />
        </div>
      </div>

      <div className="mt-[clamp(2rem,5vh,3rem)] grid gap-x-[clamp(1.5rem,4vw,4rem)] gap-y-4 border-t border-rule pt-6 text-ink-2 md:grid-cols-2">
        <p>
          <span className="font-medium text-ink">For yourself.</span> Name no second key, or keep both yourself. The limit, the lock and the 72 hour wait are the same, and they bind you
          because the program holds the money.
        </p>
        <p>
          <span className="font-medium text-ink">What this does not do.</span> It binds the account, not the person. A second wallet, opened somewhere else, is outside all of it.
        </p>
      </div>
    </Section>
  )
}
