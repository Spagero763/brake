use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::{constants::*, error::BrakeError, instructions::perp::observe, phoenix, state::*};

/// An instruction that adds risk on another venue is shown the Phoenix account too, after the
/// Jupiter accounts, so that a liquidation there locks the vault before anything new is opened.
/// The caller finds it by the count of Jupiter accounts as it stood before reconciling, which
/// is what the sender could see. Returns true if it locked.
pub fn sync_watched(vault: &mut Vault, now: i64, authority: &Pubkey, account: Option<&AccountInfo>) -> Result<bool> {
    if !vault.phoenix.registered() {
        return Ok(false);
    }
    let account = account.ok_or(BrakeError::MissingPositions)?;
    require_keys_eq!(account.key(), vault.phoenix.trader, BrakeError::MissingPositions);
    let trader = phoenix::read_trader(account, authority)?;
    Ok(vault.phoenix_sync(now, trader.as_ref().map(|t| &t.seen)))
}

fn settled(vault: &Account<Vault>) -> Settled {
    Settled {
        vault: vault.key(),
        lost: vault.lost(),
        at_risk: vault.at_risk,
        locked_until: vault.locked_until,
    }
}

fn booked(vault: &Account<Vault>, collateral: i64) -> PhoenixBooked {
    PhoenixBooked {
        vault: vault.key(),
        collateral,
        book: vault.phoenix.book,
        reserved: vault.phoenix.reserved,
        lost: vault.lost(),
        at_risk: vault.at_risk,
        owed: vault.funded.owed,
    }
}

#[derive(Accounts)]
pub struct PhoenixRegister<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref()],
        bump = vault.bump,
        has_one = owner @ BrakeError::NotAuthorised,
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: seeds
    #[account(seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: address is derived in the handler
    #[account(mut)]
    pub trader: UncheckedAccount<'info>,
    pub phoenix_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed,
        payer = owner,
        associated_token::mint = phoenix_mint,
        associated_token::authority = authority,
        associated_token::token_program = token_program,
    )]
    pub phoenix_token: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: address
    #[account(address = phoenix::GLOBAL_CONFIG)]
    pub global_config: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::LOG_AUTHORITY)]
    pub log_authority: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::ID)]
    pub phoenix: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Gives the vault an account at Phoenix that only this program can trade or withdraw from.
/// Phoenix registers an account frozen. Unfreezing it takes the signature of a key Phoenix
/// holds, so that step is not here and cannot be.
pub fn handle_phoenix_register(ctx: Context<PhoenixRegister>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.phoenix_clear(), BrakeError::PhoenixInUse);
    let authority = a.authority.key();
    let trader = phoenix::trader_address(&authority);
    require_keys_eq!(a.trader.key(), trader, BrakeError::WrongAccount);

    if a.trader.owner == &system_program::ID && a.trader.data_is_empty() {
        phoenix::register_trader(
            &a.owner,
            &a.authority,
            &a.trader,
            &[
                a.phoenix.to_account_info(),
                a.log_authority.to_account_info(),
                a.global_config.to_account_info(),
                a.system_program.to_account_info(),
            ],
        )?;
    }
    // Anyone can register this address ahead of the owner and pick its settings. What counts is
    // who may act on it, and that nothing has been done with it.
    let found = phoenix::read_trader(&a.trader, &authority)?.ok_or(BrakeError::InvalidPhoenixAccount)?;
    require!(!found.seen.crowded && found.seen.positions.iter().all(|p| !p.open()), BrakeError::InvalidPhoenixAccount);
    // Registering again wipes what the books carry, so it waits until the account holds nothing.
    require!(!a.vault.phoenix.registered() || found.seen.collateral <= 0, BrakeError::PhoenixInUse);

    a.vault.phoenix = Phoenix { trader, token: a.phoenix_token.key(), ..Default::default() };
    Ok(())
}

#[derive(Accounts)]
pub struct PhoenixDeposit<'info> {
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
    #[account(mut, address = vault.phoenix.token @ BrakeError::WrongAccount)]
    pub phoenix_token: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: the mint of the account above
    #[account(mut, address = phoenix_token.mint @ BrakeError::WrongAccount)]
    pub phoenix_mint: UncheckedAccount<'info>,
    /// CHECK: owner and layout are checked when it is read
    #[account(mut, address = vault.phoenix.trader @ BrakeError::WrongAccount)]
    pub trader: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(mut, address = phoenix::GLOBAL_CONFIG)]
    pub global_config: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::LOG_AUTHORITY)]
    pub log_authority: UncheckedAccount<'info>,
    /// CHECK: checked by Phoenix
    #[account(mut)]
    pub global_vault: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::EMBER_STATE)]
    pub ember_state: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(mut, address = phoenix::EMBER_VAULT)]
    pub ember_vault: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::EMBER)]
    pub ember: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::ID)]
    pub phoenix: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Money counts as at risk the moment it moves, against the same limit as everything else, so
