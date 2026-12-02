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
  claimShare,
  deposit,
  newCounter,
  openVault,
  pause,
  perpClose,
  perpOpen,
  phoenixDeposit,
  phoenixOrder,
  phoenixRegister,
  phoenixSync,
  phoenixWithdraw,
  phoenixWithdrawAll,
  setRules,
  setShare,
  setTrader,
  slippagePrice,
  tokenAddress,
  withdraw,
  type Market,
  type Rules,
  type Side,
  type Vault,
} from 'brake-sdk'
import { priceLimit, type Exchange } from './phoenix'

/** Four times the margin the program asks a price bound to keep, so the price can move before the request lands. */
const SLIPPAGE_BPS = 200

/** Outcome trades cost far more to compute than the default budget. */
export const BET_UNITS = 1_000_000

/** Sized for mainnet's Phoenix, which used about 170,000 units for an order alone. */
const PHOENIX_ORDER_UNITS = 400_000
const PHOENIX_MOVE_UNITS = 200_000
const PLAIN_UNITS = 200_000

/** How far a market quote may move against the trade before it is turned down. */
const QUOTE_TOLERANCE = 0.9

export interface Order {
  ixs: TransactionInstruction[]
  units?: number
}

/**
 * The SDK takes the signer of an owner-only instruction from the vault. Naming whoever is
 * signing there sends the second key's attempt as it is, so the program is the one to refuse it.
 */
const signedBy = (vault: Vault, who: PublicKey): Vault => (who.equals(vault.owner) ? vault : { ...vault, owner: who })

export const create = (owner: PublicKey, rules: Rules): Order => ({ ixs: [openVault(owner, rules)] })

export const putIn = (vault: Vault, who: PublicKey, amount: bigint): Order => ({ ixs: [deposit(vault, who, amount)] })

/** Pays out to the signer's own token account. Only the owner's signature gets it there. */
export function takeOut(vault: Vault, who: PublicKey, amount: bigint): Order {
  const destination = tokenAddress(who, vault.mint)
  const ensure = createAssociatedTokenAccountIdempotentInstruction(who, destination, who, vault.mint)
  return { ixs: [ensure, withdraw(signedBy(vault, who), amount, destination)] }
}

export const changeRules = (vault: Vault, who: PublicKey, rules: Rules): Order => ({ ixs: [setRules(signedBy(vault, who), rules)] })

/** Locks new trades by the owner's own hand. A lock can be made longer, never shorter. */
export const lock = (vault: Vault, who: PublicKey, until: number): Order => ({ ixs: [pause(signedBy(vault, who), until)] })

export function openPosition(vault: Vault, who: PublicKey, side: Side, sizeUsd: bigint, collateral: bigint, price: bigint): Order {
  const priceSlippage = slippagePrice(price, side, true, SLIPPAGE_BPS)
  return { ixs: [perpOpen(vault, who, { custody: SOL, side, sizeUsd, collateral, priceSlippage, counter: newCounter() })] }
}

export function closePosition(vault: Vault, who: PublicKey, position: PublicKey, side: Side, price: bigint): Order {
  const priceSlippage = slippagePrice(price, side, false, SLIPPAGE_BPS)
  return { ixs: [perpClose(vault, who, { position, priceSlippage, counter: newCounter() })] }
}

export const cancel = (vault: Vault, who: PublicKey): Order => ({ ixs: [cancelRequest(vault, who)] })

export function buyOutcome(vault: Vault, who: PublicKey, market: Market, yes: boolean, stake: bigint): Order {
  const price = yes ? market.yesPrice : market.noPrice
  const minOut = BigInt(Math.floor((Number(stake) / price) * QUOTE_TOLERANCE))
  return { ixs: [betBuy(signedBy(vault, who), market, { yes, amount: stake, minOut })], units: BET_UNITS }
}

export const collect = (vault: Vault, who: PublicKey, market: Market): Order => ({ ixs: [betClaim(signedBy(vault, who), market)], units: BET_UNITS })

