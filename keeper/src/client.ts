import { PublicKey } from '@solana/web3.js'
import type { PhoenixExchange, PhoenixMarket } from 'brake-sdk'
import { KEEPER_URL } from './env'

/** Calls the running keeper's control endpoint. */
export async function keeper<T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${KEEPER_URL}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Error(`no keeper at ${KEEPER_URL}; start it with pnpm keeper`)
  })
  const value = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(value.error ?? `keeper answered ${response.status}`)
  return value
}

export interface PriceStatus {
  sol: number
  usdc: number
  mode: string
}

/** The local Phoenix exchange: its SOL price, the maker's quotes and the accounts the SDK is given for it. */
export interface PhoenixStatus {
  sol: number
  mode: 'mirror' | 'held'
  /** Percent the perp price is published above spot. */
  premium: number
  spread: number
  lots: number
  onboarder: string
  collateralMint: string
  globalVault: string
  perpAssetMap: string
  withdrawQueue: string
  lists: string[]
  market: { symbol: string; asset: number; orderbook: string; spline: string; tickSize: number; baseLotDecimals: number }
}

/** What the SDK's Phoenix instructions take in place of mainnet's exchange and market. */
export function phoenixAccounts(status: PhoenixStatus): { exchange: PhoenixExchange; market: PhoenixMarket } {
  const { market } = status
  return {
    exchange: {
      collateralMint: new PublicKey(status.collateralMint),
      globalVault: new PublicKey(status.globalVault),
      perpAssetMap: new PublicKey(status.perpAssetMap),
      withdrawQueue: new PublicKey(status.withdrawQueue),
      lists: status.lists.map((l) => new PublicKey(l)),
    },
    market: {
      asset: BigInt(market.asset),
      orderbook: new PublicKey(market.orderbook),
      spline: new PublicKey(market.spline),
      tickSize: BigInt(market.tickSize),
      baseLotDecimals: market.baseLotDecimals,
    },
  }
}

export interface MarketSummary {
  address: string
  name: string
  end: number
  yesPrice: number
  resolved: boolean
  winner: 'yes' | 'no' | null
}
