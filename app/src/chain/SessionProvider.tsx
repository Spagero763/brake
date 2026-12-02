import { useWallet } from '@solana/wallet-adapter-react'
import { Keypair, type VersionedTransaction } from '@solana/web3.js'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useCluster } from './cluster'
import type { Signer } from './send'
import { SessionScope, type Role, type Session } from './session'

const STORED = 'brake.burner'
const STORED_SECOND = 'brake.burner.second'

function stored(name: string): Keypair | null {
  try {
    const text = localStorage.getItem(name)
    return text ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(text) as number[])) : null
  } catch {
    return null
  }
}

function made(name: string): Keypair {
  const keypair = Keypair.generate()
  localStorage.setItem(name, JSON.stringify([...keypair.secretKey]))
  return keypair
}

const signing = (keypair: Keypair): Signer => ({
  publicKey: keypair.publicKey,
  async sign(tx: VersionedTransaction) {
    tx.sign([keypair])
    return tx
  },
})

export function SessionProvider({ children }: { children: ReactNode }) {
  const { cluster } = useCluster()
  const { publicKey, signTransaction, wallets, select, disconnect } = useWallet()
  const [burner, setBurner] = useState<Keypair | null>(() => stored(STORED))
  const [spare, setSpare] = useState<Keypair | null>(() => stored(STORED_SECOND))
  const [role, setRole] = useState<Role>('owner')
  const local = cluster.id === 'local'

  const startBurner = useCallback(() => setBurner(made(STORED)), [])

  const makeSecond = useCallback(() => {
    const keypair = made(STORED_SECOND)
    setSpare(keypair)
    return keypair.publicKey
  }, [])

  const leave = useCallback(() => {
    if (publicKey) return void disconnect()
    localStorage.removeItem(STORED)
    localStorage.removeItem(STORED_SECOND)
    setBurner(null)
    setSpare(null)
    setRole('owner')
  }, [publicKey, disconnect])

  const owner = useMemo<Signer | null>(() => {
    if (publicKey && signTransaction) return { publicKey, sign: signTransaction }
    return burner && local ? signing(burner) : null
  }, [publicKey, signTransaction, burner, local])

  // the second key belongs to the burner session: a wallet brings one key and no more
  const second = useMemo<Signer | null>(() => (spare && local && !publicKey ? signing(spare) : null), [spare, local, publicKey])

  const value = useMemo<Session>(
    () => ({
      owner,
      second,
      role: second ? role : 'owner',
      actAs: setRole,
      makeSecond,
      burner: !publicKey && owner !== null,
      wallets,
      startBurner,
      // the provider connects as soon as a wallet is chosen
      connect: (wallet) => select(wallet.adapter.name),
      leave,
    }),
    [owner, second, role, makeSecond, publicKey, wallets, startBurner, select, leave],
  )
  return <SessionScope value={value}>{children}</SessionScope>
}
