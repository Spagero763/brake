import type { Wallet } from '@solana/wallet-adapter-react'
import type { PublicKey } from '@solana/web3.js'
import { createContext, useContext } from 'react'
import type { Signer } from './send'

/** Which of the account's two keys the page signs with. */
export type Role = 'owner' | 'second'

export interface Session {
  /** The key the account belongs to. */
  owner: Signer | null
  /** A second key made in this browser, for the funded account. It signs only when the account names it. */
  second: Signer | null
  role: Role
  actAs(role: Role): void
  makeSecond(): PublicKey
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
