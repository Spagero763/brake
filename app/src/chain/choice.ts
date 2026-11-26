import { useCallback, useState } from 'react'
import { CLUSTERS, type Cluster, type ClusterId } from './cluster'
import { useLocalCopy } from './local'

const STORED = 'brake.cluster'

function stored(): ClusterId | null {
  try {
    const id = localStorage.getItem(STORED)
    return id === 'local' || id === 'devnet' ? id : null
  } catch {
    return null
  }
}

export interface Choice {
  /** Null while the local copy is still being asked whether it is there. */
  cluster: Cluster | null
  choose(id: ClusterId): void
}

/**
 * Which chain the account page reads. A choice the visitor made is kept.
 * Without one it is the local copy when that answers, and Devnet when it does not.
 */
export function useChoice(): Choice {
  const [chosen, setChosen] = useState<ClusterId | null>(stored)
  const local = useLocalCopy()
  const id = chosen ?? (local === 'asking' ? null : local === 'up' ? 'local' : 'devnet')

  const choose = useCallback((next: ClusterId) => {
    try {
      localStorage.setItem(STORED, next)
    } catch {
      // storage can be closed to the page; the choice still holds until it is left
    }
    setChosen(next)
  }, [])

  return { cluster: id ? CLUSTERS[id] : null, choose }
}
