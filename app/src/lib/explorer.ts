const EXPLORER = 'https://solscan.io'
const LOCAL_EXPLORER = 'https://explorer.solana.com'

/** Where an address or a transaction can be looked up by anyone. */
export const accountUrl = (address: string): string => `${EXPLORER}/account/${address}`

export const transactionUrl = (signature: string): string => `${EXPLORER}/tx/${signature}`

/** The same for a chain that is not mainnet. A local one is read by the explorer from the visitor's own machine. */
export function clusterUrl(cluster: { id: string; rpc: string }, value: string, kind: 'account' | 'transaction' = 'account'): string {
  const path = kind === 'account' ? `address/${value}` : `tx/${value}`
  const where = cluster.id === 'local' ? `custom&customUrl=${encodeURIComponent(cluster.rpc)}` : cluster.id
  return `${LOCAL_EXPLORER}/${path}?cluster=${where}`
}
