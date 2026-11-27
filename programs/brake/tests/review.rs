mod common;

use {
    brake::{
        constants::*,
        error::BrakeError,
        instructions::{PerpCloseArgs, PerpOpenArgs},
        jupiter,
        state::*,
    },
    common::*,
    solana_signer::Signer,
};

const LONG: Side = Side::Long;
const SHORT: Side = Side::Short;
const YES: bool = true;
const NO: bool = false;
const HOUR: i64 = 3_600;
const POSITION_COLLATERAL_USD: usize = 169;
const POSITION_INTEREST_SNAPSHOT: usize = 185;
const CUSTODY_CUMULATIVE_INTEREST: usize = 262;
const INTEREST_SCALE: u128 = 1_000_000_000;

const UNITS: u32 = 600_000;
const NO_LIQUIDITY: (&str, u32) = ("InsufficientLiquidity", 6004);
const SELLS_FOR_NOTHING: (&str, u32) = ("InsufficientOutput", 6005);

fn world() -> (World, solana_keypair::Keypair) {
    World::with_vault(rules(usdc(100), 40), usdc(300))
}

fn filled(w: &mut World, signer: &solana_keypair::Keypair, side: Side, size_usd: u64, collateral: u64) {
    let request = w.open(signer, side, size_usd, collateral).unwrap();
    w.execute_open(side, &request).unwrap();
    w.settle().unwrap();
}

fn fall(w: &mut World, percent: u64) {
    w.set_sol_price(w.sol_price() * (100 - percent) / 100);
}

/// Six decimals.
fn price(w: &World) -> u64 {
    w.sol_price() / 100
}

/// Jupiter moves a custody's running interest rate only when someone trades on it.
fn someone_else_trades(w: &mut World, back_to: &solana_keypair::Keypair, side: Side) {
    let other = w.wallet(usdc(50));
    w.open_vault(&other, rules(usdc(100), 40)).unwrap();
    w.deposit(&other, usdc(50)).unwrap();
    filled(w, &other, side, usdc(20), usdc(5));
    w.use_vault(&back_to.pubkey());
}

/// What the position owes for the time it has been open, by Jupiter's own two numbers.
fn borrow_fee_owed(w: &World, side: Side) -> u64 {
    let rate = w.u128_at(&side.collateral_custody(), CUSTODY_CUMULATIVE_INTEREST);
    let snapshot = w.u128_at(&w.position(side), POSITION_INTEREST_SNAPSHOT);
    ((rate - snapshot) * w.position_size(side) as u128 / INTEREST_SCALE) as u64
}

// Promises 1 and 2: a close no keeper could fill is refused, so none can be parked over a liquidation to cover it.
#[test]
fn close_that_cannot_fill_is_refused_so_none_can_be_parked_over_a_liquidation() {
    let (mut w, owner) = world();
    let purse = w.wallet(usdc(15));
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));

    // a long may only be closed at this price or better, and the market is at half of it
    w.stamp_prices(w.now);
    let counter = w.next_counter();
    let args = PerpCloseArgs { price_slippage: price(&w) * 2, min_out: None, counter };
    let (ix, request) = w.close_ix(&owner, LONG, args);
    refused(w.send(&[World::units(UNITS), ix], &owner, &[]), BrakeError::SlippageTooTight);
    assert!(!w.exists(&request));
    assert_eq!(w.state().pending, Pending::default());

    // with nothing parked, the liquidation is booked in full whatever is sent in, and it locks
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();
    w.top_up(&purse, usdc(15));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(15));
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
    refused(w.open(&owner, SHORT, usdc(200), usdc(50)), BrakeError::Locked);
}

// Known limit: a liquidation that lands in the seconds a fillable close waits still lets a top-up count, up to the cap.
#[test]
fn liquidation_while_a_fillable_close_waits_still_lets_a_top_up_count_up_to_the_cap() {
    let (mut w, owner) = world();
    let purse = w.wallet(usdc(15));
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));

    let request = w.close(&owner, LONG).unwrap();
    let cap = w.state().pending.cap;
    assert!(cap > usdc(14) && cap < usdc(15), "{cap}");
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();
    w.top_up(&purse, cap);
    w.advance(2);
    assert!(w.keeper_decrease(LONG, &request).is_err());
    w.keeper_close_request(LONG, &request, false).unwrap();
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(15) - cap);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, 0);
}

