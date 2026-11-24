import { Connection } from '@solana/web3.js'
import { useMemo, useState, type ReactNode } from 'react'
import { CLUSTERS, ClusterScope, type ClusterContext, type ClusterId } from './cluster'

const STORED = 'brake.cluster'

function stored(): ClusterId {
  const id = localStorage.getItem(STORED)
  return id === 'devnet' ? 'devnet' : 'local'
}

export function ClusterProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<ClusterId>(stored)
  const value = useMemo<ClusterContext>(() => {
    const cluster = CLUSTERS[id]
    return {
      cluster,
      connection: new Connection(cluster.rpc, 'confirmed'),
      choose(next) {
        localStorage.setItem(STORED, next)
        setId(next)
      },
    }
  }, [id])
  return <ClusterScope value={value}>{children}</ClusterScope>
}
