import { PublicKey } from '@solana/web3.js'
import { priceToTicks, type PhoenixExchange, type PhoenixMarket, type PhoenixPosition } from 'brake-sdk'
import { useCallback, useEffect, useState } from 'react'
import { useCluster, type Cluster, type ClusterId } from './cluster'
import { keeper } from './keeper'

/** The local Phoenix exchange as the keeper describes it. */
export interface PhoenixStatus {
  /** SOL at Phoenix, dollars. */
  sol: number
  mode: 'mirror' | 'held'
  /** Percent the perp price is published above spot. */
  premium: number
  /** The maker's quotes: `lots` hundredths of a SOL at `spread` dollars either side, and a quarter more at five times that. */
  spread: number
  lots: number
  /** The stand-in for the key Phoenix holds that activates every new account. */
  onboarder: string
  collateralMint: string
  globalVault: string
  perpAssetMap: string
  withdrawQueue: string
  lists: string[]
  market: { symbol: string; asset: number; orderbook: string; spline: string; tickSize: number; baseLotDecimals: number }
}

export interface Exchange {
  status: PhoenixStatus
  /** What the SDK's Phoenix instructions take in place of mainnet's accounts. */
  accounts: PhoenixExchange
  market: PhoenixMarket
}

function exchangeOf(status: PhoenixStatus): Exchange {
  const { market } = status
  return {
    status,
    accounts: {
      collateralMint: new PublicKey(status.collateralMint),
      globalVault: new PublicKey(status.globalVault),
      perpAssetMap: new PublicKey(status.perpAssetMap),
      withdrawQueue: new PublicKey(status.withdrawQueue),
      lists: status.lists.map((list) => new PublicKey(list)),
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

// SOL on the local exchange, as the test setup Phoenix publishes sets it. The keeper does not serve these.
export const INITIAL_MARGIN = 0.05
export const MAINTENANCE_MARGIN = 0.025
export const TAKER_FEE = 0.00035

const POLL_MS = 2_000

export interface ExchangeFeed {
  /** Null until the keeper has answered. */
  exchange: Exchange | null
  /** Why the keeper could not be asked, when it could not. */
  down: string | null
  /** Takes the status a control was answered with, without waiting for the next poll. */
  take(status: PhoenixStatus): void
}

/** Polls the keeper for the local exchange. On a chain with no Phoenix desk it asks nothing. */
export function useExchange(): ExchangeFeed {
  const { cluster } = useCluster()
  // what was read is kept with the chain it was read from, so one chain's exchange is never shown for another
  const [read, setRead] = useState<{ on: ClusterId; exchange: Exchange | null; down: string | null } | null>(null)
  const on = cluster.id
  const take = useCallback((status: PhoenixStatus) => setRead({ on, exchange: exchangeOf(status), down: null }), [on])

  useEffect(() => {
    if (!cluster.phoenix) return
    let live = true
    const ask = async () => {
      try {
        const status = await keeper<PhoenixStatus>(cluster, '/phoenix')
        if (live) take(status)
      } catch (e) {
        // the last answer stays on show, marked as no longer fresh
        if (live) setRead((last) => ({ on: cluster.id, exchange: last?.on === cluster.id ? last.exchange : null, down: (e as Error).message }))
      }
    }
    void ask()
    const timer = setInterval(ask, POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [cluster, take])

  const current = read?.on === on ? read : null
  return { exchange: current?.exchange ?? null, down: current?.down ?? null, take }
}

export const priceTo = (cluster: Cluster, usd: number) => keeper<PhoenixStatus>(cluster, '/phoenix/price', { set: usd })
export const priceBy = (cluster: Cluster, percent: number) => keeper<PhoenixStatus>(cluster, '/phoenix/price', { shock: percent })
export const priceFollow = (cluster: Cluster) => keeper<PhoenixStatus>(cluster, '/phoenix/price', { mirror: true })
export const quotesTo = (cluster: Cluster, lots: number, spread: number) => keeper<PhoenixStatus>(cluster, '/phoenix/quotes', { lots, spread })
export const activate = (cluster: Cluster, vault: PublicKey) => keeper<{ signature: string }>(cluster, '/phoenix/activate', { vault: vault.toBase58() })

export interface Liquidation {
  liquidated: boolean
  /** Phoenix's own words when it would not. */
  reason?: string
  /** The key that tried: the keeper's, which has no account at Phoenix and no permission from it. */
  by: string
}

export const liquidate = (cluster: Cluster, vault: PublicKey) => keeper<Liquidation>(cluster, '/phoenix/liquidate', { vault: vault.toBase58() })

/** A position in the units a person reads. */
export interface Holding {
  long: boolean
  /** Size in base lots, unsigned. */
  lots: bigint
  coins: number
  /** Dollars a coin, averaged over the fills that built it. */
  entry: number
  /** What it cost to enter, in token base units. */
  cost: bigint
}

export const lotsOf = (market: PhoenixMarket, coins: number): bigint => BigInt(Math.round(coins * 10 ** market.baseLotDecimals))

export const coinsOf = (market: PhoenixMarket, lots: bigint): number => Number(lots) / 10 ** market.baseLotDecimals

export function holding(market: PhoenixMarket, position: PhoenixPosition): Holding {
  const lots = position.base < 0n ? -position.base : position.base
  const cost = position.quote < 0n ? -position.quote : position.quote
  const coins = coinsOf(market, lots)
  return { long: position.base > 0n, lots, coins, entry: coins > 0 ? Number(cost) / 1e6 / coins : 0, cost }
}

/** What the position has made or lost at `price`, in dollars, before fees and funding. */
export const result = (held: Holding, price: number): number => (held.long ? 1 : -1) * held.coins * (price - held.entry)

export interface Band {
  /** Where Phoenix starts to liquidate: the account is worth less than its maintenance margin. */
  liquidation: number
  /** Where the account is worth nothing. Past it Phoenix rejects a liquidation by market order. */
  zero: number
}

/**
 * The prices between which Phoenix liquidates, estimated from the entry and the collateral in the
 * account. Fees and funding move it a little. Null when no price above zero gets there.
 */
export function liquidationBand(held: Holding, collateral: number): Band | null {
  if (held.coins === 0) return null
  const notional = held.coins * held.entry
  const sign = held.long ? 1 : -1
  const liquidation = (notional - sign * collateral) / (held.coins * (1 - sign * MAINTENANCE_MARGIN))
  const zero = held.entry - (sign * collateral) / held.coins
  return liquidation > 0 ? { liquidation, zero: Math.max(0, zero) } : null
}

export interface Fill {
  /** Average price over the maker's levels the order would take. */
  price: number
  /** False when the order is larger than everything the maker quotes on that side. */
  whole: boolean
}

/** What a market order of `lots` would pay against the maker's two levels. */
export function fillFor(status: PhoenixStatus, sell: boolean, lots: bigint): Fill {
  const sign = sell ? -1 : 1
  const near = BigInt(status.lots)
  const far = (near * 5n) / 4n
  const first = lots < near ? lots : near
  const second = lots - first < far ? lots - first : far
  const taken = first + second
  if (taken === 0n) return { price: status.sol + sign * status.spread, whole: lots === 0n }
  const paid = Number(first) * (status.sol + sign * status.spread) + Number(second) * (status.sol + sign * status.spread * 5)
  return { price: paid / Number(taken), whole: taken === lots }
}

/** The worst price a market order accepts: through both of the maker's levels, and at least a dollar. */
export function priceLimit(exchange: Exchange, sell: boolean): bigint {
  const { status, market } = exchange
  const through = Math.max(1, status.spread * 5 + 0.5)
  return priceToTicks(market, Math.max(0.01, status.sol + (sell ? -through : through)))
}
