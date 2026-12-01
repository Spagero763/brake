import { PublicKey } from '@solana/web3.js'
import idl from './idl/brake.json'

export const PROGRAM_ID = new PublicKey(idl.address)
export const JUPITER_ID = new PublicKey('PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu')
export const PMAMM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y')
export const ORACLE_PROGRAM_ID = new PublicKey('DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e')

export const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
export const USDC_DECIMALS = 6

export const PERPETUALS = new PublicKey('H4ND9aYttUVLFmNypZqLjZ52FYiGvdEB45GmwNoKEjTj')
export const POOL = new PublicKey('5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq')

export interface Custody {
  address: PublicKey
  oracle: PublicKey
  token: PublicKey
}

export const SOL: Custody = {
  address: new PublicKey('7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz'),
  oracle: new PublicKey('FYq2BWQ1V5P1WFBqr3qB2Kb5yHVvSv7upzKodgQE5zXh'),
  token: new PublicKey('BUvduFTd2sWFagCunBPLupG8fBTJqweLw9DuhruNFSCm'),
}

export const USDC: Custody = {
  address: new PublicKey('G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa'),
  oracle: new PublicKey('6Jp2xZUTWdDD2ZyUPRzeMdc6AFQ5K3pFgZxk2EijfjnM'),
  token: new PublicKey('WzWUoCmtVv7eqAbU3BfKPU3fhLP6CXR8NCJH78UK9VS'),
}

/** Markets a vault can trade. Every position is funded and settled in USDC. */
export const TRADED: Custody[] = [SOL]

/** Owner of the account that takes the market program's half of every fee. */
export const MARKET_TREASURY = new PublicKey('4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph')

export const DAY = 86_400
export const WINDOW = 8
export const MAX_PERPS = 6
export const MAX_BETS = 4
export const MAX_PHOENIX = 4
export const SHARE_ONE = 10_000
/** As the amount of `phoenix_withdraw`: everything in the account, read inside the call. */
export const WITHDRAW_ALL = 0xffff_ffff_ffff_ffffn
export const LOOSEN_DELAY = 72 * 3_600
export const WIPEOUT_LOCK = 24 * 3_600
export const LEVERAGE_ONE = 10_000
export const RENT_FLOAT = 20_000_000n

/** The program refuses a request whose price bound sits closer to its own read of the market than this. */
export const MIN_SLIPPAGE_BPS = 50

/** Share of new collateral the leverage check sets aside for what the way into a position costs besides the open fee. */
export const ENTRY_HAIRCUT_BPS = 20n

/** Jupiter's keepers give up on a request after this many seconds. */
export const REQUEST_LIFETIME = 45
