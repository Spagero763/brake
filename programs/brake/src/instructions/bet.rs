use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{self, CloseAccount, Mint, TokenAccount, TokenInterface},
};

use crate::{constants::*, error::BrakeError, instructions::perp::observe, pmamm, state::*};

/// Prediction markets are for the owner only. A market's creator sets its
/// odds and its outcome, so a second key allowed to bet could move the
/// vault's money to itself through a market of its own making.
#[derive(Accounts)]
pub struct BetSwap<'info> {
    #[account(mut)]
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
    #[account(mut, seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: checked by the market program
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    #[account(mut)]
    pub yes_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: checked by the market program
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    #[account(
        init_if_needed,
        payer = owner,
        associated_token::mint = yes_mint,
        associated_token::authority = authority,
        associated_token::token_program = token_program,
    )]
    pub yes: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = owner,
        associated_token::mint = no_mint,
        associated_token::authority = authority,
        associated_token::token_program = token_program,
    )]
    pub no: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: checked by the market program
    #[account(mut)]
    pub protocol_fee: UncheckedAccount<'info>,
    /// CHECK: checked by the market program
    #[account(mut)]
    pub creator_fee: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = pmamm::ID)]
    pub market_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

impl<'info> BetSwap<'info> {
    fn market_accounts(&self) -> pmamm::MarketAccounts<'info> {
        pmamm::MarketAccounts {
            signer: self.authority.to_account_info(),
            market: self.market.to_account_info(),
            collateral_mint: self.mint.to_account_info(),
            yes_mint: self.yes_mint.to_account_info(),
            no_mint: self.no_mint.to_account_info(),
            pool: self.pool.to_account_info(),
            collateral: self.token.to_account_info(),
            yes: self.yes.to_account_info(),
            no: self.no.to_account_info(),
            token_program: self.token_program.to_account_info(),
            program: self.market_program.to_account_info(),
        }
    }

    /// Hands an empty outcome account's rent back to the owner who paid it.
    fn close(&self, account: &InterfaceAccount<'info, TokenAccount>, signer: &[&[u8]]) -> Result<()> {
        token_interface::close_account(CpiContext::new_with_signer(
            self.token_program.key(),
            CloseAccount {
                account: account.to_account_info(),
                destination: self.owner.to_account_info(),
                authority: self.authority.to_account_info(),
            },
            &[signer],
        ))
    }
}

fn settled(vault: &Account<Vault>) -> Settled {
    Settled {
        vault: vault.key(),
        lost: vault.lost(),
        at_risk: vault.at_risk,
        locked_until: vault.locked_until,
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct BetArgs {
    pub yes: bool,
    pub amount: u64,
    pub min_out: u64,
}

/// The stake is the most a bet can lose, so it counts against the limit in full.
pub fn handle_bet_buy<'info>(ctx: Context<'info, BetSwap<'info>>, args: BetArgs) -> Result<()> {
    let a = ctx.accounts;
    require!(args.amount > 0, BrakeError::ZeroAmount);

    let now = Clock::get()?.unix_timestamp;
    let seen = observe(&a.vault, a.token.amount, &a.authority.key(), ctx.remaining_accounts)?;
    if a.vault.reconcile(now, &seen) {
        emit!(settled(&a.vault));
        return Ok(());
    }
    a.vault.check_open(now, args.amount)?;
    let market = a.market.key();
    let slot = a.vault.bet_of(&market).or(a.vault.free_bet()).ok_or(BrakeError::NoFreeSlot)?;
    let held = if args.yes { a.yes.amount } else { a.no.amount };

    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    let direction = if args.yes { pmamm::BUY_YES } else { pmamm::BUY_NO };
    pmamm::swap(&a.market_accounts(), &a.protocol_fee, &a.creator_fee, direction, args.amount, args.min_out, signer)?;

    a.token.reload()?;
    a.yes.reload()?;
    a.no.reload()?;
    let paid = seen.balance.checked_sub(a.token.amount).ok_or(BrakeError::Overflow)?;
    require!(paid <= args.amount, BrakeError::WrongAccount);
    let bought = if args.yes { a.yes.amount } else { a.no.amount }.saturating_sub(held);
    a.vault.stake(slot, market, args.yes, paid, bought);
    emit!(Staked { vault: vault_key, market, paid, at_risk: a.vault.at_risk });
    Ok(())
}

/// Selling is never refused by a lock or a limit.
pub fn handle_bet_sell<'info>(ctx: Context<'info, BetSwap<'info>>, args: BetArgs) -> Result<()> {
    let a = ctx.accounts;
    require!(args.amount > 0, BrakeError::ZeroAmount);

    let now = Clock::get()?.unix_timestamp;
    let seen = observe(&a.vault, a.token.amount, &a.authority.key(), ctx.remaining_accounts)?;
    if a.vault.reconcile(now, &seen) {
        emit!(settled(&a.vault));
        return Ok(());
    }
    // a waiting close is measured by the token balance, which this would move
    require!(a.vault.pending.kind == PENDING_NONE, BrakeError::RequestPending);
    let held = if args.yes { a.yes.amount } else { a.no.amount };

    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    let direction = if args.yes { pmamm::SELL_YES } else { pmamm::SELL_NO };
    pmamm::swap(&a.market_accounts(), &a.protocol_fee, &a.creator_fee, direction, args.amount, args.min_out, signer)?;

    a.token.reload()?;
    a.yes.reload()?;
    a.no.reload()?;
    let returned = a.token.amount.saturating_sub(seen.balance);
    let sold = held.saturating_sub(if args.yes { a.yes.amount } else { a.no.amount });
    let market = a.market.key();
    if let Some(slot) = a.vault.bet_of(&market) {
        a.vault.bet_sold(slot, args.yes, sold, returned);
    }
    // A claim needs both accounts, so one holding a stray token keeps the
    // other open too.
    if a.vault.bet_of(&market).is_none() && a.yes.amount == 0 && a.no.amount == 0 {
        a.close(&a.yes, signer)?;
        a.close(&a.no, signer)?;
    }
    emit!(Returned { vault: vault_key, market, returned, lost: a.vault.lost(), at_risk: a.vault.at_risk });
    Ok(())
}

