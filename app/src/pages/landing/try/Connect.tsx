import { WalletReadyState } from '@solana/wallet-adapter-base'
import { useWallet, WalletProvider } from '@solana/wallet-adapter-react'
import { useEffect } from 'react'

interface ConnectProps {
  /** Called once with the address the wallet shares. Nothing else is asked of it. */
  onAddress: (address: string) => void
  onClose: () => void
}

function Wallets({ onAddress, onClose }: ConnectProps) {
  const { wallets, select, publicKey, disconnect, connecting } = useWallet()
  const found = wallets.filter((wallet) => wallet.readyState === WalletReadyState.Installed)

  useEffect(() => {
    if (!publicKey) return
    onAddress(publicKey.toBase58())
    // the address is all that was wanted, so the wallet is let go at once
    void disconnect().finally(() => select(null))
  }, [publicKey, onAddress, disconnect, select])

  return (
    <div className="border border-rule-2 bg-ground p-3" role="group" aria-label="Wallets in this browser">
      {found.length === 0 ? (
        <p className="text-[0.9375rem] leading-snug text-ink-2">
          No wallet answers in this browser. Open this page in the browser inside Solflare or Phantom, or paste the address above.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {found.map((wallet) => (
            <li key={wallet.adapter.name}>
              <button
                type="button"
                disabled={connecting}
                onClick={() => select(wallet.adapter.name)}
                className="flex h-12 w-full items-center gap-3 rounded-[2px] border border-ink bg-plate px-3 text-left font-medium transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
              >
                <img src={wallet.adapter.icon} alt="" className="size-6" />
                {wallet.adapter.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex items-center justify-between gap-3">
        <p className="text-[0.8125rem] leading-snug text-ink-3">It shares its address and nothing more. Nothing is signed.</p>
        <button type="button" onClick={onClose} className="h-9 shrink-0 text-[0.875rem] text-ink-2 underline decoration-rule-2 underline-offset-4 hover:text-ink">
          Close
        </button>
      </div>
    </div>
  )
}

/** Reads an address from a wallet in the browser through the standard adapter. Loaded only when asked for. */
export default function Connect(props: ConnectProps) {
  return (
    <WalletProvider wallets={[]} autoConnect localStorageKey="brake-read-address">
      <Wallets {...props} />
    </WalletProvider>
  )
}
