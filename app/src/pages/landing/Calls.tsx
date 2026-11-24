import { LinkButton } from '@/ui/Button'

export function Calls() {
  return (
    <section className="page" aria-labelledby="calls">
      <div className="rule pb-4 pt-[clamp(3.5rem,9vw,8rem)]">
        <h2 id="calls" className="display max-w-[12ch] text-[clamp(2.75rem,8.6vw,9rem)]">
          Set the limit before the trade.
        </h2>
        <div className="cols mt-[clamp(2rem,5vw,4rem)] gap-y-10">
          <div className="col-span-12 md:col-span-6">
            <p className="max-w-[26rem] leading-relaxed text-bone-2">Pick a number you can lose in a week and a leverage cap. The program keeps them when you would not.</p>
            <LinkButton to="/account" className="mt-6">
              Open the account
            </LinkButton>
          </div>
          <div className="col-span-12 md:col-span-6">
            <p className="max-w-[26rem] leading-relaxed text-bone-2">Or run a wallet's past trades through the three rules and see where they would have stopped it.</p>
            <LinkButton to="/replay" look="line" className="mt-6">
              Replay a wallet's history
            </LinkButton>
          </div>
        </div>
      </div>
    </section>
  )
}
