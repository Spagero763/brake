use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::{constants::*, error::BrakeError, instructions::phoenix::sync_watched, jupiter, state::*};

/// Reads the positions of every open slot, in slot order, followed by the
/// pending request account when there is one.
pub fn observe(vault: &Vault, balance: u64, authority: &Pubkey, remaining: &[AccountInfo]) -> Result<Seen> {
    let mut seen = Seen { balance, ..Default::default() };
    let mut accounts = remaining.iter();
    for (slot, perp) in vault.perps.iter().enumerate() {
        if perp.cost == 0 {
            continue;
        }
        let account = accounts.next().ok_or(BrakeError::MissingPositions)?;
        require_keys_eq!(account.key(), perp.position, BrakeError::MissingPositions);
        let position = jupiter::read_position(account, authority)?;
        seen.sizes[slot] = position.size_usd;
        seen.updated[slot] = position.update_time;
    }
    if vault.pending.kind != PENDING_NONE {
        let account = accounts.next().ok_or(BrakeError::MissingPositions)?;
        require_keys_eq!(account.key(), vault.pending.request, BrakeError::MissingPositions);
        seen.request_live = jupiter::request_live(account);
    }
    Ok(seen)
}

#[derive(Accounts)]
pub struct PerpRequest<'info> {
    #[account(mut)]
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
    #[account(mut, seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: checked by Jupiter
    pub perpetuals: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    pub pool: UncheckedAccount<'info>,
    /// CHECK: address is derived in the handler
    #[account(mut)]
    pub position: UncheckedAccount<'info>,
    /// CHECK: address is derived in the handler
    #[account(mut)]
    pub request: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    #[account(mut)]
    pub request_token: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    pub custody: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    pub collateral_custody: UncheckedAccount<'info>,
    /// CHECK: matched against the custody when the price is read
    pub oracle: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    pub event_authority: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = jupiter::ID)]
    pub jupiter: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

