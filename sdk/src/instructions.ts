import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from '@solana/web3.js'
import { Buffer } from 'buffer'
import { i64, optionU64, u32, u64, u8 } from './bytes'
import { JUPITER_ID, MARKET_TREASURY, PERPETUALS, PMAMM_ID, POOL, PROGRAM_ID, USDC, USDC_MINT, type Custody } from './constants'
import idl from './idl/brake.json'
import { JUPITER_EVENT_AUTHORITY, SIDE_BYTE, collateralCustody, locatePosition, positionAddress, requestAddress, type Side } from './jupiter'
import type { Market } from './pmamm'
import { authorityAddress, openPerps, tokenAddress, vaultAddress, type Rules, type Vault } from './vault'

type Name = (typeof idl.instructions)[number]['name']

function discriminator(name: Name): Buffer {
  return Buffer.from(idl.instructions.find((ix) => ix.name === name)!.discriminator)
}

const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false })
const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true })
const signer = (pubkey: PublicKey, isWritable = false): AccountMeta => ({ pubkey, isSigner: true, isWritable })

function instruction(name: Name, keys: AccountMeta[], ...args: Buffer[]): TransactionInstruction {
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Buffer.concat([discriminator(name), ...args]) })
}

function rules(value: Rules): Buffer {
  return Buffer.concat([u64(value.weeklyLoss), u32(value.maxLeverageBps)])
}

/**
 * What every instruction that settles the books must be shown: the position
 * of each slot in use, in slot order, then the request still waiting.
 */
export function observed(vault: Vault): AccountMeta[] {
  const accounts = openPerps(vault).map((perp) => ro(perp.position))
  if (vault.pending.kind !== 'none') accounts.push(ro(vault.pending.request))
  return accounts
}

export function openVault(owner: PublicKey, value: Rules, mint: PublicKey = USDC_MINT): TransactionInstruction {
  const vault = vaultAddress(owner)
  const authority = authorityAddress(vault)
  const keys = [
    signer(owner, true),
    rw(vault),
    rw(authority),
    ro(mint),
    rw(tokenAddress(authority, mint)),
    ro(TOKEN_PROGRAM_ID),
    ro(ASSOCIATED_TOKEN_PROGRAM_ID),
    ro(SystemProgram.programId),
  ]
  return instruction('open_vault', keys, rules(value))
}

/**
 * Anyone may deposit, a pending request or not. The tokens come from the
 * depositor's own account unless `source` says otherwise.
 */
export function deposit(vault: Vault, depositor: PublicKey, amount: bigint, source?: PublicKey): TransactionInstruction {
  const keys = [
    signer(depositor),
    rw(vault.address),
    rw(vault.token),
    ro(vault.mint),
    rw(source ?? tokenAddress(depositor, vault.mint)),
    ro(TOKEN_PROGRAM_ID),
  ]
  return instruction('deposit', keys, u64(amount))
}

/** Owner only. Never held back by a lock, the limit or a pending request. */
export function withdraw(vault: Vault, amount: bigint, destination?: PublicKey): TransactionInstruction {
  const keys = [
    signer(vault.owner),
    rw(vault.address),
    ro(vault.authority),
    rw(vault.token),
    ro(vault.mint),
    rw(destination ?? tokenAddress(vault.owner, vault.mint)),
    ro(TOKEN_PROGRAM_ID),
  ]
  return instruction('withdraw', keys, u64(amount))
}

/** Rent handed back to the authority, down to the float open positions still need. Waits for a pending request. */
export function withdrawSol(vault: Vault, lamports: bigint): TransactionInstruction {
  const keys = [signer(vault.owner, true), ro(vault.address), rw(vault.authority), ro(SystemProgram.programId)]
  return instruction('withdraw_sol', keys, u64(lamports))
}

function govern(vault: Vault): AccountMeta[] {
  return [signer(vault.owner), rw(vault.address)]
}

/** Tighter rules apply at once. Looser ones wait out the delay. */
export function setRules(vault: Vault, value: Rules): TransactionInstruction {
  return instruction('set_rules', govern(vault), rules(value))
}

export function setTrader(vault: Vault, trader: PublicKey): TransactionInstruction {
  return instruction('set_trader', govern(vault), trader.toBuffer())
}

/** Locks new risk until `until`. A lock can only be extended. */
export function pause(vault: Vault, until: number): TransactionInstruction {
  return instruction('pause', govern(vault), i64(until))
}

