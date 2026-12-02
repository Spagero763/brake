import type { Connection } from '@solana/web3.js'
import { createContext, useContext } from 'react'

export type ClusterId = 'local' | 'devnet'

export interface Cluster {
  id: ClusterId
  name: string
  rpc: string
  /** Control endpoint of the local keeper: faucet and prices. */
  keeper: string | null
  /** Jupiter Perps only exists on mainnet and in the local copy. */
  perps: boolean
  /** The Phoenix desk needs an exchange whose accounts can be activated, which only the local copy has. */
  phoenix: boolean
}

export const CLUSTERS: Record<ClusterId, Cluster> = {
  local: { id: 'local', name: 'Local', rpc: 'http://127.0.0.1:8799', keeper: 'http://127.0.0.1:8787', perps: true, phoenix: true },
  devnet: { id: 'devnet', name: 'Devnet', rpc: 'https://api.devnet.solana.com', keeper: null, perps: false, phoenix: false },
}

export interface ClusterContext {
  cluster: Cluster
  connection: Connection
  choose(id: ClusterId): void
}

export const ClusterScope = createContext<ClusterContext | null>(null)

export function useCluster(): ClusterContext {
  const value = useContext(ClusterScope)
  if (!value) throw new Error('useCluster needs a ClusterProvider above it')
  return value
}
