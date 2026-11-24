import type { PublicKey } from '@solana/web3.js'
import type { Cluster } from './cluster'

/** Asks the local keeper for test SOL and USDC. Only the local copy has one. */
export async function faucet(cluster: Cluster, wallet: PublicKey, usdc = 1_000): Promise<void> {
  if (!cluster.keeper) throw new Error(`${cluster.name} has no faucet`)
  const response = await fetch(`${cluster.keeper}/faucet`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet: wallet.toBase58(), sol: 2, usdc }),
  }).catch(() => {
    throw new Error('No keeper is answering. Start it with pnpm keeper.')
  })
  if (!response.ok) {
    const { error } = (await response.json()) as { error?: string }
    throw new Error(error ?? `the keeper answered ${response.status}`)
  }
}
