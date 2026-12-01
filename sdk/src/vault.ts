import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import { PublicKey, type Connection } from '@solana/web3.js'
import { Buffer } from 'buffer'
import { Reader } from './bytes'
import { DAY, MAX_BETS, MAX_PERPS, MAX_PHOENIX, PROGRAM_ID, USDC_MINT, WINDOW } from './constants'
import idl from './idl/brake.json'

const VAULT_DISCRIMINATOR = Buffer.from(idl.accounts.find((a) => a.name === 'Vault')!.discriminator)
const VAULT_SIZE = 1055

/** What `Phoenix.borne` reads after a write-off: nothing the account makes is counted until it has been emptied. */
export const BORNE_UNKNOWN = (1n << 64n) - 1n

export interface Rules {
  /** Most the vault may lose in any seven days, in token base units. */
  weeklyLoss: bigint
  /** 10_000 is 1x. */
  maxLeverageBps: number
}

export type PendingKind = 'none' | 'open' | 'close'

export interface Pending {
  kind: PendingKind
  slot: number
  request: PublicKey
  amount: bigint
  requestedAt: number
  expectedSize: bigint
  /**
   * Close: the token balance when the close was asked for, moved since by whatever the
   * program itself put in or took out. Below zero once more has left than was there.
   */
  mark: bigint
  /** Close: the most that may count as coming back. Zero when the price could not be read. */
  cap: bigint
}

export interface Perp {
  position: PublicKey
  /** Collateral sent to the position and not yet returned or written off. */
  cost: bigint
}

export interface Bet {
  market: PublicKey
  cost: bigint
  yes: bigint
  no: bigint
}

export interface PhoenixPosition {
  /** Phoenix's number for the market. */
  asset: bigint
  /** Base lots, negative for a short. */
  base: bigint
  /** What the position cost to enter, signed against `base`. */
  quote: bigint
  /** Funding Phoenix has settled on the position since it was opened. */
  funding: bigint
}

export interface Phoenix {
  /** The vault's trader account at Phoenix. The default key until one is registered. */
  trader: PublicKey
  /** Where the authority holds the token Phoenix takes as collateral, on its way in and out. */
  token: PublicKey
  /** Moved in and not yet returned or written off. Counted in `atRisk`. */
  reserved: bigint
  /** What the program can account for of the collateral in the trader account. */
  book: bigint
  /**
   * What a write-off found still in the account, up to what the vault had counted there.
   * Counted in `atRisk` until it is out, and booked as lost once, in the losses of `heldDay`.
   */
  held: bigint
  /** The positions as the program last left them, in order of asset. */
  positions: PhoenixPosition[]
  /** The account could not be read the last time the program looked. */
  blind: boolean
  /** The day, in days since the epoch, whose losses carry what is `held`. */
  heldDay: number
  /**
   * Losses the book could not hold, so that something else in the account bore them. A gain
   * makes this good before any of it is the vault's. `BORNE_UNKNOWN` after a write-off.
   */
  borne: bigint
}

export interface Funded {
  /** The second key's share of what its trading on Phoenix brings home. 10_000 is all of it. */
  shareBps: number
  /** Accrued and not yet paid. The vault's token balance cannot be taken below it. */
  owed: bigint
  /** What Phoenix has returned, as counted, less what was sent. */
  banked: bigint
  /** The most `banked` has been. */
  high: bigint
}

export interface Vault {
  address: PublicKey
  authority: PublicKey
  owner: PublicKey
  trader: PublicKey
  mint: PublicKey
  token: PublicKey
  bump: number
  authorityBump: number
  rules: Rules
  queued: Rules
  queuedAt: number
  day: number
  losses: bigint[]
  atRisk: bigint
  lockedUntil: number
  pending: Pending
  /** One entry per slot. A slot is in use when its cost is above zero. */
  perps: Perp[]
  /** One entry per slot. A slot is in use when its market is set. */
  bets: Bet[]
  phoenix: Phoenix
  funded: Funded
}

export function vaultAddress(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('vault'), owner.toBuffer()], PROGRAM_ID)[0]
}

/** Holds no data. Owns the vault's tokens and its positions. */
export function authorityAddress(vault: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('authority'), vault.toBuffer()], PROGRAM_ID)[0]
}

/** The associated token account of any owner, program-derived ones included. */
export function tokenAddress(owner: PublicKey, mint: PublicKey = USDC_MINT): PublicKey {
  return getAssociatedTokenAddressSync(mint, owner, true)
}

function readRules(r: Reader): Rules {
  return { weeklyLoss: r.u64(), maxLeverageBps: r.u32() }
}

const PENDING_KINDS: PendingKind[] = ['none', 'open', 'close']

