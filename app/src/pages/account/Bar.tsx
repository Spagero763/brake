import { useState } from 'react'
import { CLUSTERS, useCluster, type ClusterId } from '@/chain/cluster'
import { faucet } from '@/chain/keeper'
import { useSession } from '@/chain/session'
import type { Account } from '@/chain/useAccount'
import { shortKey, usd } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Roll } from '@/ui/Roll'
import { Segmented } from '@/ui/Segmented'

const CHOICES = Object.values(CLUSTERS).map((cluster) => ({ value: cluster.id, label: cluster.name }))

/** Where the page is pointed and who is signing. */
export function Bar({ account }: { account: Account }) {
  const { cluster, choose } = useCluster()
  const { signer, burner, leave } = useSession()
  const [asking, setAsking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  const { snapshot } = account

  const fund = async () => {
    if (!signer) return
    setAsking(true)
    setTrouble(null)
    try {
      await faucet(cluster, signer.publicKey)
      account.refresh()
    } catch (e) {
      setTrouble((e as Error).message)
    } finally {
      setAsking(false)
    }
  }

  return (
    <div className="rule flex flex-col gap-4 border-b border-line py-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Segmented<ClusterId> label="Cluster" value={cluster.id} options={CHOICES} onChange={choose} />
        <span className="num text-xs text-bone-2">{cluster.rpc.replace(/^https?:\/\//, '')}</span>
        {account.down && <span className="text-sm text-bone-2">Not answering. {cluster.id === 'local' ? 'Start it with pnpm validator.' : 'Try again shortly.'}</span>}
      </div>
      {signer && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex items-baseline gap-2.5">
            <span className="label">{burner ? 'Burner key' : 'Wallet'}</span>
            <span className="num text-sm">{shortKey(signer.publicKey)}</span>
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="label">Holds</span>
            <Roll className="num text-sm" value={usd(snapshot?.walletUsdc ?? 0n)} />
          </div>
          {cluster.keeper && (
            <Button look="text" onClick={fund} busy={asking}>
              Get 1,000 test USDC
            </Button>
          )}
          <Button look="text" onClick={leave}>
            {burner ? 'Forget this key' : 'Disconnect'}
          </Button>
          {trouble && <span className="basis-full text-sm text-bone-2 lg:text-right">{trouble}</span>}
        </div>
      )}
    </div>
  )
}