// Promise 1: the cap comes down by the borrow fee owed, so a top-up inside the close of a position held for weeks hides no more than the stated bound.
#[test]
fn borrow_fee_owed_is_in_the_cap_so_a_top_up_hides_no_more_than_the_stated_bound() {
    for side in [LONG, SHORT] {
        let (mut w, owner) = world();
        let purse = w.wallet(usdc(20));
        filled(&mut w, &owner, side, usdc(500), usdc(20));
        w.advance(14 * DAY);
        someone_else_trades(&mut w, &owner, side);

        let owed = borrow_fee_owed(&w, side);
        assert!(owed > usdc(1), "{owed}");
        let collateral = w.position_u64(side, POSITION_COLLATERAL_USD);
        let request = w.close(&owner, side).unwrap();
        let cap = w.state().pending.cap;
        // the price has not moved: the collateral, less the close fee of 7 bps and the borrow fee, plus the slack
        let fee = usdc(500) * 7 / 10_000;
        let slack = usdc(500) * CLOSE_SLACK_BPS / 10_000;
        assert_eq!(cap, collateral - fee - owed + slack);

        w.execute_close(side, &request).unwrap();
        let proceeds = w.vault_balance() - usdc(280);
        w.top_up(&purse, usdc(20));
        w.settle().unwrap();

        let hidden = (usdc(20) - proceeds) - w.state().lost();
        assert_eq!(hidden, cap - proceeds);
        // the slack, plus the 15 bps of size a fair close gives up to what the cap does not model
        let stated = usdc(500) * (CLOSE_SLACK_BPS + 15) / 10_000;
        assert!(hidden <= stated, "{hidden} against {stated}");
        println!("{side:?}: borrow fee {owed}, cap {cap}, proceeds {proceeds}, gap {hidden}");
    }
}

// Known limit: the custody's rate is as old as the last trade on it, and what has accrued since is not in the cap.
#[test]
fn borrow_fee_accrued_since_the_custodys_last_trade_is_not_in_the_cap() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(500), usdc(20));
    w.advance(14 * DAY);

    // nobody has traded on this custody for fourteen days, which the live one never sees
    assert_eq!(borrow_fee_owed(&w, LONG), 0);
    let request = w.close(&owner, LONG).unwrap();
    let cap = w.state().pending.cap;
    w.execute_close(LONG, &request).unwrap();
    let proceeds = w.vault_balance() - usdc(280);
    assert!(cap - proceeds > usdc(3), "{}", cap - proceeds);
}

// Promise 6: a stake in a market drained of liquidity can be written off at once, its tokens go with it, and the loss ages out like any other.
#[test]
fn stake_in_a_market_drained_of_liquidity_can_be_written_off_long_before_its_end() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + 365 * DAY, 5_000);
    w.bet_buy(&owner, &market, YES, usdc(100)).unwrap();
    let tokens = w.held(&market).0;

    w.maker_withdraws_liquidity(&market).unwrap();
    refused_by_market(w.bet_sell(&owner, &market, YES, tokens), NO_LIQUIDITY);
    w.bet_write_off(&owner, &market).unwrap();
    let vault = w.state();
    assert_eq!(vault.lost(), usdc(100));
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.bets[0], Bet::default());
    let (yes, no) = w.outcome_accounts(&market);
    assert!(!w.exists(&yes) && !w.exists(&no));
    refused(w.open(&owner, LONG, usdc(50), usdc(5)), BrakeError::OverLimit);

    w.advance(WINDOW as i64 * DAY);
    w.open(&owner, LONG, usdc(50), usdc(5)).unwrap();
    assert_eq!(w.state().lost(), 0);
}