export function decodeVault(address: PublicKey, data: Buffer): Vault {
  if (!data.subarray(0, 8).equals(VAULT_DISCRIMINATOR)) throw new Error(`${address.toBase58()} is not a vault`)
  const r = new Reader(data).seek(8)
  const owner = r.key()
  const trader = r.key()
  const mint = r.key()
  const token = r.key()
  const bump = r.u8()
  const authorityBump = r.u8()
  const rules = readRules(r)
  const queued = readRules(r)
  const queuedAt = r.time()
  const day = r.time()
  const losses = Array.from({ length: WINDOW }, () => r.u64())
  const atRisk = r.u64()
  const lockedUntil = r.time()
  const pending: Pending = {
    kind: PENDING_KINDS[r.u8()] ?? 'none',
    slot: r.u8(),
    request: r.key(),
    amount: r.u64(),
    requestedAt: r.time(),
    expectedSize: r.u64(),
    mark: r.i64(),
    cap: r.u64(),
  }
  const perps = Array.from({ length: MAX_PERPS }, () => ({ position: r.key(), cost: r.u64() }))
  const bets = Array.from({ length: MAX_BETS }, () => ({ market: r.key(), cost: r.u64(), yes: r.u64(), no: r.u64() }))
  const phoenix: Phoenix = {
    trader: r.key(),
    token: r.key(),
    reserved: r.u64(),
    book: r.u64(),
    held: r.u64(),
    positions: Array.from({ length: MAX_PHOENIX }, () => ({ asset: r.u64(), base: r.i64(), quote: r.i64(), funding: r.i64() })),
    blind: r.bool(),
    heldDay: r.time(),
    borne: r.u64(),
  }
  const funded: Funded = { shareBps: r.u16(), owed: r.u64(), banked: r.i64(), high: r.i64() }
  return {
    address,
    authority: authorityAddress(address),
    owner,
    trader,
    mint,
    token,
    bump,
    authorityBump,
    rules,
    queued,
    queuedAt,
    day,
    losses,
    atRisk,
    lockedUntil,
    pending,
    perps,
    bets,
    phoenix,
    funded,
  }
}

export async function fetchVault(connection: Connection, address: PublicKey): Promise<Vault | null> {
  const account = await connection.getAccountInfo(address)
  return account && account.owner.equals(PROGRAM_ID) ? decodeVault(address, account.data) : null
}

export async function fetchVaults(connection: Connection): Promise<Vault[]> {
  const accounts = await connection.getProgramAccounts(PROGRAM_ID, { filters: [{ dataSize: VAULT_SIZE }] })
  return accounts
    .filter(({ account }) => account.data.subarray(0, 8).equals(VAULT_DISCRIMINATOR))
    .map(({ pubkey, account }) => decodeVault(pubkey, account.data))
}

export function openPerps(vault: Vault): (Perp & { slot: number })[] {
  return vault.perps.map((perp, slot) => ({ ...perp, slot })).filter((perp) => perp.cost > 0n)
}

export function openBets(vault: Vault): (Bet & { slot: number })[] {
  return vault.bets.map((bet, slot) => ({ ...bet, slot })).filter((bet) => !bet.market.equals(PublicKey.default))
}

export interface VaultView {
  /** Rules in force at the time of the view. */
  rules: Rules
  /** Losses booked inside the seven day window. */
  lost: bigint
  /** How much more may be put at risk. */
  room: bigint
  locked: boolean
  lockSeconds: number
  /** Looser rules that are waiting, if any. */
  queued: Rules | null
  queuedSeconds: number | null
  /** The Phoenix leg by the program's own books, or null while no account is registered. */
  phoenix: {
    book: bigint
    reserved: bigint
    /** Gains still in Phoenix. They must fit under the limit, or come home, before more is risked there. */
    winnings: bigint
    /** Left in an account that was written off. At risk until it is withdrawn. */
    held: bigint
    /**
     * Losses the book could not hold and something else in the account bore. While it is above
     * zero the account takes no new risk: `phoenix_deposit` and orders that add risk are refused
     * with `PhoenixOverdrawn` until a gain has made it good or the account has been emptied.
     */
    borne: bigint
    /**
     * False after a write-off, until the account has been emptied: what it makes meanwhile
     * comes home as plain balance and is not counted.
     */
    counting: boolean
    positions: PhoenixPosition[]
  } | null
  /** The second key's share of banked Phoenix gains, and what it is owed now. */
  shareBps: number
  owed: bigint
}

/**
 * The account only changes when an instruction touches it. This reads it as
 * the program would at `now`: queued rules that have waited long enough are
 * in force and loss days that have aged out no longer count.
 */
export function viewVault(vault: Vault, now: number): VaultView {
  const waiting = vault.queuedAt !== 0 && now < vault.queuedAt
  const rules = vault.queuedAt !== 0 && !waiting ? vault.queued : vault.rules

  const losses = [...vault.losses]
  const today = Math.floor(now / DAY)
  for (let step = 1; step <= Math.min(today - vault.day, WINDOW); step++) {
    losses[(((vault.day + step) % WINDOW) + WINDOW) % WINDOW] = 0n
  }
  // what a write-off left in Phoenix stays booked while it is there
  const carried = today > vault.day && today - vault.phoenix.heldDay >= WINDOW ? vault.phoenix.held : 0n
  const lost = losses.reduce((sum, day) => sum + day, carried)
  const used = lost + vault.atRisk
  const lockSeconds = Math.max(0, vault.lockedUntil - now)

  return {
    rules,
    lost,
    room: rules.weeklyLoss > used ? rules.weeklyLoss - used : 0n,
    locked: lockSeconds > 0,
    lockSeconds,
    queued: waiting ? vault.queued : null,
    queuedSeconds: waiting ? vault.queuedAt - now : null,
    phoenix: vault.phoenix.trader.equals(PublicKey.default)
      ? null
      : {
          book: vault.phoenix.book,
          reserved: vault.phoenix.reserved,
          winnings: vault.phoenix.book - vault.phoenix.reserved,
          held: vault.phoenix.held,
          borne: vault.phoenix.borne,
          counting: vault.phoenix.borne !== BORNE_UNKNOWN,
          positions: vault.phoenix.positions.filter((p) => p.base !== 0n || p.quote !== 0n),
        },
    shareBps: vault.funded.shareBps,
    owed: vault.funded.owed,
  }
}
