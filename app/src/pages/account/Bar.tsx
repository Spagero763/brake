import type { ReactNode } from 'react'
import type { Choice } from '@/chain/choice'
import { CLUSTERS, type ClusterId } from '@/chain/cluster'
import { useLocalCopy } from '@/chain/local'
import { Segmented } from '@/ui/Segmented'

const CHOICES = Object.values(CLUSTERS).map((cluster) => ({ value: cluster.id, label: cluster.name }))

function Command({ children }: { children: string }) {
  return <span className="num whitespace-nowrap text-xs text-ink">{children}</span>
}

interface BarProps {
  choice: Choice
  /** The chosen chain was asked and did not answer. */
  down?: boolean
  /** Who is signing, once that is known. */
  children?: ReactNode
}

/** Where the page is pointed. It needs nothing from the chain, so it is there from the first paint. */
export function Bar({ choice, down = false, children }: BarProps) {
  const { cluster, choose } = choice
  const local = useLocalCopy()
  return (
    <div className="rule flex flex-col gap-4 border-b border-rule py-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Segmented<ClusterId> label="Cluster" value={cluster?.id ?? null} options={CHOICES} onChange={choose} />
        <span className="num text-xs text-ink-2">{cluster ? cluster.rpc.replace(/^https?:\/\//, '') : 'Looking for the local copy'}</span>
        {cluster?.id === 'local' && down && (
          <span className="text-sm text-ink-2">
            Not answering. Start it with <Command>pnpm validator</Command>.
          </span>
        )}
        {cluster?.id === 'devnet' && (
          <span className="text-sm text-ink-2">
            {down && 'Not answering. Try again shortly. '}
            {local === 'up' ? (
              'The local copy is running on this machine. Choose Local to open the account.'
            ) : (
              <>
                Local needs the local copy running: <Command>pnpm validator</Command>, then <Command>pnpm keeper</Command>.
              </>
            )}
          </span>
        )}
      </div>
      {children && <div className="flex flex-wrap items-center gap-x-6 gap-y-3">{children}</div>}
    </div>
  )
}
