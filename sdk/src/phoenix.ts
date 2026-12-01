import { PublicKey, type Connection } from '@solana/web3.js'
import { Buffer } from 'buffer'
import { Reader } from './bytes'
import { LEVERAGE_ONE } from './constants'
import type { PhoenixPosition, Vault } from './vault'

export const PHOENIX_ID = new PublicKey('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih')
export const PHOENIX_LOG_AUTHORITY = new PublicKey('GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS')
export const PHOENIX_GLOBAL_CONFIG = new PublicKey('2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ')

/** Wraps the vault's token one for one into the token Phoenix takes as collateral. */
export const EMBER_ID = new PublicKey('EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy')
export const EMBER_STATE = new PublicKey('6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz')
export const EMBER_VAULT = new PublicKey('FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq')

/** The accounts of one Phoenix exchange that the program is passed and does not pin itself. */
export interface PhoenixExchange {
  /** The token Ember wraps into. */
  collateralMint: PublicKey
  globalVault: PublicKey
  perpAssetMap: PublicKey
  withdrawQueue: PublicKey
  /** The trader index accounts, then the active trader buffer accounts. Both lists can grow. */
  lists: PublicKey[]
}

export interface PhoenixMarket {
  /** Phoenix's number for the market, which is also the key of a position in it. */
  asset: bigint
  orderbook: PublicKey
  spline: PublicKey
  /** Quote units per base lot for one tick of price. */
  tickSize: bigint
  /** A base lot is ten to the minus this of a coin. */
  baseLotDecimals: number
}

/** Phoenix as deployed on mainnet when this was written. Its lists were one account each. */
export const PHOENIX: PhoenixExchange = {
  collateralMint: new PublicKey('PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A'),
  globalVault: new PublicKey('csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu'),
  perpAssetMap: new PublicKey('2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC'),
  withdrawQueue: new PublicKey('3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K'),
  lists: [
    new PublicKey('HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK'),
    new PublicKey('2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok'),
  ],
}

/** The cross-margin account of an authority's first portfolio, the only one Phoenix activates. */
export function traderAddress(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('trader'), authority.toBuffer(), Buffer.from([0, 0])], PHOENIX_ID)[0]
}

/** A dollar price in a market's ticks, rounded to the nearest. */
export function priceToTicks(market: PhoenixMarket, usd: number): bigint {
  return BigInt(Math.round((usd * 10 ** (6 - market.baseLotDecimals)) / Number(market.tickSize)))
}

const TRADER_TAG = Buffer.from([41, 97, 73, 105, 110, 214, 112, 9])
const CAN_DEPOSIT = 1 << 4
const POSITION_KEYS = 0xff00_0000

export interface PhoenixTrader {
  authority: PublicKey
  positionAuthority: PublicKey
  /** USDC collateral in the account, anyone's. Realised results, fees and funding land here. */
  collateral: bigint
  flags: number
  /** Phoenix registers an account frozen. Only a key Phoenix holds can activate it. */
  activated: boolean
  positions: PhoenixPosition[]
  /** Entries that are not positions: collateral of other kinds, which anyone can add. */
  others: number
}

/** The trader account as the program reads it, from the same offsets. */
export function decodeTrader(data: Buffer): PhoenixTrader | null {
  if (data.length < 240 || !data.subarray(0, 8).equals(TRADER_TAG)) return null
  const r = new Reader(data)
  const authority = r.seek(56).key()
  const collateral = r.i64()
  const flags = r.u32()
  const positionAuthority = r.seek(120).key()
  const count = Number(r.seek(224).u64())
  if (240 + count * 40 > data.length) return null

  const positions: PhoenixPosition[] = []
  let others = 0
  for (let i = 0; i < count; i++) {
    const asset = r.seek(240 + i * 40).u64()
    const base = r.i64()
    const quote = r.i64()
    // seven bytes, signed, after the snapshot and a one-byte sequence number
    const funding = r.seek(240 + i * 40 + 32).i64() >> 8n
    if (Number(asset & 0xffff_ffffn) >= POSITION_KEYS) others++
    else if (base !== 0n || quote !== 0n) positions.push({ asset, base, quote, funding })
  }
  positions.sort((a, b) => (a.asset < b.asset ? -1 : 1))
  return { authority, positionAuthority, collateral, flags, activated: (flags & CAN_DEPOSIT) !== 0, positions, others }
}

export async function fetchTrader(connection: Connection, address: PublicKey): Promise<PhoenixTrader | null> {
  const account = await connection.getAccountInfo(address)
  return account && account.owner.equals(PHOENIX_ID) ? decodeTrader(account.data) : null
}

export interface PhoenixView {
  /** What the program counts as the vault's own in the account. */
  book: bigint
  /** Of the book, what counts against the weekly limit now. */
  reserved: bigint
  /** Gains still in Phoenix. They back nothing new until they fit under the limit, or come home. */
  winnings: bigint
  /** Left in an account that was written off. Counted at risk until it is withdrawn. */
  held: bigint
  /** Collateral above the book: somebody else's, or left after a write-off. Never counted as proceeds. */
  surplus: bigint
  /** Entry cost of the open positions over the book, 10_000 is 1x. Null with nothing in the book. */
  leverageBps: number | null
  /** The account differs from what the program last recorded: the next call will write it off and lock. */
  changedOutside: boolean
  activated: boolean
}

/**
 * The Phoenix leg as the program will see it at its next call, from the vault's books and the
 * trader account as it stands. Funding settled since the last call is not added in.
 */
export function viewPhoenix(vault: Vault, trader: PhoenixTrader | null): PhoenixView | null {
  const { phoenix } = vault
  if (phoenix.trader.equals(PublicKey.default)) return null
  const collateral = trader && trader.collateral > 0n ? trader.collateral : 0n
  const book = phoenix.book < collateral ? phoenix.book : collateral
  const recorded = phoenix.positions.filter((p) => p.base !== 0n || p.quote !== 0n)
  const same =
    trader !== null &&
    trader.positions.length === recorded.length &&
    trader.positions.every((p, i) => p.asset === recorded[i].asset && p.base === recorded[i].base && p.quote === recorded[i].quote)
  const entered = recorded.reduce((sum, p) => sum + (p.quote < 0n ? -p.quote : p.quote), 0n)
  return {
    book,
    reserved: phoenix.reserved,
    winnings: book > phoenix.reserved ? book - phoenix.reserved : 0n,
    held: phoenix.held,
    surplus: collateral - book,
    leverageBps: book > 0n ? Number((entered * BigInt(LEVERAGE_ONE)) / book) : null,
    changedOutside: !same,
    activated: trader?.activated ?? false,
  }
}
