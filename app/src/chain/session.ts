import type { Wallet } from '@solana/wallet-adapter-react'
import { createContext, useContext } from 'react'
import type { Signer } from './send'

export interface Session {
  signer: Signer | null
  /** A key made in this browser. It only ever signs for the local copy. */
  burner: boolean
  wallets: Wallet[]
  startBurner(): void
  connect(wallet: Wallet): void
  leave(): void
}

export const SessionScope = createContext<Session | null>(null)

export function useSession(): Session {
  const value = useContext(SessionScope)
  if (!value) throw new Error('useSession needs a SessionProvider above it')
  return value
}