// Known limit: one outcome token sent in by a stranger cannot be sold and keeps the rent of both outcome accounts out of reach.
#[test]
fn one_stray_token_cannot_be_sold_and_pins_the_rent_of_both_outcome_accounts() {
    let (mut w, owner) = world();
    let pest = w.wallet(usdc(5));
    let market = w.open_market(w.now + HOUR, 5_000);
    w.bet_buy(&owner, &market, YES, usdc(40)).unwrap();
    let tokens = w.held(&market).0;
    w.outside_buy(&pest, &market, NO, usdc(5)).unwrap();
    w.give_tokens(&pest, &market.no_mint, 1);

    w.bet_sell(&owner, &market, YES, tokens).unwrap();
    assert_eq!(w.state().bets[0], Bet::default());
    refused_by_market(w.bet_sell(&owner, &market, NO, 1), SELLS_FOR_NOTHING);

    // with no outcome ever named there is nothing left to try
    w.advance(market.end - w.now);
    refused_by_market(w.bet_claim(&owner, &market), MARKET_UNRESOLVED);
    refused(w.bet_write_off(&owner, &market), BrakeError::NoPosition);
    let (yes, no) = w.outcome_accounts(&market);
    assert!(w.lamports(&yes) + w.lamports(&no) > 4_000_000);
    assert_eq!(w.held(&market), (0, 1));
}

// The leverage rule: an add is judged against what the position is worth now, so one that has lost most of its collateral cannot be levered above the cap.
#[test]
fn losing_position_cannot_be_levered_above_the_cap_with_a_small_add() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    fall(&mut w, 15);

    // 400 against the 21 paid in would be 19x; against the 5.9 that backs it now it is 68x
    refused(w.open(&owner, LONG, usdc(300), usdc(1)), BrakeError::OverLeverage);
    filled(&mut w, &owner, LONG, usdc(100), usdc(1));

    let size = w.position_size(LONG);
    assert_eq!(size, usdc(200));
    // fifteen of the first hundred went with the price
    let equity = w.position_u64(LONG, POSITION_COLLATERAL_USD) - usdc(15);
    let leverage_bps = size * LEVERAGE_ONE as u64 / equity;
    assert!(leverage_bps <= 40 * LEVERAGE_ONE as u64, "{leverage_bps}");
    assert!(leverage_bps > 30 * LEVERAGE_ONE as u64, "{leverage_bps}");
    assert_eq!(w.state().rules.max_leverage_bps, 40 * LEVERAGE_ONE);
}

// Availability: a token account opened by a stranger ahead of the owner is taken as it is, and the vault opens.
#[test]
fn vault_opens_though_a_stranger_opened_its_token_account_first() {
    let mut w = World::new();
    let owner = w.wallet(usdc(300));
    let stranger = w.wallet(usdc(5));
    w.use_vault(&owner.pubkey());

    let create = spl_associated_token_account_interface::instruction::create_associated_token_account(
        &stranger.pubkey(),
        &w.authority,
        &World::usdc_mint(),
        &TOKEN,
    );
    w.send(&[create], &stranger, &[]).unwrap();
    w.top_up(&stranger, usdc(5));

    w.open_vault(&owner, rules(usdc(100), 40)).unwrap();
    let vault = w.state();
    assert_eq!(vault.owner, owner.pubkey());
    assert_eq!(vault.token, w.token);
    assert_eq!(vault.mint, World::usdc_mint());
    // what the stranger left in it is the vault's now
    w.withdraw(&owner, usdc(5)).unwrap();
    assert_eq!(w.wallet_balance(&owner.pubkey()), usdc(305));
}

// The leverage check and the close cap read token amounts as six decimal dollars, so no other token is taken.
#[test]
fn vault_in_a_token_without_six_decimals_is_refused() {
    let mut w = World::new();
    let owner = w.wallet(0);
    for decimals in [5, 9] {
        let mint = w.mint_with_decimals(decimals);
        refused(w.open_vault_in(&owner, rules(usdc(100), 40), mint), BrakeError::InvalidMint);
        assert!(!w.exists(&w.vault));
    }
    let mint = w.mint_with_decimals(6);
    w.open_vault_in(&owner, rules(usdc(100), 40), mint).unwrap();
    assert_eq!(w.state().mint, mint);
}

