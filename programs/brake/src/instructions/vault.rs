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
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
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
    require!(amount > 0, BrakeError::ZeroAmount);
    // the balance is the yardstick for a pending request, so it must not move
    require!(ctx.accounts.vault.pending.kind == PENDING_NONE, BrakeError::RequestPending);
    token_interface::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.source.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.token.to_account_info(),
                authority: ctx.accounts.depositor.to_account_info(),
            },
        ),
        amount,
        ctx.accounts.mint.decimals,
    )
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,
    #[account(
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
    require!(amount > 0, BrakeError::ZeroAmount);
    require!(ctx.accounts.vault.pending.kind == PENDING_NONE, BrakeError::RequestPending);
    let vault_key = ctx.accounts.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[ctx.accounts.vault.authority_bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.token.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: ctx.accounts.authority.to_account_info(),
            },
            &[signer],
        ),
        amount,
        ctx.accounts.mint.decimals,
    )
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
