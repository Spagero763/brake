import { PublicKey, type Connection } from '@solana/web3.js'
import { Buffer } from 'buffer'
import { Reader, u64 } from './bytes'
import { PMAMM_ID } from './constants'

const MARKET_DISCRIMINATOR = Buffer.from([219, 190, 213, 55, 0, 227, 198, 154])
const MARKET_SIZE = 443
const NAME_LENGTH = 64
const FRACTION_BITS = 48n

export interface Market {
  address: PublicKey
  /** Creator. Resolves the market and owns the account its share of fees goes to. */
  authority: PublicKey
  id: bigint
  mint: PublicKey
  yesMint: PublicKey
  noMint: PublicKey
  pool: PublicKey
  start: number
  /** Trading stops here. */
  end: number
  name: string
  seeded: boolean
  resolved: boolean
  winner: 'yes' | 'no' | null
  /** Price of one YES token in units of collateral, between 0 and 1. */
  yesPrice: number
  noPrice: number
}

export function marketAddress(id: bigint): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('market'), u64(id)], PMAMM_ID)[0]
}

function ofMarket(seed: string, market: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from(seed), market.toBuffer()], PMAMM_ID)[0]
}

export const yesMintAddress = (market: PublicKey) => ofMarket('yes_mint', market)
export const noMintAddress = (market: PublicKey) => ofMarket('no_mint', market)
export const marketPoolAddress = (market: PublicKey) => ofMarket('vault', market)

export function liquidityAddress(market: PublicKey, provider: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('lp'), market.toBuffer(), provider.toBuffer()], PMAMM_ID)[0]
}

// Abramowitz and Stegun 7.1.26, good to seven places
function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * x)
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
  const erf = 1 - poly * Math.exp(-x * x)
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf)
}

function fixed(raw: bigint): number {
  const whole = raw >> FRACTION_BITS
  const fraction = raw - (whole << FRACTION_BITS)
  return Number(whole) + Number(fraction) / 2 ** Number(FRACTION_BITS)
}

export function decodeMarket(address: PublicKey, data: Buffer): Market {
  if (data.length < MARKET_SIZE || !data.subarray(0, 8).equals(MARKET_DISCRIMINATOR)) {
    throw new Error(`${address.toBase58()} is not a market`)
  }
  const r = new Reader(data).seek(8)
  const authority = r.key()
  const id = r.u64()
  const mint = r.key()
  const yesMint = r.key()
  const noMint = r.key()
  const pool = r.key()
  const start = r.time()
  const end = r.time()
  const depth = fixed(r.i128())
  const reserveYes = fixed(r.i128())
  const reserveNo = fixed(r.i128())
  const accruedAt = r.time()
  r.seek(312)
  const resolved = r.bool()
  const winningSide = r.u8()
  r.u8()
  const name = r.bytes(NAME_LENGTH).toString('utf8').replace(/\0+$/, '')
  const initialBps = r.u16() || 5_000

  // The pool thins with the square root of the time left; the stored reserves date from the last accrual.
  const liquidity = depth * Math.sqrt(Math.max(end - accruedAt, 0))
  const winner = resolved ? (winningSide === 1 ? 'yes' : 'no') : null
  let yesPrice = initialBps / 10_000
  if (winner) yesPrice = winner === 'yes' ? 1 : 0
  else if (liquidity > 0) yesPrice = normalCdf((reserveNo - reserveYes) / liquidity)

  return {
    address,
    authority,
    id,
    mint,
    yesMint,
    noMint,
    pool,
    start,
    end,
    name,
    seeded: depth !== 0,
    resolved,
    winner,
    yesPrice,
    noPrice: 1 - yesPrice,
  }
}

export async function fetchMarket(connection: Connection, address: PublicKey): Promise<Market | null> {
  const account = await connection.getAccountInfo(address)
  return account && account.owner.equals(PMAMM_ID) ? decodeMarket(address, account.data) : null
}

export async function fetchMarkets(connection: Connection): Promise<Market[]> {
  const accounts = await connection.getProgramAccounts(PMAMM_ID, { filters: [{ dataSize: MARKET_SIZE }] })
  return accounts
    .filter(({ account }) => account.data.subarray(0, 8).equals(MARKET_DISCRIMINATOR))
    .map(({ pubkey, account }) => decodeMarket(pubkey, account.data))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}