/// Phoenix never holds more of the vault's than the limit had room for.
pub fn handle_phoenix_deposit<'info>(ctx: Context<'info, PhoenixDeposit<'info>>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.may_trade(&a.signer.key()), BrakeError::NotAuthorised);
    require!(amount > 0, BrakeError::ZeroAmount);

    let now = Clock::get()?.unix_timestamp;
    let authority = a.authority.key();
    let watched = a.vault.watched().min(ctx.remaining_accounts.len());
    let (jupiter, lists) = ctx.remaining_accounts.split_at(watched);
    let seen = observe(&a.vault, a.token.amount, &authority, jupiter)?;
    let learned = a.vault.reconcile(now, &seen);
    let before = phoenix::read_trader(&a.trader, &authority)?;
    let locked = a.vault.phoenix_sync(now, before.as_ref().map(|t| &t.seen));
    if learned || locked {
        emit!(settled(&a.vault));
        return Ok(());
    }
    let before = before.ok_or(BrakeError::PhoenixUnreadable)?;
    a.vault.check_open(now, amount)?;
    require!(before.seen.flags & phoenix::CAN_DEPOSIT != 0, BrakeError::PhoenixFrozen);
    let wrapped = a.phoenix_token.amount;

    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    phoenix::Wrap {
        authority: a.authority.to_account_info(),
        state: a.ember_state.to_account_info(),
        mint: a.mint.to_account_info(),
        phoenix_mint: a.phoenix_mint.to_account_info(),
        token: a.token.to_account_info(),
        phoenix_token: a.phoenix_token.to_account_info(),
        vault: a.ember_vault.to_account_info(),
        token_program: a.token_program.to_account_info(),
        program: a.ember.to_account_info(),
    }
    .wrap(amount, signer)?;
    phoenix::Exchange {
        authority: a.authority.to_account_info(),
        trader: a.trader.to_account_info(),
        global_config: a.global_config.to_account_info(),
        log_authority: a.log_authority.to_account_info(),
        program: a.phoenix.to_account_info(),
        lists,
    }
    .deposit(&a.phoenix_token.to_account_info(), &a.global_vault, &a.token_program.to_account_info(), amount, signer)?;

    a.token.reload()?;
    a.phoenix_token.reload()?;
    require!(seen.balance.checked_sub(a.token.amount) == Some(amount), BrakeError::WrongAccount);
    require!(a.phoenix_token.amount == wrapped, BrakeError::WrongAccount);
    a.vault.keeps_owed(a.token.amount)?;
    a.vault.balance_moved(seen.balance, a.token.amount);

    let after = phoenix::read_trader(&a.trader, &authority)?.ok_or(BrakeError::PhoenixUnreadable)?;
    require!(before.others == after.others, BrakeError::PhoenixUnreadable);
    a.vault.phoenix_booked(&before.seen, &after.seen, amount, 0, true);
    a.vault.phoenix_cover()?;
    emit!(booked(&a.vault, after.seen.collateral));
    Ok(())
}

#[derive(Accounts)]
pub struct PhoenixOrder<'info> {
    pub signer: Signer<'info>,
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
    /// CHECK: owner and layout are checked when it is read
    #[account(mut, address = vault.phoenix.trader @ BrakeError::WrongAccount)]
    pub trader: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(mut, address = phoenix::GLOBAL_CONFIG)]
    pub global_config: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::LOG_AUTHORITY)]
    pub log_authority: UncheckedAccount<'info>,
    /// CHECK: checked by Phoenix
    #[account(mut)]
    pub perp_asset_map: UncheckedAccount<'info>,
    /// CHECK: checked by Phoenix
    #[account(mut)]
    pub orderbook: UncheckedAccount<'info>,
    /// CHECK: checked by Phoenix
    #[account(mut)]
    pub spline: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::ID)]
    pub phoenix: UncheckedAccount<'info>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct PhoenixOrderArgs {
    pub sell: bool,
    pub base_lots: u64,
    pub min_base_lots: u64,
    pub price_limit: u64,
    pub reduce_only: bool,
}