// Promise 6: pairs held in a market that never resolves redeem through the vault for a unit each, and only what has nothing to pair it is left to write off.
#[test]
fn pairs_held_in_a_market_that_never_resolves_redeem_through_the_vault() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + HOUR, 5_000);
    w.bet_buy(&owner, &market, YES, usdc(40)).unwrap();
    w.bet_buy(&owner, &market, NO, usdc(40)).unwrap();
    w.advance(market.end - w.now);

    let (yes, no) = w.held(&market);
    let pairs = yes.min(no);
    assert!(pairs > usdc(75), "{pairs}");
    refused_by_market(w.bet_sell(&owner, &market, YES, yes), MARKET_EXPIRED);
    refused_by_market(w.bet_claim(&owner, &market), MARKET_UNRESOLVED);

    w.bet_redeem(&owner, &market, pairs).unwrap();
    assert_eq!(w.vault_balance(), usdc(220) + pairs);
    let vault = w.state();
    assert_eq!(vault.bets[0], Bet { market: market.address, cost: usdc(80) - pairs, yes: yes - pairs, no: no - pairs });
    assert_eq!(vault.at_risk, usdc(80) - pairs);
    assert_eq!(vault.lost(), 0);
    assert_eq!(w.held(&market), (yes - pairs, no - pairs));

    // the outcome is not named yet, so what is left goes with the write-off
    w.bet_write_off(&owner, &market).unwrap();
    let vault = w.state();
    assert_eq!(vault.lost(), usdc(80) - pairs);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(w.held(&market), (0, 0));
}

// Promises 2 and 4: the trader key cannot park a request, and one that waits holds back new risk and nothing else.
#[test]
fn trader_cannot_park_a_request_and_a_waiting_one_holds_back_only_new_risk() {
    let (mut w, owner) = world();
    let trader = w.wallet(0);
    w.set_trader(&owner, trader.pubkey()).unwrap();
    let market = w.open_market(w.now + HOUR, 5_000);
    w.bet_buy(&owner, &market, YES, usdc(20)).unwrap();
    let tokens = w.held(&market).0;

    // a long that may pay no more than half the market price would never fill
    w.stamp_prices(w.now);
    let counter = w.next_counter();
    let args = PerpOpenArgs {
        side: jupiter::LONG,
        size_usd: usdc(100),
        collateral: usdc(20),
        price_slippage: price(&w) / 2,
        min_out: Some(0),
        counter,
    };
    let (ix, request) = w.open_ix(&trader, LONG, args);
    refused(w.send(&[World::units(UNITS), ix], &trader, &[]), BrakeError::SlippageTooTight);
    assert!(!w.exists(&request));
    assert_eq!(w.state().pending, Pending::default());

    // one that can fill waits a second or two for its keeper, and the owner's money moves all the while
    let request = w.open(&trader, LONG, usdc(100), usdc(20)).unwrap();
    w.withdraw(&owner, usdc(1)).unwrap();
    w.bet_sell(&owner, &market, YES, tokens).unwrap();
    assert_eq!(w.held(&market).0, 0);
    assert_eq!(w.wallet_balance(&owner.pubkey()), usdc(1));
    // Known limit: one request at a time, so the owner's own open or close waits for this one.
    refused(w.open(&owner, SHORT, usdc(50), usdc(10)), BrakeError::RequestPending);
    refused(w.bet_buy(&owner, &market, YES, usdc(10)), BrakeError::RequestPending);

    w.execute_open(LONG, &request).unwrap();
    w.settle().unwrap();
    assert_eq!(w.state().pending, Pending::default());
}

// Known limit: a close that finds a liquidation elsewhere saves it, reports success and asks Jupiter for nothing; the caller reads the event and asks again.
#[test]
fn close_that_finds_a_liquidation_elsewhere_succeeds_without_asking_for_anything() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));
    filled(&mut w, &owner, SHORT, usdc(100), usdc(20));
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();

    let request = w.close(&owner, SHORT).unwrap();

    assert!(!w.exists(&request));
    assert_eq!(w.state().pending, Pending::default());
    assert_eq!(w.position_size(SHORT), usdc(100));
    assert_eq!(w.state().at_risk, usdc(20));
}