function perpRequest(vault: Vault, who: PublicKey, custody: Custody, side: Side, request: PublicKey): AccountMeta[] {
  return [
    signer(who, true),
    rw(vault.address),
    rw(vault.authority),
    rw(vault.token),
    ro(vault.mint),
    ro(PERPETUALS),
    ro(POOL),
    rw(positionAddress(vault.authority, custody, side)),
    rw(request),
    rw(tokenAddress(request, vault.mint)),
    ro(custody.address),
    ro(collateralCustody(custody, side).address),
    ro(custody.oracle),
    ro(JUPITER_EVENT_AUTHORITY),
    ro(JUPITER_ID),
    ro(TOKEN_PROGRAM_ID),
    ro(ASSOCIATED_TOKEN_PROGRAM_ID),
    ro(SystemProgram.programId),
    ...observed(vault),
  ]
}

export interface PerpOpen {
  custody: Custody
  side: Side
  /** Size to add, 6 dp. */
  sizeUsd: bigint
  /** USDC to put in. It counts against the weekly limit in full. */
  collateral: bigint
  /** Worst price accepted, 6 dp. Refused unless it leaves MIN_SLIPPAGE_BPS on the side that fills. */
  priceSlippage: bigint
  counter: bigint
}

/**
 * Asks Jupiter to open or add to a position. A keeper fills it a few seconds
 * later. `who` is the owner or the trader. Refused while another request
 * waits, and when the market's price cannot be read or is over ten seconds old.
 */
export function perpOpen(vault: Vault, who: PublicKey, open: PerpOpen): TransactionInstruction {
  const position = positionAddress(vault.authority, open.custody, open.side)
  const request = requestAddress(position, open.counter, true)
  // a long holds the traded token, so the keeper swaps the USDC on the way in
  const minOut = open.side === 'long' ? 0n : null
  return instruction(
    'perp_open',
    perpRequest(vault, who, open.custody, open.side, request),
    u8(SIDE_BYTE[open.side]),
    u64(open.sizeUsd),
    u64(open.collateral),
    u64(open.priceSlippage),
    optionU64(minOut),
    u64(open.counter),
  )
}

export interface PerpClose {
  position: PublicKey
  /** Worst price accepted, 6 dp. Refused unless it leaves MIN_SLIPPAGE_BPS on the side that fills. */
  priceSlippage: bigint
  counter: bigint
}

/**
 * Asks Jupiter to close a whole position. Never refused by a lock or a limit,
 * only by another request waiting, a price feed other than the market's own,
 * a price over ten seconds old or a bound no keeper could fill. If Jupiter's
 * accounts can no longer be read the close still goes out, and nothing it
 * returns is counted: the whole cost is booked as lost.
 */
export function perpClose(vault: Vault, who: PublicKey, close: PerpClose): TransactionInstruction {
  const located = locatePosition(vault.authority, close.position)
  if (!located) throw new Error(`${close.position.toBase58()} is not a position of this vault`)
  const request = requestAddress(close.position, close.counter, false)
  return instruction(
    'perp_close',
    perpRequest(vault, who, located.custody, located.side, request),
    u64(close.priceSlippage),
    optionU64(null),
    u64(close.counter),
  )
}

/** Withdraws the request the vault is waiting on. Jupiter allows it once the request has outlived its keepers' window. */
export function cancelRequest(vault: Vault, who: PublicKey): TransactionInstruction {
  const { pending } = vault
  if (pending.kind === 'none') throw new Error('the vault has no request waiting')
  const position = vault.perps[pending.slot].position
  const located = locatePosition(vault.authority, position)
  if (!located) throw new Error(`${position.toBase58()} is not a position of this vault`)
  const keys = [
    signer(who),
    rw(vault.address),
    rw(vault.authority),
    rw(vault.token),
    ro(vault.mint),
    rw(POOL),
    rw(pending.request),
    rw(tokenAddress(pending.request, vault.mint)),
    ro(position),
    rw(located.custody.address),
    // the custody a close would pay from; the program id stands for none
    pending.kind === 'close' ? rw(USDC.address) : ro(JUPITER_ID),
    ro(JUPITER_EVENT_AUTHORITY),
    ro(JUPITER_ID),
    ro(TOKEN_PROGRAM_ID),
    ro(ASSOCIATED_TOKEN_PROGRAM_ID),
    ro(SystemProgram.programId),
    ...observed(vault),
  ]
  return instruction('cancel_request', keys)
}

