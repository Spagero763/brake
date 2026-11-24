import '@/polyfill'
import { WalletProvider } from '@solana/wallet-adapter-react'
import { useCluster } from '@/chain/cluster'
import { ClusterProvider } from '@/chain/ClusterProvider'
import { useSession } from '@/chain/session'
import { SessionProvider } from '@/chain/SessionProvider'
import { useAccount, useChainNow } from '@/chain/useAccount'
import { Bar } from './account/Bar'
import { Create } from './account/Create'
import { Desk } from './account/Desk'
import { Enter } from './account/Enter'
import { Markets } from './account/Markets'

const nothing = () => undefined

/** Everything that talks to a chain lives under this route, so the other pages load none of it. */
export function Account() {
  return (
    <ClusterProvider>
      <WalletProvider wallets={[]} autoConnect>
        <SessionProvider>
          <Page />
        </SessionProvider>
      </WalletProvider>
    </ClusterProvider>
  )
}

function Page() {
  const { cluster } = useCluster()
  const { signer } = useSession()
  const account = useAccount(signer?.publicKey ?? null)
  const now = useChainNow(account.snapshot)
  const { snapshot } = account
  const open = signer !== null && snapshot?.vault

  return (
    <div className="page">
      <Bar account={account} />
      {open ? (
        <Desk account={account} signer={signer} snapshot={snapshot} vault={open} now={now} />
      ) : (
        <>
          {!signer && <Enter />}
          {signer && snapshot && <Create account={account} signer={signer} />}
          {signer && !snapshot && <p className="py-24 text-bone-2">{account.down ? `${cluster.name} is not answering.` : 'Reading the account.'}</p>}
          {!cluster.perps && (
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
    </div>
  )
}
