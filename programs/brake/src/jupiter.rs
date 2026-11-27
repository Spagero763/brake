//! The two Jupiter Perps instructions a program-owned account can call, and
//! the one account it has to read back. Jupiter publishes no crate for these.

use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::invoke_signed,
    },
};

use crate::error::BrakeError;

pub const ID: Pubkey = pubkey!("PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu");

const CREATE_INCREASE_REQUEST: [u8; 8] = [184, 85, 199, 24, 105, 171, 156, 56];
const CREATE_DECREASE_REQUEST: [u8; 8] = [74, 198, 195, 86, 193, 99, 1, 79];
const CLOSE_REQUEST: [u8; 8] = [122, 130, 33, 18, 211, 44, 161, 58];

const POSITION_DISCRIMINATOR: [u8; 8] = [170, 188, 143, 228, 122, 64, 247, 208];
const POSITION_OWNER: usize = 8;
const POSITION_CUSTODY: usize = 72;
const POSITION_COLLATERAL_CUSTODY: usize = 104;
const POSITION_UPDATE_TIME: usize = 144;
const POSITION_SIDE: usize = 152;
const POSITION_PRICE: usize = 153;
const POSITION_SIZE_USD: usize = 161;
const POSITION_COLLATERAL_USD: usize = 169;
const POSITION_INTEREST_SNAPSHOT: usize = 185;
const POSITION_LEN: usize = 201;

const CUSTODY_DISCRIMINATOR: [u8; 8] = [1, 184, 48, 81, 93, 131, 63, 145];
const CUSTODY_IMPACT_SCALAR: usize = 151;
const CUSTODY_CUMULATIVE_INTEREST: usize = 262;
const CUSTODY_OPEN_FEE_BPS: usize = 296;
const CUSTODY_CLOSE_FEE_BPS: usize = 304;
const CUSTODY_ORACLE: usize = 384;

/// Jupiter keeps its running interest rate per unit of size at this scale.
const INTEREST_SCALE: u128 = 1_000_000_000;

pub const ORACLE_PROGRAM: Pubkey = pubkey!("DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e");
const FEED_DISCRIMINATOR: [u8; 8] = [112, 249, 139, 217, 215, 208, 249, 54];
const FEED_PRICE: usize = 168;
const FEED_EXPO: usize = 176;
const FEED_TIMESTAMP: usize = 177;
const FEED_LEN: usize = 185;

const USD_DECIMALS: i32 = 6;

pub const LONG: u8 = 1;
pub const SHORT: u8 = 2;

const REQUEST_INCREASE: u8 = 1;
const REQUEST_DECREASE: u8 = 2;

pub fn position_address(owner: &Pubkey, pool: &Pubkey, custody: &Pubkey, collateral_custody: &Pubkey, side: u8) -> Pubkey {
    Pubkey::find_program_address(
        &[b"position", owner.as_ref(), pool.as_ref(), custody.as_ref(), collateral_custody.as_ref(), &[side]],
        &ID,
    )
    .0
}

pub fn request_address(position: &Pubkey, counter: u64, opening: bool) -> Pubkey {
    let kind = if opening { REQUEST_INCREASE } else { REQUEST_DECREASE };
    Pubkey::find_program_address(&[b"position_request", position.as_ref(), &counter.to_le_bytes(), &[kind]], &ID).0
}

fn u64_at(data: &[u8], at: usize) -> u64 {
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&data[at..at + 8]);
    u64::from_le_bytes(bytes)
}

fn u128_at(data: &[u8], at: usize) -> u128 {
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&data[at..at + 16]);
    u128::from_le_bytes(bytes)
}

fn key_at(data: &[u8], at: usize) -> Pubkey {
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&data[at..at + 32]);
    Pubkey::new_from_array(bytes)
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Position {
    pub custody: Pubkey,
    pub collateral_custody: Pubkey,
    pub update_time: i64,
    pub side: u8,
    pub price: u64,
    pub size_usd: u64,
    pub collateral_usd: u64,
    /// The collateral custody's running interest rate when the position last
    /// settled what it owed.
    pub interest_snapshot: u128,
}

