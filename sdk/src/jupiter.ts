import { PublicKey, type Connection } from '@solana/web3.js'
import { Buffer } from 'buffer'
import { Reader, u64, u8 } from './bytes'
import { ENTRY_HAIRCUT_BPS, JUPITER_ID, ORACLE_PROGRAM_ID, POOL, TRADED, USDC, type Custody } from './constants'

export type Side = 'long' | 'short'

export const SIDE_BYTE: Record<Side, number> = { long: 1, short: 2 }

const REQUEST_INCREASE = 1
const REQUEST_DECREASE = 2

const POSITION_DISCRIMINATOR = Buffer.from([170, 188, 143, 228, 122, 64, 247, 208])
const CUSTODY_DISCRIMINATOR = Buffer.from([1, 184, 48, 81, 93, 131, 63, 145])
const FEED_DISCRIMINATOR = Buffer.from([112, 249, 139, 217, 215, 208, 249, 54])

const CUSTODY_IMPACT_SCALAR = 151
const CUSTODY_MAX_LEVERAGE = 175
const CUSTODY_CUMULATIVE_INTEREST = 262
const CUSTODY_OPEN_FEE_BPS = 296
const CUSTODY_CLOSE_FEE_BPS = 304
const CUSTODY_ORACLE = 384

const FEED_PRICE = 168

const USD_DECIMALS = 6
const BPS = 10_000n
const RATE_SCALE = 1_000_000_000n

export const JUPITER_EVENT_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], JUPITER_ID)[0]

/** Longs hold the traded token. Shorts hold USDC. */
export function collateralCustody(custody: Custody, side: Side): Custody {
  return side === 'long' ? custody : USDC
}

export function positionAddress(owner: PublicKey, custody: Custody, side: Side): PublicKey {
  const seeds = [
    Buffer.from('position'),
    owner.toBuffer(),
    POOL.toBuffer(),
    custody.address.toBuffer(),
    collateralCustody(custody, side).address.toBuffer(),
    u8(SIDE_BYTE[side]),
  ]
  return PublicKey.findProgramAddressSync(seeds, JUPITER_ID)[0]
}

export function requestAddress(position: PublicKey, counter: bigint, opening: boolean): PublicKey {
  const kind = opening ? REQUEST_INCREASE : REQUEST_DECREASE
  const seeds = [Buffer.from('position_request'), position.toBuffer(), u64(counter), u8(kind)]
  return PublicKey.findProgramAddressSync(seeds, JUPITER_ID)[0]
}

/** Request addresses are derived from a number the caller picks; any unused one will do. */
export function newCounter(): bigint {
  return crypto.getRandomValues(new BigUint64Array(1))[0] >> 1n
}

export interface Located {
  custody: Custody
  side: Side
}

/** Which market and side a position address of this owner belongs to. */
export function locatePosition(owner: PublicKey, position: PublicKey): Located | null {
  for (const custody of TRADED) {
    for (const side of ['long', 'short'] as const) {
      if (positionAddress(owner, custody, side).equals(position)) return { custody, side }
    }
  }
  return null
}

/**
 * The worst price a request accepts, `bps` away from `price`. Buying (opening
 * a long, closing a short) tolerates a higher price; selling a lower one. The
 * program refuses a bound closer than MIN_SLIPPAGE_BPS to the price it reads
 * itself, which may have moved since `price` was read, so leave room above that.
 */
export function slippagePrice(price: bigint, side: Side, opening: boolean, bps: number): bigint {
  const buying = (side === 'long') === opening
  return (price * (BPS + BigInt(buying ? bps : -bps))) / BPS
}

export interface Position {
  address: PublicKey
  owner: PublicKey
  pool: PublicKey
  custody: PublicKey
  collateralCustody: PublicKey
  openTime: number
  updateTime: number
  side: Side | null
  /** Entry price, 6 dp. */
  entryPrice: bigint
  /** 6 dp. Zero once the position has been closed or liquidated. */
  sizeUsd: bigint
  collateralUsd: bigint
  realisedPnlUsd: bigint
  interestSnapshot: bigint
  lockedAmount: bigint
}

export function decodePosition(address: PublicKey, data: Buffer): Position {
  if (!data.subarray(0, 8).equals(POSITION_DISCRIMINATOR)) throw new Error(`${address.toBase58()} is not a position`)
  const r = new Reader(data).seek(8)
  return {
    address,
    owner: r.key(),
    pool: r.key(),
    custody: r.key(),
    collateralCustody: r.key(),
    openTime: r.time(),
    updateTime: r.time(),
    side: ([null, 'long', 'short'] as const)[r.u8()] ?? null,
    entryPrice: r.u64(),
    sizeUsd: r.u64(),
    collateralUsd: r.u64(),
    realisedPnlUsd: r.i64(),
    interestSnapshot: r.u128(),
    lockedAmount: r.u64(),
  }
}

export async function fetchPosition(connection: Connection, address: PublicKey): Promise<Position | null> {
  const account = await connection.getAccountInfo(address)
  return account && account.owner.equals(JUPITER_ID) ? decodePosition(address, account.data) : null
}

