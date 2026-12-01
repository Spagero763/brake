pub mod constants;
pub mod error;
pub mod instructions;
pub mod jupiter;
pub mod phoenix;
pub mod pmamm;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("7rEY6Lo5qDEVtcDjCErAMNgRSTBzVSy5j3Bs9Hc7Dz1A");

#[program]
pub mod brake {
    use super::*;

    pub fn open_vault(ctx: Context<OpenVault>, rules: Rules) -> Result<()> {
        handle_open_vault(ctx, rules)
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        handle_deposit(ctx, amount)
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        handle_withdraw(ctx, amount)
    }

    pub fn set_rules(ctx: Context<Govern>, rules: Rules) -> Result<()> {
        handle_set_rules(ctx, rules)
    }

    pub fn set_trader(ctx: Context<Govern>, trader: Pubkey) -> Result<()> {
        handle_set_trader(ctx, trader)
    }

    pub fn pause(ctx: Context<Govern>, until: i64) -> Result<()> {
        handle_pause(ctx, until)
    }

    pub fn set_share(ctx: Context<Govern>, share_bps: u16) -> Result<()> {
        handle_set_share(ctx, share_bps)
    }

    pub fn claim_share(ctx: Context<ClaimShare>) -> Result<()> {
        handle_claim_share(ctx)
    }

    pub fn perp_open<'info>(ctx: Context<'info, PerpRequest<'info>>, args: PerpOpenArgs) -> Result<()> {
        handle_perp_open(ctx, args)
    }

    pub fn perp_close<'info>(ctx: Context<'info, PerpRequest<'info>>, args: PerpCloseArgs) -> Result<()> {
        handle_perp_close(ctx, args)
    }

    pub fn cancel_request<'info>(ctx: Context<'info, CancelRequest<'info>>) -> Result<()> {
        handle_cancel_request(ctx)
    }

    pub fn bet_buy<'info>(ctx: Context<'info, BetSwap<'info>>, args: BetArgs) -> Result<()> {
        handle_bet_buy(ctx, args)
    }

    pub fn bet_sell<'info>(ctx: Context<'info, BetSwap<'info>>, args: BetArgs) -> Result<()> {
        handle_bet_sell(ctx, args)
    }

    pub fn bet_claim<'info>(ctx: Context<'info, BetClaim<'info>>) -> Result<()> {
        handle_bet_claim(ctx)
    }

    pub fn bet_redeem(ctx: Context<BetRedeem>, pairs: u64) -> Result<()> {
        handle_bet_redeem(ctx, pairs)
    }

    pub fn bet_write_off(ctx: Context<BetWriteOff>) -> Result<()> {
        handle_bet_write_off(ctx)
    }

    pub fn withdraw_sol(ctx: Context<WithdrawSol>, lamports: u64) -> Result<()> {
        handle_withdraw_sol(ctx, lamports)
    }

    pub fn settle<'info>(ctx: Context<'info, Settle<'info>>) -> Result<()> {
        handle_settle(ctx)
    }

    pub fn phoenix_register(ctx: Context<PhoenixRegister>) -> Result<()> {
        handle_phoenix_register(ctx)
    }

    pub fn phoenix_deposit<'info>(ctx: Context<'info, PhoenixDeposit<'info>>, amount: u64) -> Result<()> {
        handle_phoenix_deposit(ctx, amount)
    }

    pub fn phoenix_order<'info>(ctx: Context<'info, PhoenixOrder<'info>>, args: PhoenixOrderArgs) -> Result<()> {
        handle_phoenix_order(ctx, args)
    }

    pub fn phoenix_withdraw<'info>(ctx: Context<'info, PhoenixWithdraw<'info>>, amount: u64) -> Result<()> {
        handle_phoenix_withdraw(ctx, amount)
    }

    pub fn phoenix_sync(ctx: Context<PhoenixSync>) -> Result<()> {
        handle_phoenix_sync(ctx)
    }
}