/// A position as Jupiter holds it, or all zeroes when the account does not
/// exist yet. Rejects accounts that are not this owner's position.
pub fn read_position(account: &AccountInfo, owner: &Pubkey) -> Result<Position> {
    if account.owner != &ID || account.data_is_empty() {
        return Ok(Position::default());
    }
    let data = account.try_borrow_data()?;
    require!(data.len() >= POSITION_LEN, BrakeError::InvalidPosition);
    require!(data[..8] == POSITION_DISCRIMINATOR, BrakeError::InvalidPosition);
    require!(data[POSITION_OWNER..POSITION_OWNER + 32] == owner.to_bytes(), BrakeError::InvalidPosition);
    Ok(Position {
        custody: key_at(&data, POSITION_CUSTODY),
        collateral_custody: key_at(&data, POSITION_COLLATERAL_CUSTODY),
        update_time: u64_at(&data, POSITION_UPDATE_TIME) as i64,
        side: data[POSITION_SIDE],
        price: u64_at(&data, POSITION_PRICE),
        size_usd: u64_at(&data, POSITION_SIZE_USD),
        collateral_usd: u64_at(&data, POSITION_COLLATERAL_USD),
        interest_snapshot: u128_at(&data, POSITION_INTEREST_SNAPSHOT),
    })
}

/// The borrow fee a position owes: what the custody holding its collateral
/// has charged per unit of size since the position last settled up. The
/// custody moves its rate only when someone trades on it, so this can trail
/// what a close will take by whatever has accrued since the last trade.
/// `None` when the custody no longer has the layout this program knows.
pub fn borrow_fee(collateral_custody: &AccountInfo, position: &Position) -> Result<Option<u64>> {
    require_keys_eq!(collateral_custody.key(), position.collateral_custody, BrakeError::WrongAccount);
    if collateral_custody.owner != &ID {
        return Ok(None);
    }
    let data = collateral_custody.try_borrow_data()?;
    if data.len() < CUSTODY_CUMULATIVE_INTEREST + 16 || data[..8] != CUSTODY_DISCRIMINATOR {
        return Ok(None);
    }
    let accrued = u128_at(&data, CUSTODY_CUMULATIVE_INTEREST).saturating_sub(position.interest_snapshot);
    let fee = accrued.saturating_mul(position.size_usd as u128) / INTEREST_SCALE;
    Ok(Some(u64::try_from(fee).unwrap_or(u64::MAX)))
}

pub struct Market {
    /// Price Jupiter trades this market at, in 6 dp.
    pub price: u64,
    open_fee_bps: u64,
    close_fee_bps: u64,
    impact_scalar: u64,
}

impl Market {
    /// Jupiter's fee on `size`: the flat rate plus a price impact rate that
    /// grows with the size traded, rounded up to a whole basis point.
    fn fee(&self, size: u64, flat_bps: u64) -> u64 {
        let size = size as u128;
        let impact_bps = match self.impact_scalar {
            0 => 0,
            scalar => (size * 10_000).div_ceil(scalar as u128),
        };
        let fee = (size * (flat_bps as u128 + impact_bps)).div_ceil(10_000);
        u64::try_from(fee).unwrap_or(u64::MAX)
    }

    pub fn open_fee(&self, size: u64) -> u64 {
        self.fee(size, self.open_fee_bps)
    }

    pub fn close_fee(&self, size: u64) -> u64 {
        self.fee(size, self.close_fee_bps)
    }

    /// Whether `bound`, the worst price a request accepts, leaves a keeper
    /// room to fill it: a buy must tolerate a price above the market by the
    /// margin, a sell one below it.
    pub fn fillable(&self, buying: bool, bound: u64) -> bool {
        let margin = (self.price as u128 * crate::constants::MIN_SLIPPAGE_BPS as u128).div_ceil(10_000);
        if buying {
            bound as u128 >= self.price as u128 + margin
        } else {
            bound as u128 <= (self.price as u128).saturating_sub(margin)
        }
    }
}

