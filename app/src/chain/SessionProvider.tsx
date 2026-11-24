import { useWallet } from '@solana/wallet-adapter-react'
import { Keypair, type VersionedTransaction } from '@solana/web3.js'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useCluster } from './cluster'
import type { Signer } from './send'
import { SessionScope, type Session } from './session'

const STORED = 'brake.burner'

function storedBurner(): Keypair | null {
  try {
    const text = localStorage.getItem(STORED)
    return text ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(text) as number[])) : null
  } catch {
    return null
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const { cluster } = useCluster()
  const { publicKey, signTransaction, wallets, select, disconnect } = useWallet()
  const [burner, setBurner] = useState<Keypair | null>(storedBurner)
  const local = cluster.id === 'local'

  const startBurner = useCallback(() => {
    const keypair = Keypair.generate()
    localStorage.setItem(STORED, JSON.stringify([...keypair.secretKey]))
    setBurner(keypair)
  }, [])

  const leave = useCallback(() => {
    if (publicKey) return void disconnect()
    localStorage.removeItem(STORED)
    setBurner(null)
  }, [publicKey, disconnect])

  const signer = useMemo<Signer | null>(() => {
    if (publicKey && signTransaction) return { publicKey, sign: signTransaction }
    if (!burner || !local) return null
    return {
      publicKey: burner.publicKey,
      async sign(tx: VersionedTransaction) {
        tx.sign([burner])
        return tx
      },
    }
  }, [publicKey, signTransaction, burner, local])

  const value = useMemo<Session>(
    () => ({
      signer,
      burner: !publicKey && signer !== null,
      wallets,
      startBurner,
      // the provider connects as soon as a wallet is chosen
      connect: (wallet) => select(wallet.adapter.name),
      leave,
    }),
    [signer, publicKey, wallets, startBurner, select, leave],
  )
  return <SessionScope value={value}>{children}</SessionScope>
}
