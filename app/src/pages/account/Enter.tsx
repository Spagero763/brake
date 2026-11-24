import { useCluster } from '@/chain/cluster'
import { useSession } from '@/chain/session'
import { Button } from '@/ui/Button'

/** No key yet: connect a wallet, or on the local copy make one in the browser. */
export function Enter() {
  const { cluster } = useCluster()
  const { wallets, connect, startBurner } = useSession()
  const local = cluster.id === 'local'

  return (
    <div className="cols gap-y-12 py-[clamp(2.5rem,7vw,6rem)]">
      <div className="col-span-12 lg:col-span-7">
        <h1 className="display max-w-[11ch] text-[clamp(2.75rem,7.4vw,7.5rem)]">Bring a key.</h1>
        <p className="mt-6 max-w-[30rem] leading-relaxed text-bone-2">
          The account belongs to the key that opens it. That key sets the rules, deposits and withdraws. Everything else is the program.
        </p>
      </div>
      <div className="col-span-12 self-end lg:col-span-4 lg:col-start-9">
        {local && (
          <div className="rule py-5">
            <span className="label">On the local copy</span>
            <p className="mt-2 text-[0.9375rem] leading-snug text-bone-2">A key made in this browser and kept in its storage. It signs without asking and is worth nothing anywhere else.</p>
            <Button className="mt-4 w-full" onClick={startBurner}>
              Use a burner key
            </Button>
          </div>
        )}
        <div className="rule py-5">
          <span className="label">Your wallet</span>
          {wallets.length === 0 && <p className="mt-2 text-[0.9375rem] leading-snug text-bone-2">No wallet extension was found in this browser.</p>}
          <div className="mt-4 flex flex-col gap-2">
            {wallets.map((wallet) => (
              <Button key={wallet.adapter.name} look="line" className="w-full justify-between" onClick={() => connect(wallet)}>
                <span>{wallet.adapter.name}</span>
                <span className="label">Connect</span>
              </Button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