// The leverage cap: an open is checked against its collateral net of what Jupiter takes on the way in, so what Jupiter holds is not levered above the cap.
#[test]
fn position_opened_at_the_cap_is_not_levered_above_it_once_fees_are_taken() {
    for side in [LONG, SHORT] {
        let (mut w, owner) = world();
        refused(w.open(&owner, side, usdc(400), usdc(10)), BrakeError::OverLeverage);
        // forty times what is left of 10 after 20 bps of it and 7 bps of the size
        refused(w.open(&owner, side, usdc(389), usdc(10)), BrakeError::OverLeverage);
        filled(&mut w, &owner, side, usdc(388), usdc(10));

        let collateral = w.position_u64(side, POSITION_COLLATERAL_USD);
        let leverage_bps = w.position_size(side) * LEVERAGE_ONE as u64 / collateral;
        assert!(leverage_bps <= 40 * LEVERAGE_ONE as u64, "{leverage_bps}");
        assert!(leverage_bps > 39 * LEVERAGE_ONE as u64, "{leverage_bps}");
    }
}


/// A close of a long that names the USDC price account in place of SOL's, at a bound of the caller's choosing.
fn close_naming_another_feed(
    w: &mut World,
    signer: &solana_keypair::Keypair,
    bound: u64,
) -> Result<anchor_lang::prelude::Pubkey, String> {
    w.stamp_prices(w.now);
    let counter = w.next_counter();
    let args = PerpCloseArgs { price_slippage: bound, min_out: None, counter };
    let (mut ix, request) = w.close_ix(signer, LONG, args);
    let feed = ix.accounts.iter_mut().find(|a| a.pubkey == key(SOL_ORACLE)).unwrap();
    feed.pubkey = key(USDC_ORACLE);
    w.send(&[World::units(UNITS), ix], signer, &[]).map(|_| request)
}

// Promise 2: a close cannot be parked by naming another feed, and no stake is taken while an honest one waits, so a liquidation behind it locks before the next stake.
#[test]
fn close_naming_another_feed_is_refused_and_no_stake_is_taken_while_a_close_waits() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + HOUR, 5_000);
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));

    let bound = price(&w) * 2;
    refused(close_naming_another_feed(&mut w, &owner, bound), BrakeError::InvalidOracle);
    assert_eq!(w.state().pending, Pending::default());

    let request = w.close(&owner, LONG).unwrap();
    refused(w.bet_buy(&owner, &market, YES, usdc(50)), BrakeError::RequestPending);
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();
    w.settle().unwrap();
    assert_eq!(w.state().lost(), 0);
    refused(w.bet_buy(&owner, &market, YES, usdc(50)), BrakeError::RequestPending);

    // the keeper hands back a close it can no longer fill, and the loss and the lock land before any stake
    w.advance(2);
    assert!(w.keeper_decrease(LONG, &request).is_err());
    w.keeper_close_request(LONG, &request, false).unwrap();
    w.settle().unwrap();
    let vault = w.state();
    assert_eq!(vault.lost(), usdc(15));
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
    refused(w.bet_buy(&owner, &market, YES, usdc(10)), BrakeError::Locked);
}

// Promise 4: the second key cannot choose an unpriced close, so it cannot book a healthy position as lost or lock the vault.
#[test]
fn second_key_cannot_book_a_healthy_position_as_lost_by_naming_another_feed() {
    let (mut w, owner) = world();
    let trader = w.wallet(0);
    w.set_trader(&owner, trader.pubkey()).unwrap();
    filled(&mut w, &trader, LONG, usdc(100), usdc(20));

    let bound = price(&w) / 2;
    refused(close_naming_another_feed(&mut w, &trader, bound), BrakeError::InvalidOracle);
    let request = w.close(&trader, LONG).unwrap();
    assert!(w.state().pending.cap > usdc(19));
    w.execute_close(LONG, &request).unwrap();
    w.settle().unwrap();

    assert!(w.vault_balance() > usdc(299), "{}", w.vault_balance());
    let vault = w.state();
    assert!(vault.lost() < usdc(1), "{}", vault.lost());
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, 0);
    w.open(&owner, SHORT, usdc(50), usdc(10)).unwrap();
}

