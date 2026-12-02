import { PublicKey, SYSVAR_CLOCK_PUBKEY, type AccountInfo, type Connection } from '@solana/web3.js'
import {
  JUPITER_ID,
  ORACLE_PROGRAM_ID,
  PHOENIX_ID,
  PROGRAM_ID,
  SOL,
  USDC,
  authorityAddress,
  decodeCustody,
  decodePosition,
  decodePrice,
  decodeTrader,
  decodeVault,
  fetchMarkets,
  liquidationPrice,
  positionAddress,
  tokenAddress,
  vaultAddress,
  viewPhoenix,
  viewVault,
  type CustodyState,
  type Market,
  type PhoenixTrader,
  type PhoenixView,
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

/** The vault's account at Phoenix, once it has registered one. */
export interface Desk {
  /** Null when the account cannot be read. */
  trader: PhoenixTrader | null
  /** The Phoenix leg as the program will see it at its next call. */
  view: PhoenixView
}

/** The second key, when the account names one: what it holds to pay fees with, and what it has been paid. */
export interface Second {
  key: PublicKey
  lamports: number
  usdc: bigint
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
  desk: Desk | null
  second: Second | null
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

/** Everything the account page shows about one owner, read in two round trips. */
export async function readSnapshot(connection: Connection, cluster: Cluster, owner: PublicKey): Promise<Snapshot> {
  const vaultKey = vaultAddress(owner)
  const authority = authorityAddress(vaultKey)
  const perps = cluster.perps ? [SOL.oracle, SOL.address, USDC.address, ...SIDES.map((side) => positionAddress(authority, SOL, side))] : []
  const keys = [SYSVAR_CLOCK_PUBKEY, PROGRAM_ID, owner, vaultKey, ...perps]
  const [clock, program, wallet, vaultAccount, oracle, solCustody, usdcCustody, ...positions] = await connection.getMultipleAccountsInfo(keys)
  if (!clock) throw new Error('the chain did not return its clock')

  const now = Number(clock.data.readBigInt64LE(CLOCK_UNIX_TIMESTAMP))
  const first = vaultAccount?.owner.equals(PROGRAM_ID) ? decodeVault(vaultKey, vaultAccount.data) : null
  const venue = cluster.perps ? readVenue(oracle, solCustody, usdcCustody) : null

  const waiting = first !== null && first.pending.kind !== 'none'
  const registered = first !== null && !first.phoenix.trader.equals(PublicKey.default)
  const funded = first !== null && !first.trader.equals(first.owner)
  const mint = first?.mint
  // one more round trip, for the accounts this vault turns out to have
  const asked = {
    walletToken: tokenAddress(owner, mint),
    // read again beside its Phoenix account: an order landing between two reads would look like a change from outside
    vault: first ? vaultKey : undefined,
    vaultToken: first?.token,
    request: waiting ? first.pending.request : undefined,
    trader: registered ? first.phoenix.trader : undefined,
    second: funded ? first.trader : undefined,
    secondToken: funded ? tokenAddress(first.trader, mint) : undefined,
  }
  const names = (Object.keys(asked) as (keyof typeof asked)[]).filter((name) => asked[name])
  const found = await connection.getMultipleAccountsInfo(names.map((name) => asked[name]!))
  const got = (name: keyof typeof asked): Account => (names.includes(name) ? found[names.indexOf(name)] : null)

  const again = got('vault')
  const vault = again?.owner.equals(PROGRAM_ID) ? decodeVault(vaultKey, again.data) : first
  const request = got('request')
  const traderAccount = got('trader')
  const trader = traderAccount?.owner.equals(PHOENIX_ID) ? decodeTrader(traderAccount.data) : null
  const phoenix = vault ? viewPhoenix(vault, trader) : null

  return {
    owner,
    now,
    lamports: wallet?.lamports ?? 0,
    walletUsdc: tokenAmount(got('walletToken')),
    programLive: Boolean(program?.executable),
    vault,
    view: vault ? viewVault(vault, now) : null,
    balance: vault ? tokenAmount(got('vaultToken')) : 0n,
    venue,
    held: vault && venue ? readHeld(vault, venue, positions) : [],
    requestLive: Boolean(waiting && request?.owner.equals(JUPITER_ID) && request.data.length > 0),
    desk: phoenix ? { trader, view: phoenix } : null,
    second: first && funded ? { key: first.trader, lamports: got('second')?.lamports ?? 0, usdc: tokenAmount(got('secondToken')) } : null,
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
