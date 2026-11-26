import { Connection } from '@solana/web3.js'
import { useMemo, type ReactNode } from 'react'
import { ClusterScope, type Cluster, type ClusterContext, type ClusterId } from './cluster'

/** Which chain is decided above this, by code that needs none of the chain libraries. */
export function ClusterProvider({ cluster, choose, children }: { cluster: Cluster; choose(id: ClusterId): void; children: ReactNode }) {
  const value = useMemo<ClusterContext>(() => ({ cluster, connection: new Connection(cluster.rpc, 'confirmed'), choose }), [cluster, choose])
  return <ClusterScope value={value}>{children}</ClusterScope>
}