#[derive(Accounts)]
pub struct BetClaim<'info> {
    #[account(mut)]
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
    #[account(mut, seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: owner and layout are checked when the result is read
    pub market: UncheckedAccount<'info>,
    /// CHECK: checked by the market program
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: checked by the market program
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: checked by the market program
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: checked by the market program, which closes it
    #[account(mut)]
    pub yes: UncheckedAccount<'info>,
    /// CHECK: checked by the market program, which closes it
    #[account(mut)]
    pub no: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = pmamm::ID)]
    pub market_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

/// Collects on a resolved market. Whatever the stake did not get back is lost.
pub fn handle_bet_claim<'info>(ctx: Context<'info, BetClaim<'info>>) -> Result<()> {
    let a = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let seen = observe(&a.vault, a.token.amount, &a.authority.key(), ctx.remaining_accounts)?;
    if a.vault.reconcile(now, &seen) {
        emit!(settled(&a.vault));
        return Ok(());
    }
    require!(a.vault.pending.kind == PENDING_NONE, BrakeError::RequestPending);
    let outcome = pmamm::read_market(&a.market)?;
    let lamports = a.authority.lamports();

    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    pmamm::claim_winnings(
        &pmamm::MarketAccounts {
            signer: a.authority.to_account_info(),
            market: a.market.to_account_info(),
            collateral_mint: a.mint.to_account_info(),
            yes_mint: a.yes_mint.to_account_info(),
            no_mint: a.no_mint.to_account_info(),
            pool: a.pool.to_account_info(),
            collateral: a.token.to_account_info(),
            yes: a.yes.to_account_info(),
            no: a.no.to_account_info(),
            token_program: a.token_program.to_account_info(),
            program: a.market_program.to_account_info(),
        },
        signer,
    )?;

    // the market closes both outcome accounts to the authority; their rent
    // belongs to the owner who paid it
    let rent = a.authority.lamports().saturating_sub(lamports);
    if rent > 0 {
        system_program::transfer(
            CpiContext::new_with_signer(
                a.system_program.key(),
                system_program::Transfer {
                    from: a.authority.to_account_info(),
                    to: a.owner.to_account_info(),
                },
                &[signer],
            ),
            rent,
        )?;
    }

    a.token.reload()?;
    let returned = a.token.amount.saturating_sub(seen.balance);
    let market = a.market.key();
    if let Some(slot) = a.vault.bet_of(&market) {
        a.vault.bet_claimed(slot, outcome.yes_won, returned);
    }
    emit!(Returned { vault: vault_key, market, returned, lost: a.vault.lost(), at_risk: a.vault.at_risk });
    Ok(())
}

#[derive(Accounts)]
pub struct BetWriteOff<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = owner @ BrakeError::NotAuthorised,
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: owner and layout are checked when its end time is read
    pub market: UncheckedAccount<'info>,
}

/// A market whose creator never resolves it holds its stake at risk for good.
/// Once trading has ended this books the stake as lost, so it can age out of
/// the window like any loss.
pub fn handle_bet_write_off(ctx: Context<BetWriteOff>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let market = ctx.accounts.market.key();
    require!(now >= pmamm::read_market(&ctx.accounts.market)?.end, BrakeError::MarketStillOpen);

    let vault = &mut ctx.accounts.vault;
    vault.refresh(now);
    let slot = vault.bet_of(&market).ok_or(BrakeError::NoPosition)?;
    vault.bet_written_off(slot);
    emit!(Returned { vault: vault.key(), market, returned: 0, lost: vault.lost(), at_risk: vault.at_risk });
    Ok(())
}
