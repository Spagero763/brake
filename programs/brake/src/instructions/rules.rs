use anchor_lang::prelude::*;

use crate::{constants::*, error::BrakeError, state::*};

#[derive(Accounts)]
pub struct Govern<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = owner @ BrakeError::NotAuthorised,
    )]
    pub vault: Box<Account<'info, Vault>>,
}

pub fn handle_set_rules(ctx: Context<Govern>, rules: Rules) -> Result<()> {
    require!(rules.valid(), BrakeError::InvalidRules);
    let now = Clock::get()?.unix_timestamp;
    let vault = &mut ctx.accounts.vault;
    vault.refresh(now);
    vault.request_rules(rules, now);
    emit!(RulesChanged {
        vault: vault.key(),
        rules: vault.rules,
        queued: vault.queued,
        queued_at: vault.queued_at,
    });
    Ok(())
}

pub fn handle_set_trader(ctx: Context<Govern>, trader: Pubkey) -> Result<()> {
    ctx.accounts.vault.replace_trader(trader)
}

pub fn handle_set_share(ctx: Context<Govern>, share_bps: u16) -> Result<()> {
    ctx.accounts.vault.change_share(share_bps)
}

pub fn handle_pause(ctx: Context<Govern>, until: i64) -> Result<()> {
    let vault = &mut ctx.accounts.vault;
    require!(until > vault.locked_until, BrakeError::LockShortened);
    vault.locked_until = until;
    Ok(())
}
