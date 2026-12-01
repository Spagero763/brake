use anchor_lang::prelude::*;

#[constant]
pub const VAULT_SEED: &[u8] = b"vault";

#[constant]
pub const AUTHORITY_SEED: &[u8] = b"authority";

pub const DAY: i64 = 86_400;

/// Daily loss buckets. Eight calendar days cover every possible 168 hour span.
pub const WINDOW: usize = 8;

pub const MAX_PERPS: usize = 6;

pub const MAX_BETS: usize = 4;

/// Positions the vault keeps track of in its Phoenix account.
pub const MAX_PHOENIX: usize = 4;

/// What somebody else's collateral bore in a Phoenix account that was written off. No figure
/// exists for it, and no gain is large enough to make it good.
pub const BORNE_UNKNOWN: u64 = u64::MAX;

/// Asked of `phoenix_withdraw`, everything in the account as it stands when the call runs.
#[constant]
pub const WITHDRAW_ALL: u64 = u64::MAX;

/// A share of 10_000 is all of it.
#[constant]
pub const SHARE_ONE: u16 = 10_000;

#[constant]
pub const LOOSEN_DELAY: i64 = 72 * 3_600;

#[constant]
pub const WIPEOUT_LOCK: i64 = 24 * 3_600;

/// A close that returns less than a tenth of what went in is treated as a wipeout.
pub const WIPEOUT_DIVISOR: u64 = 10;

/// Share of position size by which a close may return more than the position
/// was worth when the close was requested.
#[constant]
pub const CLOSE_SLACK_BPS: u64 = 10;

/// Jupiter itself fills on nothing older than five seconds.
pub const MAX_PRICE_AGE: i64 = 10;

/// Least distance a request's price bound must keep from the market on the
/// side that lets a keeper fill it. A request that cannot fill can be parked.
#[constant]
pub const MIN_SLIPPAGE_BPS: u64 = 50;

#[constant]
pub const LEVERAGE_ONE: u32 = 10_000;

/// Share of new collateral allowed for what it loses on the way into a
/// position besides the open fee: the swap into the token a long holds, and
/// a dollar token trading under a dollar.
#[constant]
pub const ENTRY_HAIRCUT_BPS: u64 = 20;

/// The leverage check and the close cap compare token amounts with Jupiter's
/// six decimal dollar figures.
pub const TOKEN_DECIMALS: u8 = 6;

/// Lamports the authority keeps to pay rent for position and request accounts.
#[constant]
pub const RENT_FLOAT: u64 = 20_000_000;
