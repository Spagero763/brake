import type { Cluster } from '@/chain/cluster'
import { LinkButton } from '@/ui/Button'

/** The chosen chain does not carry the program, so there is no account to open on it. */
export function Absent({ cluster, markets }: { cluster: Cluster; markets: boolean }) {
  const local = cluster.id === 'local'
  return (
    <div className="cols gap-y-12 py-[clamp(2.5rem,7vw,6rem)]">
      <div className="col-span-12 lg:col-span-7">
        <h1 className="display max-w-[12ch] text-[clamp(2.75rem,7.4vw,7.5rem)]">{local ? 'The program is not on this chain.' : 'The account runs on a local copy.'}</h1>
        <p className="mt-6 max-w-[32rem] leading-relaxed text-bone-2">
          {local
            ? 'This local chain was started without Brake. Start it again with pnpm validator, which loads the program.'
            : `Brake is not deployed on ${cluster.name}, and Jupiter Perps runs on mainnet only. An account opens once the local copy is running and Local is chosen above.`}
          {markets && ` The markets below are read from ${cluster.name} as they stand.`}
        </p>
      </div>
      <div className="col-span-12 self-end lg:col-span-4 lg:col-start-9">
        <div className="rule py-5">
          <span className="label">Nothing to install</span>
          <p className="mt-2 text-[0.9375rem] leading-snug text-bone-2">The replay runs a real wallet's Jupiter Perps history through the same rules, in this browser.</p>
          <LinkButton to="/replay" className="mt-4 w-full">
            Replay a wallet's history
          </LinkButton>
        </div>
      </div>
    </div>
  )
}
