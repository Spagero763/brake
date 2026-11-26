import { createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token'
import type { PublicKey, TransactionInstruction } from '@solana/web3.js'
import {
  SOL,
  betBuy,
  betClaim,
  betRedeem,
  betSell,
  betWriteOff,
  cancelRequest,
  deposit,
  newCounter,
  openVault,
  pause,
  perpClose,
  perpOpen,
  setRules,
  setTrader,
  slippagePrice,
  tokenAddress,
  withdraw,
  type Market,
  type Rules,
  type Side,
  type Vault,
} from 'brake-sdk'

/** Four times the margin the program asks a price bound to keep, so the price can move before the request lands. */
const SLIPPAGE_BPS = 200

/** Outcome trades cost far more to compute than the default budget. */
export const BET_UNITS = 1_000_000

/** How far a market quote may move against the trade before it is turned down. */
const QUOTE_TOLERANCE = 0.9

export interface Order {
  ixs: TransactionInstruction[]
  units?: number
}

export const create = (owner: PublicKey, rules: Rules): Order => ({ ixs: [openVault(owner, rules)] })

export const putIn = (vault: Vault, amount: bigint): Order => ({ ixs: [deposit(vault, vault.owner, amount)] })

export function takeOut(vault: Vault, amount: bigint): Order {
  const destination = tokenAddress(vault.owner, vault.mint)
  const ensure = createAssociatedTokenAccountIdempotentInstruction(vault.owner, destination, vault.owner, vault.mint)
  return { ixs: [ensure, withdraw(vault, amount, destination)] }
}

export const changeRules = (vault: Vault, rules: Rules): Order => ({ ixs: [setRules(vault, rules)] })

/** Locks new trades by the owner's own hand. A lock can be made longer, never shorter. */
export const lock = (vault: Vault, until: number): Order => ({ ixs: [pause(vault, until)] })

/** The owner's own address stands for no second key. */
export const changeTrader = (vault: Vault, trader: PublicKey): Order => ({ ixs: [setTrader(vault, trader)] })

export function openPosition(vault: Vault, side: Side, sizeUsd: bigint, collateral: bigint, price: bigint): Order {
  const priceSlippage = slippagePrice(price, side, true, SLIPPAGE_BPS)
  return { ixs: [perpOpen(vault, vault.owner, { custody: SOL, side, sizeUsd, collateral, priceSlippage, counter: newCounter() })] }
}

export function closePosition(vault: Vault, position: PublicKey, side: Side, price: bigint): Order {
  const priceSlippage = slippagePrice(price, side, false, SLIPPAGE_BPS)
  return { ixs: [perpClose(vault, vault.owner, { position, priceSlippage, counter: newCounter() })] }
}

export const cancel = (vault: Vault): Order => ({ ixs: [cancelRequest(vault, vault.owner)] })

export function buyOutcome(vault: Vault, market: Market, yes: boolean, stake: bigint): Order {
  const price = yes ? market.yesPrice : market.noPrice
  const minOut = BigInt(Math.floor((Number(stake) / price) * QUOTE_TOLERANCE))
  return { ixs: [betBuy(vault, market, { yes, amount: stake, minOut })], units: BET_UNITS }
}

export const collect = (vault: Vault, market: Market): Order => ({ ixs: [betClaim(vault, market)], units: BET_UNITS })

/** Hands back as many pairs of one YES and one NO as the account holds, for one USDC each. */
export const redeemPairs = (vault: Vault, market: Market, pairs: bigint): Order => ({ ixs: [betRedeem(vault, market, pairs)] })

/** Books what is left of a stake as lost. The market need not have ended. */
export const writeOff = (vault: Vault, market: Market): Order => ({ ixs: [betWriteOff(vault, market.address)] })

export function sellOutcome(vault: Vault, market: Market, yes: boolean, tokens: bigint): Order {
  const price = yes ? market.yesPrice : market.noPrice
  const minOut = BigInt(Math.floor(Number(tokens) * price * QUOTE_TOLERANCE))
  return { ixs: [betSell(vault, market, { yes, amount: tokens, minOut })], units: BET_UNITS }
}