/// Jupiter's price and fees for a market. The feed must be the one the
/// custody itself names, so a caller cannot substitute another, and its price
/// must be fresh: both are errors, and the caller can ask again. `None` is
/// kept for a custody or a feed that no longer has the owner, tag or length
/// this program knows, which no caller can bring about.
pub fn read_market(custody: &AccountInfo, feed: &AccountInfo, now: i64) -> Result<Option<Market>> {
    if custody.owner != &ID {
        return Ok(None);
    }
    let (open_fee_bps, close_fee_bps, impact_scalar) = {
        let data = custody.try_borrow_data()?;
        if data.len() < CUSTODY_ORACLE + 32 || data[..8] != CUSTODY_DISCRIMINATOR {
            return Ok(None);
        }
        require_keys_eq!(feed.key(), key_at(&data, CUSTODY_ORACLE), BrakeError::InvalidOracle);
        (
            u64_at(&data, CUSTODY_OPEN_FEE_BPS),
            u64_at(&data, CUSTODY_CLOSE_FEE_BPS),
            u64_at(&data, CUSTODY_IMPACT_SCALAR),
        )
    };
    if feed.owner != &ORACLE_PROGRAM {
        return Ok(None);
    }
    let data = feed.try_borrow_data()?;
    if data.len() < FEED_LEN || data[..8] != FEED_DISCRIMINATOR {
        return Ok(None);
    }
    let timestamp = u64_at(&data, FEED_TIMESTAMP) as i64;
    require!(now.saturating_sub(timestamp) <= crate::constants::MAX_PRICE_AGE, BrakeError::StaleOracle);

    let price = u64_at(&data, FEED_PRICE) as u128;
    let shift = data[FEED_EXPO] as i8 as i32 + USD_DECIMALS;
    let scaled = if shift >= 0 {
        price.checked_mul(10u128.pow(shift as u32))
    } else {
        Some(price / 10u128.pow(shift.unsigned_abs()))
    };
    let price = scaled.and_then(|p| u64::try_from(p).ok()).ok_or(BrakeError::Overflow)?;
    Ok(Some(Market { price, open_fee_bps, close_fee_bps, impact_scalar }))
}

pub fn request_live(account: &AccountInfo) -> bool {
    account.owner == &ID && !account.data_is_empty()
}

pub struct RequestAccounts<'info> {
    pub owner: AccountInfo<'info>,
    pub token: AccountInfo<'info>,
    pub perpetuals: AccountInfo<'info>,
    pub pool: AccountInfo<'info>,
    pub position: AccountInfo<'info>,
    pub request: AccountInfo<'info>,
    pub request_token: AccountInfo<'info>,
    pub custody: AccountInfo<'info>,
    pub collateral_custody: AccountInfo<'info>,
    pub mint: AccountInfo<'info>,
    pub token_program: AccountInfo<'info>,
    pub associated_token_program: AccountInfo<'info>,
    pub system_program: AccountInfo<'info>,
    pub event_authority: AccountInfo<'info>,
    pub program: AccountInfo<'info>,
}

impl<'info> RequestAccounts<'info> {
    fn metas(&self, position_writable: bool) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new(self.owner.key(), true),
            AccountMeta::new(self.token.key(), false),
            AccountMeta::new_readonly(self.perpetuals.key(), false),
            AccountMeta::new_readonly(self.pool.key(), false),
            AccountMeta { pubkey: self.position.key(), is_signer: false, is_writable: position_writable },
            AccountMeta::new(self.request.key(), false),
            AccountMeta::new(self.request_token.key(), false),
            AccountMeta::new_readonly(self.custody.key(), false),
            AccountMeta::new_readonly(self.collateral_custody.key(), false),
            AccountMeta::new_readonly(self.mint.key(), false),
            // no referral
            AccountMeta::new_readonly(ID, false),
            AccountMeta::new_readonly(self.token_program.key(), false),
            AccountMeta::new_readonly(self.associated_token_program.key(), false),
            AccountMeta::new_readonly(self.system_program.key(), false),
            AccountMeta::new_readonly(self.event_authority.key(), false),
            AccountMeta::new_readonly(ID, false),
        ]
    }

    fn infos(&self) -> Vec<AccountInfo<'info>> {
        vec![
            self.owner.clone(),
            self.token.clone(),
            self.perpetuals.clone(),
            self.pool.clone(),
            self.position.clone(),
            self.request.clone(),
            self.request_token.clone(),
            self.custody.clone(),
            self.collateral_custody.clone(),
            self.mint.clone(),
            self.token_program.clone(),
            self.associated_token_program.clone(),
            self.system_program.clone(),
            self.event_authority.clone(),
            self.program.clone(),
        ]
    }
}

fn option_u64(data: &mut Vec<u8>, value: Option<u64>) {
    match value {
        Some(v) => {
            data.push(1);
            data.extend_from_slice(&v.to_le_bytes());
        }
        None => data.push(0),
    }
}

pub struct Increase {
    pub size_usd: u64,
    pub collateral: u64,
    pub side: u8,
    pub price_slippage: u64,
    pub min_out: Option<u64>,
    pub counter: u64,
}