/** Hands back as many pairs of one YES and one NO as the account holds, for one USDC each. */
export const redeemPairs = (vault: Vault, who: PublicKey, market: Market, pairs: bigint): Order => ({ ixs: [betRedeem(signedBy(vault, who), market, pairs)] })

/** Books what is left of a stake as lost. The market need not have ended. */
export const writeOff = (vault: Vault, who: PublicKey, market: Market): Order => ({ ixs: [betWriteOff(signedBy(vault, who), market)] })

export function sellOutcome(vault: Vault, who: PublicKey, market: Market, yes: boolean, tokens: bigint): Order {
  const price = yes ? market.yesPrice : market.noPrice
  const minOut = BigInt(Math.floor(Number(tokens) * price * QUOTE_TOLERANCE))
  return { ixs: [betSell(signedBy(vault, who), market, { yes, amount: tokens, minOut })], units: BET_UNITS }
}

/** Gives the vault an account at Phoenix. It comes out frozen. */
export const register = (vault: Vault, who: PublicKey, exchange: Exchange): Order => ({
  ixs: [phoenixRegister(signedBy(vault, who), exchange.accounts)],
  units: PHOENIX_MOVE_UNITS,
})

export const moveIn = (vault: Vault, who: PublicKey, amount: bigint, exchange: Exchange): Order => ({
  ixs: [phoenixDeposit(vault, who, amount, exchange.accounts)],
  units: PHOENIX_MOVE_UNITS,
})

export const bringHome = (vault: Vault, who: PublicKey, amount: bigint, exchange: Exchange): Order => ({
  ixs: [phoenixWithdraw(vault, who, amount, exchange.accounts)],
  units: PHOENIX_MOVE_UNITS,
})

/** Everything the Phoenix account holds as the program reads it inside the call, so nothing sent in first keeps it from ending empty. */
export const bringAllHome = (vault: Vault, who: PublicKey, exchange: Exchange): Order => ({
  ixs: [phoenixWithdrawAll(vault, who, exchange.accounts)],
  units: PHOENIX_MOVE_UNITS,
})

/** One market order for the whole size or nothing. `reduceOnly` is a way out: no lock or limit is read for it. */
export function marketOrder(vault: Vault, who: PublicKey, sell: boolean, lots: bigint, reduceOnly: boolean, exchange: Exchange): Order {
  const args = { market: exchange.market, sell, baseLots: lots, minBaseLots: lots, priceLimit: priceLimit(exchange, sell), reduceOnly }
  return { ixs: [phoenixOrder(vault, who, args, exchange.accounts)], units: PHOENIX_ORDER_UNITS }
}

/** Anyone may send it. It books what happened to the Phoenix account outside the program's own calls. */
export const sync = (vault: Vault): Order => ({ ixs: [phoenixSync(vault)], units: PLAIN_UNITS })

/** Names the second key and, in the same transaction, the share of gains it trades for. The owner's own address stands for no second key. */
export function nameSecond(vault: Vault, who: PublicKey, key: PublicKey, shareBps: number): Order {
  const as = signedBy(vault, who)
  return { ixs: shareBps > 0 ? [setTrader(as, key), setShare(as, shareBps)] : [setTrader(as, key)], units: PLAIN_UNITS }
}

export const changeShare = (vault: Vault, who: PublicKey, shareBps: number): Order => ({ ixs: [setShare(signedBy(vault, who), shareBps)], units: PLAIN_UNITS })

/** Pays the second key what it is owed, to its own token account, whoever of the two asks. */
export function claim(vault: Vault, who: PublicKey): Order {
  const destination = tokenAddress(vault.trader, vault.mint)
  const ensure = createAssociatedTokenAccountIdempotentInstruction(who, destination, vault.trader, vault.mint)
  return { ixs: [ensure, claimShare(vault, who)], units: PLAIN_UNITS }
}
