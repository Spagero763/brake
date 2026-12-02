import { useState } from 'react'
import { useCluster } from '@/chain/cluster'
import { faucet } from '@/chain/keeper'
import type { Signer as Signing } from '@/chain/send'
import { useSession, type Role } from '@/chain/session'
import type { Account } from '@/chain/useAccount'
import { usd } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Roll } from '@/ui/Roll'
import { Segmented } from '@/ui/Segmented'
import { Key } from './Key'

const ROLES = [
  { value: 'owner' as const, label: 'Owner' },
  { value: 'second' as const, label: 'Second key' },
]

interface SignerProps {
  account: Account
  /** The key the page signs with now. */
  signer: Signing
  /** The account names the second key made in this browser, so the page can sign as either. */
  named: boolean
}

/** Who is signing and what they hold, at the end of the bar. */
export function Signer({ account, signer, named }: SignerProps) {
  const { cluster } = useCluster()
  const { burner, leave, actAs } = useSession()
  const [asking, setAsking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  const { snapshot } = account
  const asSecond = snapshot !== null && !signer.publicKey.equals(snapshot.owner)
  const holds = asSecond ? (snapshot.second?.usdc ?? 0n) : (snapshot?.walletUsdc ?? 0n)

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
      {named && (
        <div className="flex items-center gap-3">
          <span className="text-sm text-ink-2">Signing as</span>
          <Segmented<Role> label="Signing as" value={asSecond ? 'second' : 'owner'} options={ROLES} onChange={actAs} />
        </div>
      )}
      <div className="flex items-center gap-2.5">
        {!named && <span className="text-sm text-ink-2">{burner ? 'Burner key' : 'Wallet'}</span>}
        <Key value={signer.publicKey} name={asSecond ? 'The second key' : "The owner's key"} />
      </div>
      <div className="flex items-baseline gap-2.5">
        <span className="text-sm text-ink-2">holds</span>
        <Roll className="num text-sm" value={usd(holds)} />
      </div>
      {cluster.keeper && (
        <Button look="text" onClick={fund} busy={asking}>
          Get 1,000 test USDC
        </Button>
      )}
      <Button look="text" onClick={leave}>
        {burner ? 'Forget this key' : 'Disconnect'}
      </Button>
      {trouble && <span className="basis-full text-sm text-ink-2 lg:text-right">{trouble}</span>}
    </>
  )
}
