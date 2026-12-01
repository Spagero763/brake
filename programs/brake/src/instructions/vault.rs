use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked},
};

use crate::{constants::*, error::BrakeError, state::*};

#[derive(Accounts)]
pub struct OpenVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        init,
        payer = owner,
        space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, owner.key().as_ref()],
        bump
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: holds no data; owns the vault's tokens and positions
    #[account(mut, seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(constraint = mint.decimals == TOKEN_DECIMALS @ BrakeError::InvalidMint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    // anyone can create this account ahead of the owner, so one that exists is taken as it is
    #[account(
        init_if_needed,
        payer = owner,
        associated_token::mint = mint,
        associated_token::authority = authority,
        associated_token::token_program = token_program,
    )]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn handle_open_vault(ctx: Context<OpenVault>, rules: Rules) -> Result<()> {
    require!(rules.valid(), BrakeError::InvalidRules);
    let now = Clock::get()?.unix_timestamp;

    let vault = &mut ctx.accounts.vault;
    vault.owner = ctx.accounts.owner.key();
    vault.trader = ctx.accounts.owner.key();
    vault.mint = ctx.accounts.mint.key();
    vault.token = ctx.accounts.token.key();
    vault.bump = ctx.bumps.vault;
    vault.authority_bump = ctx.bumps.authority;
    vault.rules = rules;
    vault.day = now.div_euclid(DAY);

    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.key(),
            system_program::Transfer {
                from: ctx.accounts.owner.to_account_info(),
                to: ctx.accounts.authority.to_account_info(),
            },
        ),
        RENT_FLOAT,
    )?;

    emit!(VaultOpened { vault: vault.key(), owner: vault.owner, rules });
    Ok(())
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub depositor: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = token @ BrakeError::WrongAccount,
        has_one = mint @ BrakeError::WrongAccount,
    )]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = depositor, token::token_program = token_program)]
    pub source: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handle_deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(amount > 0, BrakeError::ZeroAmount);
    let before = a.token.amount;
    token_interface::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked {
                from: a.source.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.token.to_account_info(),
                authority: a.depositor.to_account_info(),
            },
        ),
        amount,
        a.mint.decimals,
    )?;
    a.token.reload()?;
    a.vault.balance_moved(before, a.token.amount);
    Ok(())
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = owner @ BrakeError::NotAuthorised,
        has_one = token @ BrakeError::WrongAccount,
        has_one = mint @ BrakeError::WrongAccount,
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: seeds
    #[account(seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = mint, token::token_program = token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handle_withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(amount > 0, BrakeError::ZeroAmount);
    let before = a.token.amount;
    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.key(),
            TransferChecked {
                from: a.token.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.destination.to_account_info(),
                authority: a.authority.to_account_info(),
            },
            &[signer],
        ),
        amount,
        a.mint.decimals,
    )?;
    a.token.reload()?;
    a.vault.keeps_owed(a.token.amount)?;
    a.vault.balance_moved(before, a.token.amount);
    Ok(())
}

#[derive(Accounts)]
pub struct ClaimShare<'info> {
    pub signer: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = token @ BrakeError::WrongAccount,
        has_one = mint @ BrakeError::WrongAccount,
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: seeds
    #[account(seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        token::mint = mint,
        token::authority = vault.trader,
        token::token_program = token_program,
    )]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Pays the second key everything it has accrued, to an account it owns. Either key may send
/// it, so the owner can settle up before replacing the key.
pub fn handle_claim_share(ctx: Context<ClaimShare>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.may_trade(&a.signer.key()), BrakeError::NotAuthorised);
    let amount = a.vault.funded.owed;
    require!(amount > 0, BrakeError::ZeroAmount);
    let before = a.token.amount;
    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.key(),
            TransferChecked {
                from: a.token.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.destination.to_account_info(),
                authority: a.authority.to_account_info(),
            },
            &[signer],
        ),
        amount,
        a.mint.decimals,
    )?;
    a.token.reload()?;
    a.vault.funded.owed = 0;
    a.vault.balance_moved(before, a.token.amount);
    emit!(SharePaid { vault: vault_key, trader: a.vault.trader, amount });
    Ok(())
}

#[derive(Accounts)]
pub struct WithdrawSol<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = owner @ BrakeError::NotAuthorised,
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: seeds
    #[account(mut, seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Rent that Jupiter and closed accounts hand back collects on the authority.
/// The owner may take it out, down to the float open positions still need.
pub fn handle_withdraw_sol(ctx: Context<WithdrawSol>, lamports: u64) -> Result<()> {
    require!(lamports > 0, BrakeError::ZeroAmount);
    let vault = &ctx.accounts.vault;
    require!(vault.pending.kind == PENDING_NONE, BrakeError::RequestPending);
    let left = ctx.accounts.authority.lamports().checked_sub(lamports).ok_or(BrakeError::RentFloat)?;
    let idle = vault.at_risk == 0 && vault.bets.iter().all(|b| b.market == Pubkey::default());
    require!(idle || left >= RENT_FLOAT, BrakeError::RentFloat);
    // the runtime refuses an account left with dust
    require!(left == 0 || left >= Rent::get()?.minimum_balance(0), BrakeError::RentFloat);

    let vault_key = vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[vault.authority_bump]];
    system_program::transfer(
        CpiContext::new_with_signer(
            ctx.accounts.system_program.key(),
            system_program::Transfer {
                from: ctx.accounts.authority.to_account_info(),
                to: ctx.accounts.owner.to_account_info(),
            },
            &[signer],
        ),
        lamports,
    )
}
