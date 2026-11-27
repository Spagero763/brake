import { useState } from 'react'
import { useCluster } from '@/chain/cluster'
import { faucet } from '@/chain/keeper'
import type { Signer as Key } from '@/chain/send'
import { useSession } from '@/chain/session'
import type { Account } from '@/chain/useAccount'
import { shortKey, usd } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Roll } from '@/ui/Roll'

/** Who is signing and what they hold, at the end of the bar. */
export function Signer({ account, signer }: { account: Account; signer: Key }) {
  const { cluster } = useCluster()
  const { burner, leave } = useSession()
  const [asking, setAsking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)

  const fund = async () => {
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
    <>
      <div className="flex items-baseline gap-2.5">
        <span className="text-sm text-bone-2">{burner ? 'Burner key' : 'Wallet'}</span>
        <span className="num text-sm">{shortKey(signer.publicKey)}</span>
      </div>
      <div className="flex items-baseline gap-2.5">
        <span className="text-sm text-bone-2">holds</span>
        <Roll className="num text-sm" value={usd(account.snapshot?.walletUsdc ?? 0n)} />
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
    </>
  )
}
