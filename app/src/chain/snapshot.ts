import { SYSVAR_CLOCK_PUBKEY, type AccountInfo, type Connection, type PublicKey } from '@solana/web3.js'
import {
  JUPITER_ID,
  ORACLE_PROGRAM_ID,
  PROGRAM_ID,
  SOL,
  USDC,
  authorityAddress,
  decodeCustody,
  decodePosition,
  decodePrice,
  decodeVault,
  fetchMarkets,
  liquidationPrice,
  positionAddress,
  tokenAddress,
  vaultAddress,
  viewVault,
  type CustodyState,
  type Market,
  type PositionView,
  type Side,
  type Vault,
  type VaultView,
} from 'brake-sdk'
import type { Cluster } from './cluster'

const CLOCK_UNIX_TIMESTAMP = 32
const TOKEN_AMOUNT = 64
const SIDES: Side[] = ['long', 'short']

export interface Venue {
  /** SOL in USD, 6 dp. */
  price: bigint
  sol: CustodyState
  usdc: CustodyState
}

export interface Held {
  side: Side
  slot: number
  /** Collateral the account put in: what counts against the limit. */
  cost: bigint
  position: PositionView
}

export interface Snapshot {
  owner: PublicKey
  /** The chain's clock, which is what the program compares against. */
  now: number
  lamports: number
  walletUsdc: bigint
  /** False where the program has not been deployed. */
  programLive: boolean
  vault: Vault | null
  view: VaultView | null
  balance: bigint
  venue: Venue | null
  held: Held[]
  /** Whether Jupiter still holds the request the account is waiting on. */
  requestLive: boolean
}

type Account = AccountInfo<Buffer> | null

function tokenAmount(account: Account): bigint {
  return account && account.data.length >= TOKEN_AMOUNT + 8 ? account.data.readBigUInt64LE(TOKEN_AMOUNT) : 0n
}

function readVenue(oracle: Account, sol: Account, usdc: Account): Venue | null {
  if (!oracle || !sol || !usdc || !oracle.owner.equals(ORACLE_PROGRAM_ID)) return null
  return { price: decodePrice(oracle.data).price, sol: decodeCustody(sol.data), usdc: decodeCustody(usdc.data) }
}

function readHeld(vault: Vault, venue: Venue, positions: Account[]): Held[] {
  const held: Held[] = []
  SIDES.forEach((side, i) => {
    const address = positionAddress(vault.authority, SOL, side)
    const slot = vault.perps.findIndex((perp) => perp.cost > 0n && perp.position.equals(address))
    const account = positions[i]
    if (slot < 0 || !account || !account.owner.equals(JUPITER_ID)) return
    const position = decodePosition(address, account.data)
    // empty while its first request waits, and after a liquidation not yet on the books
    if (position.sizeUsd === 0n) return
    const collateral = side === 'long' ? venue.sol : venue.usdc
    held.push({ side, slot, cost: vault.perps[slot].cost, position: { ...position, liquidationPrice: liquidationPrice(position, venue.sol, collateral) } })
  })
  return held
}

/** Everything the account page shows about one owner, read in one round trip (two while a request waits). */
export async function readSnapshot(connection: Connection, cluster: Cluster, owner: PublicKey): Promise<Snapshot> {
  const vaultKey = vaultAddress(owner)
  const authority = authorityAddress(vaultKey)
  const perps = cluster.perps ? [SOL.oracle, SOL.address, USDC.address, ...SIDES.map((side) => positionAddress(authority, SOL, side))] : []
  const keys = [SYSVAR_CLOCK_PUBKEY, PROGRAM_ID, owner, vaultKey, ...perps]
  const [clock, program, wallet, vaultAccount, oracle, solCustody, usdcCustody, ...positions] = await connection.getMultipleAccountsInfo(keys)
  if (!clock) throw new Error('the chain did not return its clock')

  const now = Number(clock.data.readBigInt64LE(CLOCK_UNIX_TIMESTAMP))
  const vault = vaultAccount?.owner.equals(PROGRAM_ID) ? decodeVault(vaultKey, vaultAccount.data) : null
  const venue = cluster.perps ? readVenue(oracle, solCustody, usdcCustody) : null

  const waiting = vault !== null && vault.pending.kind !== 'none'
  const mint = vault?.mint
  const second = [tokenAddress(owner, mint), ...(vault ? [vault.token] : []), ...(waiting ? [vault.pending.request] : [])]
  const [walletToken, vaultToken, request] = await connection.getMultipleAccountsInfo(second)

  return {
    owner,
    now,
    lamports: wallet?.lamports ?? 0,
    walletUsdc: tokenAmount(walletToken),
    programLive: Boolean(program?.executable),
    vault,
    view: vault ? viewVault(vault, now) : null,
    balance: vault ? tokenAmount(vaultToken) : 0n,
    venue,
    held: vault && venue ? readHeld(vault, venue, positions) : [],
    requestLive: Boolean(waiting && request?.owner.equals(JUPITER_ID) && request.data.length > 0),
  }
}

/** Whether the program is on this chain at all, for a visitor who has brought no key yet. */
export async function readDeployed(connection: Connection): Promise<boolean> {
  return Boolean((await connection.getAccountInfo(PROGRAM_ID))?.executable)
}

/** Markets still trading, soonest to end first, then the ones that are over. */
export async function readMarkets(connection: Connection, now: number): Promise<Market[]> {
  const markets = (await fetchMarkets(connection)).filter((market) => market.seeded)
  const open = markets.filter((m) => !m.resolved && m.end > now).sort((a, b) => a.end - b.end)
  const over = markets.filter((m) => m.resolved || m.end <= now).sort((a, b) => b.end - a.end)
  return [...open, ...over]
}
