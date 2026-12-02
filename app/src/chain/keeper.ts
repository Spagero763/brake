import type { PublicKey } from '@solana/web3.js'
import type { Cluster } from './cluster'

/** One call to the local keeper's control endpoint. Only the local copy has one. */
export async function keeper<T>(cluster: Cluster, path: string, body?: unknown): Promise<T> {
  if (!cluster.keeper) throw new Error(`${cluster.name} has no keeper`)
  const response = await fetch(`${cluster.keeper}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Error('No keeper is answering. Start it with pnpm keeper.')
  })
  const value = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(value.error ?? `the keeper answered ${response.status}`)
  return value
}

/** Asks the local keeper for test SOL and USDC. */
export async function faucet(cluster: Cluster, wallet: PublicKey, usdc = 1_000, sol = 2): Promise<void> {
  await keeper(cluster, '/faucet', { wallet: wallet.toBase58(), sol, usdc })
}