/// One market order, filled in this instruction or not at all, and judged on what it left
/// behind. An order that adds risk is refused, fill and all, if the account then breaks a rule.
/// A reduce-only order reads no lock and no limit, and needs none of Jupiter's accounts.
pub fn handle_phoenix_order<'info>(ctx: Context<'info, PhoenixOrder<'info>>, args: PhoenixOrderArgs) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.may_trade(&a.signer.key()), BrakeError::NotAuthorised);
    require!(a.vault.phoenix.registered(), BrakeError::NoPhoenixAccount);
    require!(args.base_lots > 0 && args.price_limit > 0, BrakeError::ZeroAmount);

    let now = Clock::get()?.unix_timestamp;
    let authority = a.authority.key();
    let mut lists = ctx.remaining_accounts;
    let mut learned = false;
    if !args.reduce_only {
        let watched = a.vault.watched().min(lists.len());
        let seen = observe(&a.vault, a.token.amount, &authority, &lists[..watched])?;
        learned = a.vault.reconcile(now, &seen);
        lists = &lists[watched..];
    }
    let before = phoenix::read_trader(&a.trader, &authority)?;
    let locked = a.vault.phoenix_sync(now, before.as_ref().map(|t| &t.seen));
    if !args.reduce_only {
        if learned || locked {
            emit!(settled(&a.vault));
            return Ok(());
        }
        require!(before.is_some(), BrakeError::PhoenixUnreadable);
        a.vault.check_open(now, 0)?;
    }

    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    phoenix::Exchange {
        authority: a.authority.to_account_info(),
        trader: a.trader.to_account_info(),
        global_config: a.global_config.to_account_info(),
        log_authority: a.log_authority.to_account_info(),
        program: a.phoenix.to_account_info(),
        lists,
    }
    .market_order(
        &a.perp_asset_map,
        &a.orderbook,
        &a.spline,
        &phoenix::Order {
            sell: args.sell,
            base_lots: args.base_lots,
            min_base_lots: args.min_base_lots,
            price_limit: args.price_limit,
            reduce_only: args.reduce_only,
        },
        signer,
    )?;

    let after = phoenix::read_trader(&a.trader, &authority)?;
    let (Some(before), Some(after)) = (before, after) else {
        // Only a way out gets here. It went out unread, so nothing it returns can be counted:
        // the account is written off, if the sync above had not done so already.
        a.vault.phoenix_sync(now, None);
        emit!(settled(&a.vault));
        return Ok(());
    };
    // Collateral of another kind moving inside the call would make its result untellable. A way
    // out goes through and is written off; anything else is refused.
    let clean = before.others == after.others;
    if args.reduce_only {
        require!(before.seen.reduced_to(&after.seen), BrakeError::NotReducing);
    } else {
        require!(clean, BrakeError::PhoenixUnreadable);
    }
    a.vault.phoenix_booked(&before.seen, &after.seen, 0, 0, clean);
    if !args.reduce_only {
        a.vault.phoenix_cover()?;
        a.vault.check_phoenix_leverage(&after.seen)?;
    }
    emit!(booked(&a.vault, after.seen.collateral));
    Ok(())
}

#[derive(Accounts)]
pub struct PhoenixWithdraw<'info> {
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
    #[account(mut, address = vault.phoenix.token @ BrakeError::WrongAccount)]
    pub phoenix_token: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: the mint of the account above
    #[account(mut, address = phoenix_token.mint @ BrakeError::WrongAccount)]
    pub phoenix_mint: UncheckedAccount<'info>,
    /// CHECK: owner and layout are checked when it is read
    #[account(mut, address = vault.phoenix.trader @ BrakeError::WrongAccount)]
    pub trader: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(mut, address = phoenix::GLOBAL_CONFIG)]
    pub global_config: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::LOG_AUTHORITY)]
    pub log_authority: UncheckedAccount<'info>,
    /// CHECK: checked by Phoenix
    #[account(mut)]
    pub perp_asset_map: UncheckedAccount<'info>,
    /// CHECK: checked by Phoenix
    #[account(mut)]
    pub global_vault: UncheckedAccount<'info>,
    /// CHECK: checked by Phoenix
    #[account(mut)]
    pub withdraw_queue: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::EMBER_STATE)]
    pub ember_state: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(mut, address = phoenix::EMBER_VAULT)]
    pub ember_vault: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::EMBER)]
    pub ember: UncheckedAccount<'info>,
    /// CHECK: address
    #[account(address = phoenix::ID)]
    pub phoenix: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Brings money back to the vault's own token account and nowhere else. It reads no lock and no