export interface CustodyState {
  /** Divides size into the price impact rate added to every fee. Zero for none. */
  impactScalar: bigint
  /** Leverage at which a position is liquidated, in bps of 1x. */
  maxLeverage: bigint
  cumulativeInterestRate: bigint
  openFeeBps: bigint
  closeFeeBps: bigint
  oracle: PublicKey
}

export function decodeCustody(data: Buffer): CustodyState {
  if (!data.subarray(0, 8).equals(CUSTODY_DISCRIMINATOR)) throw new Error('not a custody account')
  const r = new Reader(data)
  return {
    impactScalar: r.seek(CUSTODY_IMPACT_SCALAR).u64(),
    maxLeverage: r.seek(CUSTODY_MAX_LEVERAGE).u64(),
    cumulativeInterestRate: r.seek(CUSTODY_CUMULATIVE_INTEREST).u128(),
    openFeeBps: r.seek(CUSTODY_OPEN_FEE_BPS).u64(),
    closeFeeBps: r.seek(CUSTODY_CLOSE_FEE_BPS).u64(),
    oracle: r.seek(CUSTODY_ORACLE).key(),
  }
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b

/** Jupiter's fee on a trade of `size`: the flat rate plus a price impact rate that grows with size, rounded up as the program rounds it. */
function tradeFee(custody: CustodyState, size: bigint, flatBps: bigint): bigint {
  const impactBps = custody.impactScalar === 0n ? 0n : ceilDiv(size * BPS, custody.impactScalar)
  return ceilDiv(size * (flatBps + impactBps), BPS)
}

export const openFee = (custody: CustodyState, size: bigint): bigint => tradeFee(custody, size, custody.openFeeBps)
export const closeFee = (custody: CustodyState, size: bigint): bigint => tradeFee(custody, size, custody.closeFeeBps)

/** What a position is worth at `price` before anything Jupiter takes on the way out, as the program values it. */
export function positionValue(position: Position, price: bigint): bigint {
  if (position.entryPrice === 0n) return 0n
  const moved = position.sizeUsd * (price > position.entryPrice ? price - position.entryPrice : position.entryPrice - price)
  if (price > position.entryPrice === (position.side === 'long')) return position.collateralUsd + moved / position.entryPrice
  const lost = ceilDiv(moved, position.entryPrice)
  return position.collateralUsd > lost ? position.collateralUsd - lost : 0n
}

/**
 * What the program judges leverage against when `collateral` is added to a
 * position that cost `cost` and is worth `value`: the lesser of the two, plus
 * the new collateral less the haircut and the open fee on the size added.
 */
export function leverageBacking(cost: bigint, value: bigint, collateral: bigint, fee: bigint): bigint {
  const taken = ceilDiv(collateral * ENTRY_HAIRCUT_BPS, BPS) + fee
  return (cost < value ? cost : value) + (collateral > taken ? collateral - taken : 0n)
}

/**
 * Price at which Jupiter liquidates, 6 dp: the entry price moved by whatever
 * collateral is left after the close fee, the borrow fee owed so far and the
 * margin the venue requires, as a share of size. The borrow fee keeps growing,
 * so this drifts toward the market while the position is open.
 */
export function liquidationPrice(position: Position, custody: CustodyState, collateral: CustodyState): bigint | null {
  if (position.side === null || position.sizeUsd === 0n) return null
  const size = position.sizeUsd
  const closeFee = (size * custody.closeFeeBps) / BPS
  const accrued = collateral.cumulativeInterestRate - position.interestSnapshot
  const borrowFee = accrued > 0n ? (accrued * size) / RATE_SCALE : 0n
  const margin = (size * BPS) / custody.maxLeverage
  const cushion = position.collateralUsd - closeFee - borrowFee - margin
  const move = (cushion * position.entryPrice) / size
  const price = position.side === 'long' ? position.entryPrice - move : position.entryPrice + move
  return price > 0n ? price : 0n
}

export interface PositionView extends Position {
  liquidationPrice: bigint | null
}

/** A position with its liquidation price, or null when the account does not exist. */
export async function readPosition(connection: Connection, address: PublicKey): Promise<PositionView | null> {
  const position = await fetchPosition(connection, address)
  if (!position) return null
  const [custody, collateral] = await connection.getMultipleAccountsInfo([position.custody, position.collateralCustody])
  if (!custody || !collateral) throw new Error('custody accounts of the position are missing')
  return {
    ...position,
    liquidationPrice: liquidationPrice(position, decodeCustody(custody.data), decodeCustody(collateral.data)),
  }
}

export interface Price {
  /** 6 dp. */
  price: bigint
  publishTime: number
}

export function decodePrice(data: Buffer): Price {
  if (!data.subarray(0, 8).equals(FEED_DISCRIMINATOR)) throw new Error('not a price account')
  const r = new Reader(data).seek(FEED_PRICE)
  const raw = r.u64()
  const shift = r.bytes(1).readInt8() + USD_DECIMALS
  const publishTime = r.time()
  return { price: shift >= 0 ? raw * 10n ** BigInt(shift) : raw / 10n ** BigInt(-shift), publishTime }
}

export async function fetchPrice(connection: Connection, oracle: PublicKey): Promise<Price> {
  const account = await connection.getAccountInfo(oracle)
  if (!account || !account.owner.equals(ORACLE_PROGRAM_ID)) throw new Error(`${oracle.toBase58()} is not a price account`)
  return decodePrice(account.data)
}