impl<'info> PerpRequest<'info> {
    fn request_accounts(&self) -> jupiter::RequestAccounts<'info> {
        jupiter::RequestAccounts {
            owner: self.authority.to_account_info(),
            token: self.token.to_account_info(),
            perpetuals: self.perpetuals.to_account_info(),
            pool: self.pool.to_account_info(),
            position: self.position.to_account_info(),
            request: self.request.to_account_info(),
            request_token: self.request_token.to_account_info(),
            custody: self.custody.to_account_info(),
            collateral_custody: self.collateral_custody.to_account_info(),
            mint: self.mint.to_account_info(),
            token_program: self.token_program.to_account_info(),
            associated_token_program: self.associated_token_program.to_account_info(),
            system_program: self.system_program.to_account_info(),
            event_authority: self.event_authority.to_account_info(),
            program: self.jupiter.to_account_info(),
        }
    }

    /// Jupiter charges the authority rent for the request and the position.
    /// If the float has been drawn down, the signer makes it up.
    fn ensure_float(&self) -> Result<()> {
        let short = RENT_FLOAT.saturating_sub(self.authority.lamports());
        if short == 0 {
            return Ok(());
        }
        system_program::transfer(
            CpiContext::new(
                self.system_program.key(),
                system_program::Transfer {
                    from: self.signer.to_account_info(),
                    to: self.authority.to_account_info(),
                },
            ),
            short,
        )
    }

    fn settled(&self) -> Settled {
        Settled {
            vault: self.vault.key(),
            lost: self.vault.lost(),
            at_risk: self.vault.at_risk,
            locked_until: self.vault.locked_until,
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct PerpOpenArgs {
    pub side: u8,
    pub size_usd: u64,
    pub collateral: u64,
    pub price_slippage: u64,
    pub min_out: Option<u64>,
    pub counter: u64,
}

pub fn handle_perp_open<'info>(ctx: Context<'info, PerpRequest<'info>>, args: PerpOpenArgs) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.may_trade(&a.signer.key()), BrakeError::NotAuthorised);
    require!(args.collateral > 0 && args.size_usd > 0, BrakeError::ZeroAmount);
    require!(args.side == jupiter::LONG || args.side == jupiter::SHORT, BrakeError::InvalidSide);

    // The share is reckoned on Phoenix alone, where a result can be measured to the unit. A key
    // with a share could otherwise park the losing leg of a hedge here and be paid on the other.
    let owner = a.signer.key() == a.vault.owner;
    require!(owner || a.vault.funded.share_bps == 0, BrakeError::NotAuthorised);

    let now = Clock::get()?.unix_timestamp;
    let authority = a.authority.key();
    let watched = a.vault.watched();
    let seen = observe(&a.vault, a.token.amount, &authority, ctx.remaining_accounts)?;
    let learned = a.vault.reconcile(now, &seen);
    let locked = sync_watched(&mut a.vault, now, &authority, ctx.remaining_accounts.get(watched))?;
    if learned || locked {
        // something happened outside; save it and let the caller ask again
        emit!(a.settled());
        return Ok(());
    }
    a.vault.check_open(now, args.collateral)?;

    let position = jupiter::position_address(&authority, a.pool.key, a.custody.key, a.collateral_custody.key, args.side);
    require_keys_eq!(a.position.key(), position, BrakeError::WrongAccount);
    let request = jupiter::request_address(&position, args.counter, true);
    require_keys_eq!(a.request.key(), request, BrakeError::WrongAccount);

    let slot = a.vault.slot_of(&position).or(a.vault.free_slot()).ok_or(BrakeError::NoFreeSlot)?;
    let held = jupiter::read_position(&a.position, &authority)?;
    let market = jupiter::read_market(&a.custody, &a.oracle, now)?.ok_or(BrakeError::InvalidOracle)?;
    require!(market.fillable(args.side == jupiter::LONG, args.price_slippage), BrakeError::SlippageTooTight);

    let size = held.size_usd.checked_add(args.size_usd).ok_or(BrakeError::Overflow)?;
    let value = position_value(args.side == jupiter::LONG, held.price, held.size_usd, held.collateral_usd, market.price);
    a.vault.check_leverage(slot, size, value, args.collateral, market.open_fee(args.size_usd))?;

    a.ensure_float()?;
    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    jupiter::create_increase_request(
        &a.request_accounts(),
        &jupiter::Increase {
            size_usd: args.size_usd,
            collateral: args.collateral,
            side: args.side,
            price_slippage: args.price_slippage,
            min_out: args.min_out,
            counter: args.counter,
        },
        signer,
    )?;

    a.token.reload()?;
    require!(seen.balance.checked_sub(a.token.amount) == Some(args.collateral), BrakeError::WrongAccount);
    a.vault.keeps_owed(a.token.amount)?;

    a.vault.put_at_risk(slot, position, args.collateral);
    a.vault.pending = Pending {
        kind: PENDING_OPEN,
        slot: slot as u8,
        request,
        amount: args.collateral,
        requested_at: now,
        expected_size: size,
        mark: 0,
        cap: 0,
    };
    emit!(Requested {
        vault: vault_key,
        position,
        request,
        opening: true,
        collateral: args.collateral,
        at_risk: a.vault.at_risk,
    });
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct PerpCloseArgs {
    pub price_slippage: u64,
    pub min_out: Option<u64>,
    pub counter: u64,
}

/// Closing is never refused by a lock or a limit.
pub fn handle_perp_close<'info>(ctx: Context<'info, PerpRequest<'info>>, args: PerpCloseArgs) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.may_trade(&a.signer.key()), BrakeError::NotAuthorised);

    let now = Clock::get()?.unix_timestamp;
    let authority = a.authority.key();
    let seen = observe(&a.vault, a.token.amount, &authority, ctx.remaining_accounts)?;
    if a.vault.reconcile(now, &seen) {
        emit!(a.settled());
        return Ok(());
    }
    require!(a.vault.pending.kind == PENDING_NONE, BrakeError::RequestPending);

    let position = a.position.key();
    let slot = a.vault.slot_of(&position).ok_or(BrakeError::NoPosition)?;
    let request = jupiter::request_address(&position, args.counter, false);
    require_keys_eq!(a.request.key(), request, BrakeError::WrongAccount);

    let held = jupiter::read_position(&a.position, &authority)?;
    require_keys_eq!(a.custody.key(), held.custody, BrakeError::WrongAccount);
    let long = held.side == jupiter::LONG;
    // Another feed or a stale price is refused. Only a custody or feed Jupiter has laid out anew sends the
    // close out with no bound checked, and then nothing it returns is counted.
    let priced = match jupiter::read_market(&a.custody, &a.oracle, now)? {
        Some(market) => jupiter::borrow_fee(&a.collateral_custody, &held)?.map(|owed| (market, owed)),
        None => None,
    };
    let cap = match priced {
        Some((market, owed)) => {
            require!(market.fillable(!long, args.price_slippage), BrakeError::SlippageTooTight);
            let value = position_value(long, held.price, held.size_usd, held.collateral_usd, market.price);
            proceeds_cap(value, held.size_usd, market.close_fee(held.size_usd), owed)
        }
        None => 0,
    };

    a.ensure_float()?;
    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    jupiter::create_close_request(
        &a.request_accounts(),
        &jupiter::CloseAll {
            price_slippage: args.price_slippage,
            min_out: args.min_out,
            counter: args.counter,
        },
        signer,
    )?;

    a.token.reload()?;
    a.vault.pending = Pending {
        kind: PENDING_CLOSE,
        slot: slot as u8,
        request,
        amount: 0,
        requested_at: now,
        expected_size: 0,
        mark: i64::try_from(a.token.amount).unwrap_or(i64::MAX),
        cap,
    };
    emit!(Requested {
        vault: vault_key,
        position,
        request,
        opening: false,
        collateral: 0,
        at_risk: a.vault.at_risk,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelRequest<'info> {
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
    #[account(mut, seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: checked by Jupiter
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: must be the request the vault is waiting on
    #[account(mut)]
    pub request: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    #[account(mut)]
    pub request_token: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    pub position: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    #[account(mut)]
    pub custody: UncheckedAccount<'info>,
    /// CHECK: the custody a close would pay from, or the Jupiter program for none
    pub dispensing: UncheckedAccount<'info>,
    /// CHECK: checked by Jupiter
    pub event_authority: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = jupiter::ID)]
    pub jupiter: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// The way out when a keeper never picks a request up. Without it a stuck
/// request would hold every later open and close forever.
pub fn handle_cancel_request<'info>(ctx: Context<'info, CancelRequest<'info>>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.may_trade(&a.signer.key()), BrakeError::NotAuthorised);
    require!(a.vault.pending.kind != PENDING_NONE, BrakeError::NothingPending);
    require_keys_eq!(a.request.key(), a.vault.pending.request, BrakeError::WrongAccount);

    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    jupiter::cancel_request(
        &jupiter::CancelAccounts {
            owner: a.authority.to_account_info(),
            token: a.token.to_account_info(),
            pool: a.pool.to_account_info(),
            request: a.request.to_account_info(),
            request_token: a.request_token.to_account_info(),
            position: a.position.to_account_info(),
            custody: a.custody.to_account_info(),
            mint: a.mint.to_account_info(),
            dispensing: a.dispensing.to_account_info(),
            token_program: a.token_program.to_account_info(),
            system_program: a.system_program.to_account_info(),
            associated_token_program: a.associated_token_program.to_account_info(),
            event_authority: a.event_authority.to_account_info(),
            program: a.jupiter.to_account_info(),
        },
        signer,
    )?;

    a.token.reload()?;
    let now = Clock::get()?.unix_timestamp;
    let seen = observe(&a.vault, a.token.amount, &a.authority.key(), ctx.remaining_accounts)?;
    a.vault.reconcile(now, &seen);
    emit!(Settled {
        vault: vault_key,
        lost: a.vault.lost(),
        at_risk: a.vault.at_risk,
        locked_until: a.vault.locked_until,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = token @ BrakeError::WrongAccount,
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: seeds
    #[account(seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token: Box<InterfaceAccount<'info, TokenAccount>>,
}

/// Anyone may call this. It only records what already happened.
pub fn handle_settle<'info>(ctx: Context<'info, Settle<'info>>) -> Result<()> {
    let a = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let seen = observe(&a.vault, a.token.amount, &a.authority.key(), ctx.remaining_accounts)?;
    a.vault.reconcile(now, &seen);
    emit!(Settled {
        vault: a.vault.key(),
        lost: a.vault.lost(),
        at_risk: a.vault.at_risk,
        locked_until: a.vault.locked_until,
    });
    Ok(())
}
