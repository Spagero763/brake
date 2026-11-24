import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from '@solana/web3.js'
import { JUPITER_EVENT_AUTHORITY, JUPITER_ID, PERPETUALS, POOL, USDC, tokenAddress, type Custody, type Located, type Vault } from 'brake-sdk'

const INCREASE = [67, 147, 53, 23, 43, 57, 16, 67]
const INCREASE_WITH_SWAP = [114, 55, 106, 140, 199, 221, 32, 112]
const DECREASE = [185, 161, 114, 175, 96, 148, 3, 170]
const DECREASE_WITH_SWAP = [131, 17, 153, 110, 119, 100, 97, 38]
const CLOSE_REQUEST = [122, 130, 33, 18, 211, 44, 161, 58]
const LIQUIDATE = [64, 176, 88, 51, 168, 188, 156, 175]

/** Jupiter's own refusals that only mean "not yet". */
export const REQUEST_TOO_RECENT = 6042
export const PRICE_TOO_EARLY = 6045

const TRANSFER_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from('transfer_authority')], JUPITER_ID)[0]

const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false })
const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true })

function instruction(discriminator: number[], keys: AccountMeta[]): TransactionInstruction {
  return new TransactionInstruction({ programId: JUPITER_ID, keys, data: Buffer.from(discriminator) })
}

/** Keeper instructions take a custody, its price account twice, then its token account if tokens move. */
function priced(custody: Custody, moves: boolean): AccountMeta[] {
  const accounts = [rw(custody.address), ro(custody.oracle), ro(custody.oracle)]
  if (moves) accounts.push(rw(custody.token))
  return accounts
}

/** A long holds the traded token, so the keeper swaps the USDC through the pool on the way in and out. */
function execution(vault: Vault, { custody, side }: Located, position: PublicKey, request: PublicKey): AccountMeta[] {
  return [
    ro(PERPETUALS),
    rw(POOL),
    rw(request),
    rw(tokenAddress(request, vault.mint)),
    rw(position),
    ...priced(custody, false),
    ...(side === 'long' ? priced(custody, true) : []),
    ...priced(USDC, true),
    ro(TOKEN_PROGRAM_ID),
    ro(JUPITER_EVENT_AUTHORITY),
    ro(JUPITER_ID),
  ]
}

export function increase(keeper: PublicKey, vault: Vault, located: Located, position: PublicKey, request: PublicKey): TransactionInstruction {
  const keys = [{ pubkey: keeper, isSigner: true, isWritable: false }, ...execution(vault, located, position, request)]
  return instruction(located.side === 'long' ? INCREASE_WITH_SWAP : INCREASE, keys)
}

export function decrease(keeper: PublicKey, vault: Vault, located: Located, position: PublicKey, request: PublicKey): TransactionInstruction {
  const keys = [
    { pubkey: keeper, isSigner: true, isWritable: false },
    rw(vault.authority),
    ro(TRANSFER_AUTHORITY),
    ...execution(vault, located, position, request),
  ]
  return instruction(located.side === 'long' ? DECREASE_WITH_SWAP : DECREASE, keys)
}

/** Sends the vault whatever the request holds: proceeds, or the collateral of an open never filled. */
export function closeRequest(keeper: PublicKey, vault: Vault, located: Located, position: PublicKey, request: PublicKey, opening: boolean): TransactionInstruction {
  const keys = [
    { pubkey: keeper, isSigner: true, isWritable: true },
    rw(vault.authority),
    rw(vault.token),
    rw(POOL),
    rw(request),
    rw(tokenAddress(request, vault.mint)),
    ro(position),
    rw(located.custody.address),
    ro(vault.mint),
    ro(TOKEN_PROGRAM_ID),
    ro(SystemProgram.programId),
    ro(ASSOCIATED_TOKEN_PROGRAM_ID),
    // the custody that pays out; the program id stands for none
    opening ? ro(JUPITER_ID) : rw(USDC.address),
    ro(JUPITER_EVENT_AUTHORITY),
    ro(JUPITER_ID),
  ]
  return instruction(CLOSE_REQUEST, keys)
}

export function liquidate(keeper: PublicKey, { custody, side }: Located, position: PublicKey): TransactionInstruction {
  const keys = [
    { pubkey: keeper, isSigner: true, isWritable: false },
    ro(PERPETUALS),
    rw(POOL),
    rw(position),
    ...priced(custody, false),
    ...priced(side === 'long' ? custody : USDC, true),
    ro(JUPITER_EVENT_AUTHORITY),
    ro(JUPITER_ID),
  ]
  return instruction(LIQUIDATE, keys)
}
