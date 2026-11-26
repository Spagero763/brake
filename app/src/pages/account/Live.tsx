import '@/polyfill'
import { WalletProvider } from '@solana/wallet-adapter-react'
import type { Choice } from '@/chain/choice'
import { useCluster, type Cluster } from '@/chain/cluster'
import { ClusterProvider } from '@/chain/ClusterProvider'
import { useSession } from '@/chain/session'
import { SessionProvider } from '@/chain/SessionProvider'
import { useAccount, useChainNow } from '@/chain/useAccount'
import { Absent } from './Absent'
import { Bar } from './Bar'
import { Create } from './Create'
import { Desk } from './Desk'
import { Enter } from './Enter'
import { Markets } from './Markets'
import { Signer } from './Signer'
import { Standby } from './Standby'

const nothing = () => undefined

/** Everything that talks to a chain. It loads behind the frame of the page, and the other pages load none of it. */
export default function Live({ cluster, choice }: { cluster: Cluster; choice: Choice }) {
  return (
    <ClusterProvider cluster={cluster} choose={choice.choose}>
      <WalletProvider wallets={[]} autoConnect>
        <SessionProvider>
          <Page choice={choice} />
        </SessionProvider>
      </WalletProvider>
    </ClusterProvider>
  )
}

function Page({ choice }: { choice: Choice }) {
  const { cluster } = useCluster()
  const { signer } = useSession()
  const account = useAccount(signer?.publicKey ?? null)
  const now = useChainNow(account.snapshot)
  const { snapshot, deployed } = account
  const open = signer !== null && snapshot?.vault
  const down = account.down !== null
  const read = deployed !== null && (signer === null || snapshot !== null)

  return (
    <>
      <Bar choice={choice} down={down}>
        {signer && <Signer account={account} signer={signer} />}
      </Bar>
      {open ? (
        <Desk account={account} signer={signer} snapshot={snapshot} vault={open} now={now} />
      ) : (
        <>
          {!read && <Standby cluster={cluster} ready down={down} />}
          {read && !deployed && <Absent cluster={cluster} markets={account.markets.length > 0} />}
          {read && deployed && !signer && <Enter />}
          {read && deployed && signer && <Create account={account} signer={signer} />}
          {read && deployed && !cluster.perps && (
            <div className="rule py-6">
              <p className="max-w-[40rem] leading-relaxed text-bone-2">
                Perps are not available on {cluster.name}: Jupiter Perps runs on mainnet only, and this page reaches it through the local copy.
              </p>
            </div>
          )}
          {account.markets.length > 0 && (
            <div className="rule pt-6">
              <Markets account={account} signer={null} snapshot={null} now={now} onConsider={nothing} />
            </div>
          )}
        </>
      )}
    </>
  )
}
