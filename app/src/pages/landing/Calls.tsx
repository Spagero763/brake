import { accountCall, useLocalCopy } from '@/chain/local'
import { LinkButton } from '@/ui/Button'

export function Calls() {
  // with no local copy to open an account on, the replay leads: it needs nothing running
  const away = useLocalCopy() === 'down'
  const account = (
    <div key="account" className="col-span-12 md:col-span-6">
      <p className="max-w-[26rem] leading-relaxed text-bone-2">
        {away
          ? 'The account itself runs on a local copy of the chain, started from the repository. Its page says how.'
          : 'Pick a number you can lose in a week and a leverage cap. The program keeps them when you would not.'}
      </p>
      <LinkButton to="/account" look={away ? 'line' : 'solid'} className="mt-6">
        {accountCall(away)}
      </LinkButton>
    </div>
  )
  const history = (
    <div key="replay" className="col-span-12 md:col-span-6">
      <p className="max-w-[26rem] leading-relaxed text-bone-2">
        {away
          ? "Run a wallet's past trades through the three rules and see where they would have stopped it. It reads real history and needs nothing installed."
          : "Or run a wallet's past trades through the three rules and see where they would have stopped it."}
      </p>
      <LinkButton to="/replay" look={away ? 'solid' : 'line'} className="mt-6">
        Replay a wallet's history
      </LinkButton>
    </div>
  )

  return (
    <section className="page" aria-labelledby="calls">
      <div className="rule pb-4 pt-[clamp(3.5rem,9vw,8rem)]">
        <h2 id="calls" className="display max-w-[12ch] text-[clamp(2.75rem,8.6vw,9rem)]">
          Set the limit before the trade.
        </h2>
        <div className="cols mt-[clamp(2rem,5vw,4rem)] gap-y-10">{away ? [history, account] : [account, history]}</div>
      </div>
    </section>
  )
}
