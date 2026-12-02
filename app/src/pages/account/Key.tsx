import { useCluster } from '@/chain/cluster'
import { clusterUrl } from '@/lib/explorer'
import { Address } from '@/ui/Address'

interface KeyProps {
  value: { toBase58(): string } | string
  /** What it is, read out in place of the letters. */
  name: string
  kind?: 'account' | 'transaction'
}

/** An address on the chain this page is reading, as a pill that opens the explorer on that chain. */
export function Key({ value, name, kind = 'account' }: KeyProps) {
  const { cluster } = useCluster()
  const text = typeof value === 'string' ? value : value.toBase58()
  return <Address value={text} kind={kind} name={name} href={clusterUrl(cluster, text, kind)} />
}