/// loss limit. The one rule it does read is the leverage cap, and only while a position is open
/// and the book holds something: collateral the vault counts may not be taken from under a
/// position past the cap, and a position can always be closed first. Once the book is empty,
/// whatever of the vault's is left there is booked as lost already, and taking anything home
/// only lowers what is exposed, so nothing refuses it. `WITHDRAW_ALL` takes everything the
/// account holds as this call reads it, so that nothing sent in ahead of it keeps the account
/// from being seen empty. When Phoenix cannot pay at once it queues the request and pays it
/// later through a token account anyone can send to; that is refused here, which undoes the
/// request.
pub fn handle_phoenix_withdraw<'info>(ctx: Context<'info, PhoenixWithdraw<'info>>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.may_trade(&a.signer.key()), BrakeError::NotAuthorised);
    require!(amount > 0, BrakeError::ZeroAmount);

    let now = Clock::get()?.unix_timestamp;
    let authority = a.authority.key();
    let before = phoenix::read_trader(&a.trader, &authority)?;
    a.vault.phoenix_sync(now, before.as_ref().map(|t| &t.seen));
    let amount = if amount == WITHDRAW_ALL {
        let there = before.as_ref().ok_or(BrakeError::PhoenixUnreadable)?.seen.collateral.max(0) as u64;
        if there == 0 {
            // the look above has seen it empty already
            emit!(settled(&a.vault));
            return Ok(());
        }
        there
    } else {
        amount
    };
    let capped = a.vault.phoenix.book > 0;
    let (balance, wrapped) = (a.token.amount, a.phoenix_token.amount);

    let vault_key = a.vault.key();
    let signer: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault.authority_bump]];
    phoenix::Exchange {
        authority: a.authority.to_account_info(),
        trader: a.trader.to_account_info(),
        global_config: a.global_config.to_account_info(),
        log_authority: a.log_authority.to_account_info(),
        program: a.phoenix.to_account_info(),
        lists: ctx.remaining_accounts,
    }
    .withdraw(
        &a.perp_asset_map,
        &a.global_vault,
        &a.phoenix_token.to_account_info(),
        &a.token_program.to_account_info(),
        &a.withdraw_queue,
        amount,
        signer,
    )?;
    a.phoenix_token.reload()?;
    let paid = a.phoenix_token.amount.saturating_sub(wrapped);
    require!(paid > 0, BrakeError::WithdrawQueued);

    // exactly what was paid, so that tokens anyone else sent to the account stay where they are
    phoenix::Wrap {
        authority: a.authority.to_account_info(),
        state: a.ember_state.to_account_info(),
        mint: a.mint.to_account_info(),
        phoenix_mint: a.phoenix_mint.to_account_info(),
        token: a.token.to_account_info(),
        phoenix_token: a.phoenix_token.to_account_info(),
        vault: a.ember_vault.to_account_info(),
        token_program: a.token_program.to_account_info(),
        program: a.ember.to_account_info(),
    }
    .unwrap(paid, signer)?;
    a.token.reload()?;
    a.phoenix_token.reload()?;
    require!(a.token.amount.checked_sub(balance) == Some(paid), BrakeError::WrongAccount);
    require!(a.phoenix_token.amount == wrapped, BrakeError::WrongAccount);
    a.vault.balance_moved(balance, a.token.amount);

    // An account that cannot be read is written off, and what it pays is plain balance.
    let after = phoenix::read_trader(&a.trader, &authority)?;
    let (Some(before), Some(after)) = (before, after) else {
        a.vault.phoenix_sync(now, None);
        emit!(settled(&a.vault));
        return Ok(());
    };
    a.vault.phoenix_booked(&before.seen, &after.seen, 0, paid, before.others == after.others);
    // with nothing open this asks nothing
    if capped {
        a.vault.check_phoenix_leverage(&after.seen)?;
    }
    emit!(booked(&a.vault, after.seen.collateral));
    Ok(())
}

#[derive(Accounts)]
pub struct PhoenixSync<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.owner.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: seeds
    #[account(seeds = [AUTHORITY_SEED, vault.key().as_ref()], bump = vault.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: owner and layout are checked when it is read
    #[account(address = vault.phoenix.trader @ BrakeError::WrongAccount)]
    pub trader: UncheckedAccount<'info>,
}

/// Anyone may call this. It records what happened to the Phoenix account since this program
/// last touched it: funding the positions settled, and a position somebody else closed.
pub fn handle_phoenix_sync(ctx: Context<PhoenixSync>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.phoenix.registered(), BrakeError::NoPhoenixAccount);
    let now = Clock::get()?.unix_timestamp;
    let trader = phoenix::read_trader(&a.trader, &a.authority.key())?;
    a.vault.phoenix_sync(now, trader.as_ref().map(|t| &t.seen));
    emit!(settled(&a.vault));
    Ok(())
}
