//! The pm-AMM prediction market: buying and selling outcome tokens, handing
//! pairs back, and collecting on a resolved market.

use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::invoke_signed,
    },
};

use crate::error::BrakeError;

pub const ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

const SWAP: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];
const CLAIM_WINNINGS: [u8; 8] = [161, 215, 24, 59, 14, 236, 242, 221];
const REDEEM_PAIR: [u8; 8] = [157, 102, 125, 192, 31, 48, 165, 114];

const MARKET_DISCRIMINATOR: [u8; 8] = [219, 190, 213, 55, 0, 227, 198, 154];
const MARKET_YES_MINT: usize = 80;
const MARKET_NO_MINT: usize = 112;
const MARKET_END: usize = 184;
const MARKET_RESOLVED: usize = 312;
const MARKET_WINNER: usize = 313;
const MARKET_LEN: usize = 314;
const YES_WON: u8 = 1;

pub struct Market {
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    /// Trading stops here, resolved or not.
    pub end: i64,
    pub resolved: bool,
    pub yes_won: bool,
}

pub fn read_market(account: &AccountInfo) -> Result<Market> {
    require!(account.owner == &ID, BrakeError::WrongAccount);
    let data = account.try_borrow_data()?;
    require!(data.len() >= MARKET_LEN, BrakeError::WrongAccount);
    require!(data[..8] == MARKET_DISCRIMINATOR, BrakeError::WrongAccount);
    let key = |at: usize| Pubkey::new_from_array(data[at..at + 32].try_into().unwrap());
    Ok(Market {
        yes_mint: key(MARKET_YES_MINT),
        no_mint: key(MARKET_NO_MINT),
        end: i64::from_le_bytes(data[MARKET_END..MARKET_END + 8].try_into().unwrap()),
        resolved: data[MARKET_RESOLVED] != 0,
        yes_won: data[MARKET_WINNER] == YES_WON,
    })
}

pub const BUY_YES: u8 = 0;
pub const BUY_NO: u8 = 1;
pub const SELL_YES: u8 = 2;
pub const SELL_NO: u8 = 3;

pub struct MarketAccounts<'info> {
    pub signer: AccountInfo<'info>,
    pub market: AccountInfo<'info>,
    pub collateral_mint: AccountInfo<'info>,
    pub yes_mint: AccountInfo<'info>,
    pub no_mint: AccountInfo<'info>,
    pub pool: AccountInfo<'info>,
    pub collateral: AccountInfo<'info>,
    pub yes: AccountInfo<'info>,
    pub no: AccountInfo<'info>,
    pub token_program: AccountInfo<'info>,
    pub program: AccountInfo<'info>,
}

pub fn swap<'info>(
    accounts: &MarketAccounts<'info>,
    protocol_fee: &AccountInfo<'info>,
    creator_fee: &AccountInfo<'info>,
    direction: u8,
    amount_in: u64,
    min_output: u64,
    signer: &[&[u8]],
) -> Result<()> {
    let mut data = Vec::with_capacity(25);
    data.extend_from_slice(&SWAP);
    data.push(direction);
    data.extend_from_slice(&amount_in.to_le_bytes());
    data.extend_from_slice(&min_output.to_le_bytes());
    let metas = vec![
        AccountMeta::new(accounts.signer.key(), true),
        AccountMeta::new(accounts.market.key(), false),
        AccountMeta::new_readonly(accounts.collateral_mint.key(), false),
        AccountMeta::new(accounts.yes_mint.key(), false),
        AccountMeta::new(accounts.no_mint.key(), false),
        AccountMeta::new(accounts.pool.key(), false),
        AccountMeta::new(accounts.collateral.key(), false),
        AccountMeta::new(accounts.yes.key(), false),
        AccountMeta::new(accounts.no.key(), false),
        AccountMeta::new(protocol_fee.key(), false),
        AccountMeta::new(creator_fee.key(), false),
        AccountMeta::new_readonly(accounts.token_program.key(), false),
    ];
    let infos = vec![
        accounts.signer.clone(),
        accounts.market.clone(),
        accounts.collateral_mint.clone(),
        accounts.yes_mint.clone(),
        accounts.no_mint.clone(),
        accounts.pool.clone(),
        accounts.collateral.clone(),
        accounts.yes.clone(),
        accounts.no.clone(),
        protocol_fee.clone(),
        creator_fee.clone(),
        accounts.token_program.clone(),
        accounts.program.clone(),
    ];
    invoke_signed(&Instruction { program_id: ID, accounts: metas, data }, &infos, &[signer])?;
    Ok(())
}

/// Burns everything held on both sides of a resolved market, pays one unit of
/// collateral per winning token and closes both outcome accounts.
pub fn claim_winnings(accounts: &MarketAccounts, signer: &[&[u8]]) -> Result<()> {
    // the program ignores the amount
    burn_for_collateral(accounts, CLAIM_WINNINGS, 0, signer)
}

/// Burns `pairs` YES and as many NO and pays one unit of collateral per pair.
/// The market takes this in any state: trading, ended or resolved.
pub fn redeem_pair(accounts: &MarketAccounts, pairs: u64, signer: &[&[u8]]) -> Result<()> {
    burn_for_collateral(accounts, REDEEM_PAIR, pairs, signer)
}

fn burn_for_collateral(accounts: &MarketAccounts, discriminator: [u8; 8], amount: u64, signer: &[&[u8]]) -> Result<()> {
    let mut data = Vec::with_capacity(16);
    data.extend_from_slice(&discriminator);
    data.extend_from_slice(&amount.to_le_bytes());
    let metas = vec![
        AccountMeta::new(accounts.signer.key(), true),
        AccountMeta::new_readonly(accounts.market.key(), false),
        AccountMeta::new_readonly(accounts.collateral_mint.key(), false),
        AccountMeta::new(accounts.yes_mint.key(), false),
        AccountMeta::new(accounts.no_mint.key(), false),
        AccountMeta::new(accounts.pool.key(), false),
        AccountMeta::new(accounts.yes.key(), false),
        AccountMeta::new(accounts.no.key(), false),
        AccountMeta::new(accounts.collateral.key(), false),
        AccountMeta::new_readonly(accounts.token_program.key(), false),
    ];
    let infos = vec![
        accounts.signer.clone(),
        accounts.market.clone(),
        accounts.collateral_mint.clone(),
        accounts.yes_mint.clone(),
        accounts.no_mint.clone(),
        accounts.pool.clone(),
        accounts.yes.clone(),
        accounts.no.clone(),
        accounts.collateral.clone(),
        accounts.token_program.clone(),
        accounts.program.clone(),
    ];
    invoke_signed(&Instruction { program_id: ID, accounts: metas, data }, &infos, &[signer])?;
    Ok(())
}