/** Records what keepers and liquidations did since the vault was last touched. Anyone may send it. */
export function settle(vault: Vault): TransactionInstruction {
  return instruction('settle', [rw(vault.address), ro(vault.authority), ro(vault.token), ...observed(vault)])
}

export interface BetTrade {
  yes: boolean
  /** Buying: USDC to stake. Selling: outcome tokens to sell. */
  amount: bigint
  /** Least to receive: outcome tokens for a buy, USDC for a sell. */
  minOut: bigint
}

function betSwap(vault: Vault, market: Market): AccountMeta[] {
  return [
    signer(vault.owner, true),
    rw(vault.address),
    rw(vault.authority),
    rw(vault.token),
    ro(vault.mint),
    rw(market.address),
    rw(market.yesMint),
    rw(market.noMint),
    rw(market.pool),
    rw(tokenAddress(vault.authority, market.yesMint)),
    rw(tokenAddress(vault.authority, market.noMint)),
    rw(tokenAddress(MARKET_TREASURY, market.mint)),
    rw(tokenAddress(market.authority, market.mint)),
    ro(PMAMM_ID),
    ro(TOKEN_PROGRAM_ID),
    ro(ASSOCIATED_TOKEN_PROGRAM_ID),
    ro(SystemProgram.programId),
    ...observed(vault),
  ]
}

function betArgs(trade: BetTrade): Buffer[] {
  return [u8(trade.yes ? 1 : 0), u64(trade.amount), u64(trade.minOut)]
}

/** Owner only. The stake counts against the weekly limit in full. Waits while a perps request does. */
export function betBuy(vault: Vault, market: Market, trade: BetTrade): TransactionInstruction {
  return instruction('bet_buy', betSwap(vault, market), ...betArgs(trade))
}

/** Owner only. Never refused by a lock or a limit. */
export function betSell(vault: Vault, market: Market, trade: BetTrade): TransactionInstruction {
  return instruction('bet_sell', betSwap(vault, market), ...betArgs(trade))
}

/** Collects on a resolved market. */
export function betClaim(vault: Vault, market: Market): TransactionInstruction {
  const keys = [
    signer(vault.owner, true),
    rw(vault.address),
    rw(vault.authority),
    rw(vault.token),
    ro(vault.mint),
    ro(market.address),
    rw(market.yesMint),
    rw(market.noMint),
    rw(market.pool),
    rw(tokenAddress(vault.authority, market.yesMint)),
    rw(tokenAddress(vault.authority, market.noMint)),
    ro(PMAMM_ID),
    ro(TOKEN_PROGRAM_ID),
    ro(SystemProgram.programId),
    ...observed(vault),
  ]
  return instruction('bet_claim', keys)
}

/**
 * Hands `pairs` YES and as many NO back to the market for one unit each, in
 * any state of the market. Owner only. Never refused by a lock or a limit.
 */
export function betRedeem(vault: Vault, market: Market, pairs: bigint): TransactionInstruction {
  const keys = [
    signer(vault.owner, true),
    rw(vault.address),
    rw(vault.authority),
    rw(vault.token),
    ro(vault.mint),
    ro(market.address),
    rw(market.yesMint),
    rw(market.noMint),
    rw(market.pool),
    rw(tokenAddress(vault.authority, market.yesMint)),
    rw(tokenAddress(vault.authority, market.noMint)),
    ro(PMAMM_ID),
    ro(TOKEN_PROGRAM_ID),
  ]
  return instruction('bet_redeem', keys, u64(pairs))
}

/**
 * Books what is left of the stake on a market as lost, at any time. Before
 * the market ends the tokens the vault bought are burned with it; after the
 * end they stay, and whatever they pay later is not counted.
 */
export function betWriteOff(vault: Vault, market: Market): TransactionInstruction {
  const keys = [
    signer(vault.owner, true),
    rw(vault.address),
    ro(vault.authority),
    ro(market.address),
    rw(market.yesMint),
    rw(market.noMint),
    rw(tokenAddress(vault.authority, market.yesMint)),
    rw(tokenAddress(vault.authority, market.noMint)),
    ro(TOKEN_PROGRAM_ID),
  ]
  return instruction('bet_write_off', keys)
}