// Promises 2 and 4: the second key cannot park a close, by another feed or by a bound no keeper fills, so the owner's own close goes out.
#[test]
fn second_key_cannot_park_a_close_and_the_owners_close_goes_out() {
    let (mut w, owner) = world();
    let trader = w.wallet(0);
    w.set_trader(&owner, trader.pubkey()).unwrap();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    filled(&mut w, &owner, SHORT, usdc(100), usdc(20));

    let bound = price(&w) * 2;
    refused(close_naming_another_feed(&mut w, &trader, bound), BrakeError::InvalidOracle);
    let counter = w.next_counter();
    let args = PerpCloseArgs { price_slippage: bound, min_out: None, counter };
    let (ix, _) = w.close_ix(&trader, LONG, args);
    refused(w.send(&[World::units(UNITS), ix], &trader, &[]), BrakeError::SlippageTooTight);
    assert_eq!(w.state().pending, Pending::default());

    let request = w.close(&owner, SHORT).unwrap();
    w.execute_close(SHORT, &request).unwrap();
    w.settle().unwrap();
    assert_eq!(w.position_size(SHORT), 0);
    assert_eq!(w.position_size(LONG), usdc(100));
    assert_eq!(w.state().at_risk, usdc(20));
}

// Promise 1: a stake written off before its market ends takes its tokens with it, so stake in one market cannot build up past the limit.
#[test]
fn stake_written_off_early_is_burned_so_stake_cannot_stack_past_the_limit() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + 40 * DAY, 5_000);

    for _ in 0..2 {
        w.bet_buy(&owner, &market, YES, usdc(100)).unwrap();
        w.bet_write_off(&owner, &market).unwrap();
        assert_eq!(w.held(&market), (0, 0));
        assert_eq!(w.state().lost(), usdc(100));
        w.advance(8 * DAY);
    }
    w.bet_buy(&owner, &market, YES, usdc(100)).unwrap();
    // one limit's worth rides on the outcome, and the books show all of it
    assert_eq!(w.vault_balance(), 0);
    let vault = w.state();
    assert_eq!(vault.at_risk, usdc(100));
    assert_eq!(vault.lost(), 0);
    assert_eq!(w.held(&market), (vault.bets[0].yes, 0));
    assert!(vault.bets[0].yes < usdc(250), "{}", vault.bets[0].yes);

    w.resolve(&market, NO);
    w.bet_claim(&owner, &market).unwrap();
    assert_eq!(w.vault_balance(), 0);
    assert_eq!(w.state().lost(), usdc(100));
}

#[test]
fn stake_written_off_after_the_end_but_before_resolution_is_burned_so_it_cannot_stack() {
    let (mut w, owner) = world();
    let start = w.now;
    let markets: Vec<Market> = (0..3).map(|i| w.open_market(start + HOUR + i * 9 * DAY, 5_000)).collect();

    for (i, market) in markets.iter().enumerate() {
        w.bet_buy(&owner, market, YES, usdc(100)).unwrap();
        if i == 2 {
            break;
        }
        // trading has stopped at the end; with no outcome named, the write-off takes the tokens
        w.advance(market.end - w.now);
        assert!(w.bet_sell(&owner, market, YES, 1).is_err());
        w.bet_write_off(&owner, market).unwrap();
        assert_eq!(w.held(market), (0, 0));
        w.advance(start + (i as i64 + 1) * 9 * DAY - w.now);
    }

    // only the last stake still rides, and the books show it
    assert_eq!(markets.iter().map(|m| w.held(m).0).sum::<u64>(), w.held(&markets[2]).0);
    let vault = w.state();
    assert_eq!(vault.at_risk, usdc(100));
    assert_eq!(vault.lost(), 0);

    w.resolve(&markets[2], NO);
    w.bet_claim(&owner, &markets[2]).unwrap();
    assert_eq!(w.state().lost(), usdc(100));
}