pub fn create_increase_request(accounts: &RequestAccounts, args: &Increase, signer: &[&[u8]]) -> Result<()> {
    let mut data = Vec::with_capacity(50);
    data.extend_from_slice(&CREATE_INCREASE_REQUEST);
    data.extend_from_slice(&args.size_usd.to_le_bytes());
    data.extend_from_slice(&args.collateral.to_le_bytes());
    data.push(args.side);
    data.extend_from_slice(&args.price_slippage.to_le_bytes());
    option_u64(&mut data, args.min_out);
    data.extend_from_slice(&args.counter.to_le_bytes());
    invoke_signed(
        &Instruction { program_id: ID, accounts: accounts.metas(true), data },
        &accounts.infos(),
        &[signer],
    )?;
    Ok(())
}

pub struct CloseAll {
    pub price_slippage: u64,
    pub min_out: Option<u64>,
    pub counter: u64,
}

pub fn create_close_request(accounts: &RequestAccounts, args: &CloseAll, signer: &[&[u8]]) -> Result<()> {
    let mut data = Vec::with_capacity(52);
    data.extend_from_slice(&CREATE_DECREASE_REQUEST);
    data.extend_from_slice(&0u64.to_le_bytes());
    data.extend_from_slice(&0u64.to_le_bytes());
    data.extend_from_slice(&args.price_slippage.to_le_bytes());
    option_u64(&mut data, args.min_out);
    // entire position
    data.extend_from_slice(&[1, 1]);
    data.extend_from_slice(&args.counter.to_le_bytes());
    invoke_signed(
        &Instruction { program_id: ID, accounts: accounts.metas(false), data },
        &accounts.infos(),
        &[signer],
    )?;
    Ok(())
}

pub struct CancelAccounts<'info> {
    pub owner: AccountInfo<'info>,
    pub token: AccountInfo<'info>,
    pub pool: AccountInfo<'info>,
    pub request: AccountInfo<'info>,
    pub request_token: AccountInfo<'info>,
    pub position: AccountInfo<'info>,
    pub custody: AccountInfo<'info>,
    pub mint: AccountInfo<'info>,
    pub dispensing: AccountInfo<'info>,
    pub token_program: AccountInfo<'info>,
    pub system_program: AccountInfo<'info>,
    pub associated_token_program: AccountInfo<'info>,
    pub event_authority: AccountInfo<'info>,
    pub program: AccountInfo<'info>,
}

/// Withdraws a request the keeper has not executed. The owner signs in the
/// keeper's place, and whatever the request holds returns to the owner.
pub fn cancel_request(accounts: &CancelAccounts, signer: &[&[u8]]) -> Result<()> {
    let metas = vec![
        // no keeper
        AccountMeta::new_readonly(ID, false),
        AccountMeta::new(accounts.owner.key(), true),
        AccountMeta::new(accounts.token.key(), false),
        AccountMeta::new(accounts.pool.key(), false),
        AccountMeta::new(accounts.request.key(), false),
        AccountMeta::new(accounts.request_token.key(), false),
        AccountMeta::new_readonly(accounts.position.key(), false),
        AccountMeta::new(accounts.custody.key(), false),
        AccountMeta::new_readonly(accounts.mint.key(), false),
        AccountMeta::new_readonly(accounts.token_program.key(), false),
        AccountMeta::new_readonly(accounts.system_program.key(), false),
        AccountMeta::new_readonly(accounts.associated_token_program.key(), false),
        AccountMeta {
            pubkey: accounts.dispensing.key(),
            is_signer: false,
            is_writable: accounts.dispensing.is_writable,
        },
        AccountMeta::new_readonly(accounts.event_authority.key(), false),
        AccountMeta::new_readonly(ID, false),
    ];
    let infos = vec![
        accounts.owner.clone(),
        accounts.token.clone(),
        accounts.pool.clone(),
        accounts.request.clone(),
        accounts.request_token.clone(),
        accounts.position.clone(),
        accounts.custody.clone(),
        accounts.mint.clone(),
        accounts.token_program.clone(),
        accounts.system_program.clone(),
        accounts.associated_token_program.clone(),
        accounts.dispensing.clone(),
        accounts.event_authority.clone(),
        accounts.program.clone(),
    ];
    invoke_signed(&Instruction { program_id: ID, accounts: metas, data: CLOSE_REQUEST.to_vec() }, &infos, &[signer])?;
    Ok(())
}
