import { useCluster } from '@/chain/cluster'

/** Any chain but the local one: why the Phoenix desk is not on it. */
export function Elsewhere() {
  const { cluster } = useCluster()
  return (
    <div className="max-w-[40rem]">
      <h2 className="head">The Phoenix desk runs on the local chain only, for now.</h2>
      <p className="mt-3 leading-relaxed text-ink-2">
        Phoenix opens every new account frozen, and only a key Phoenix holds can activate it. That happens on mainnet, through Phoenix's own onboarding. {cluster.name}{' '}
        has no Phoenix. The local chain carries Phoenix's own programs and a stand-in for that key, so the whole account can be run there.
      </p>
      <p className="mt-3 leading-relaxed text-ink-2">Jupiter Perps is on mainnet only as well, and this page reaches it the same way.</p>
    </div>
  )
}
