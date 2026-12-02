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
import { Elsewhere } from './phoenix/Elsewhere'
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
  const { owner, second, role } = useSession()
  const account = useAccount(owner?.publicKey ?? null)
  const now = useChainNow(account.snapshot)
  const { snapshot, deployed } = account
  const vault = owner !== null ? (snapshot?.vault ?? null) : null
  // the second key signs only for an account that names it
  const named = second !== null && vault !== null && vault.trader.equals(second.publicKey)
  const signer = role === 'second' && named ? second : owner
  const down = account.down !== null
  const read = deployed !== null && (owner === null || snapshot !== null)

  return (
    <>
      <Bar choice={choice} down={down}>
        {signer && <Signer account={account} signer={signer} named={named} />}
      </Bar>
      {vault && signer && snapshot ? (
        <Desk account={account} signer={signer} snapshot={snapshot} vault={vault} now={now} />
      ) : (
        <>
          {!read && <Standby cluster={cluster} ready down={down} />}
          {read && !deployed && <Absent cluster={cluster} markets={account.markets.length > 0} />}
          {read && deployed && !owner && <Enter />}
          {read && deployed && owner && <Create account={account} signer={owner} />}
          {read && !cluster.phoenix && (
            <div className="rule py-6">
              <Elsewhere />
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
