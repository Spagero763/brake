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

pub const MAX_PRICE_AGE: i64 = 60;

#[constant]
pub const LEVERAGE_ONE: u32 = 10_000;

/// Lamports the authority keeps to pay rent for position and request accounts.
#[constant]
pub const RENT_FLOAT: u64 = 20_000_000;
