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
const UNITS: u32 = 600_000;

fn world() -> (World, solana_keypair::Keypair) {
    World::with_vault(rules(usdc(100), 40), usdc(300))
}

/// Opens a position and lets the keeper fill it.
fn filled(w: &mut World, signer: &solana_keypair::Keypair, side: Side, size_usd: u64, collateral: u64) {
    let request = w.open(signer, side, size_usd, collateral).unwrap();
    w.execute_open(side, &request).unwrap();
    w.settle().unwrap();
}

fn fall(w: &mut World, percent: u64) {
    w.set_sol_price(w.sol_price() * (100 - percent) / 100);
}

#[test]
fn long_is_owned_by_the_authority_and_booked_at_risk() {
    let (mut w, owner) = world();

    let request = w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();
    assert_eq!(w.vault_balance(), usdc(280));
    assert_eq!(w.state().pending.request, request);
    w.execute_open(LONG, &request).unwrap();
    w.settle().unwrap();

    assert_eq!(w.position_owner(LONG), w.authority);
    assert_eq!(w.position_size(LONG), usdc(100));
    let vault = w.state();
    assert_eq!(vault.perps[0], Perp { position: w.position(LONG), cost: usdc(20) });
    assert_eq!(vault.at_risk, usdc(20));
    assert_eq!(vault.pending, Pending::default());
    assert_eq!(vault.lost(), 0);
    assert_eq!(w.vault_balance(), usdc(280));
}

#[test]
fn close_pays_the_vault_and_books_the_shortfall() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));

    let request = w.close(&owner, LONG).unwrap();
    assert_eq!(w.vault_balance(), usdc(280));
    w.execute_close(LONG, &request).unwrap();
    let proceeds = w.vault_balance() - usdc(280);
    assert!(proceeds > 0 && proceeds < usdc(20));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(20) - proceeds);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.perps[0], Perp::default());
    assert_eq!(vault.locked_until, 0);
    assert_eq!(w.position_size(LONG), 0);
}

#[test]
fn open_over_the_weekly_limit_is_refused() {
    let (mut w, owner) = world();
    refused(w.open(&owner, LONG, usdc(200), usdc(101)), BrakeError::OverLimit);

    filled(&mut w, &owner, LONG, usdc(200), usdc(70));
    refused(w.open(&owner, SHORT, usdc(100), usdc(31)), BrakeError::OverLimit);
    assert_eq!(w.vault_balance(), usdc(230));
}

#[test]
fn open_over_the_leverage_cap_is_refused() {
    let (mut w, owner) = world();
    refused(w.open(&owner, LONG, usdc(401), usdc(10)), BrakeError::OverLeverage);
    assert_eq!(w.vault_balance(), usdc(300));
    assert_eq!(w.state().at_risk, 0);
}

#[test]
fn liquidation_books_the_collateral_and_locks_but_closing_still_works() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));
    filled(&mut w, &owner, SHORT, usdc(100), usdc(20));

    refused_by_jupiter(w.liquidate(LONG), POSITION_HEALTHY);
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();
    assert_eq!(w.position_size(LONG), 0);
    assert_eq!(w.vault_balance(), usdc(265));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(15));
    assert_eq!(vault.at_risk, usdc(20));
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
    refused(w.open(&owner, LONG, usdc(50), usdc(5)), BrakeError::Locked);

    let request = w.close(&owner, SHORT).unwrap();
    w.execute_close(SHORT, &request).unwrap();
    w.settle().unwrap();
    let vault = w.state();
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.lost(), usdc(15));
    assert!(w.vault_balance() > usdc(285));
}

#[test]
fn trade_that_finds_a_liquidation_saves_the_lock_and_does_not_trade() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();

    let request = w.open(&owner, SHORT, usdc(100), usdc(20)).unwrap();
    assert!(!w.exists(&request));
    assert_eq!(w.vault_balance(), usdc(285));
    let vault = w.state();
    assert_eq!(vault.pending, Pending::default());
    assert_eq!(vault.lost(), usdc(15));
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);

    refused(w.open(&owner, SHORT, usdc(100), usdc(20)), BrakeError::Locked);
}

fn nothing_happened(w: &mut World) {
    assert_eq!(w.vault_balance(), usdc(300));
    w.settle().unwrap();
    let vault = w.state();
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.locked_until, 0);
    assert_eq!(vault.pending, Pending::default());
    assert_eq!(vault.perps[0], Perp::default());
}

#[test]
fn request_the_keeper_turns_down_leaves_nothing_at_risk_lost_or_locked() {
    let (mut w, owner) = world();
    let request = w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();
    assert_eq!(w.state().at_risk, usdc(20));

    w.refund(LONG, &request).unwrap();
    nothing_happened(&mut w);
    w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();
}

#[test]
fn request_that_expires_leaves_nothing_at_risk_lost_or_locked() {
    let (mut w, owner) = world();
    let request = w.open(&owner, SHORT, usdc(100), usdc(20)).unwrap();
    assert_eq!(w.state().at_risk, usdc(20));

    w.expire_and_refund(SHORT, &request).unwrap();
    nothing_happened(&mut w);
    w.open(&owner, SHORT, usdc(100), usdc(20)).unwrap();
}

#[test]
fn add_filled_after_a_liquidation_books_the_earlier_collateral_and_locks() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));

    let add = w.open(&owner, LONG, usdc(50), usdc(10)).unwrap();
    assert_eq!(w.state().at_risk, usdc(25));
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();
    w.execute_open(LONG, &add).unwrap();
    assert_eq!(w.position_size(LONG), usdc(50));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(15));
    assert_eq!(vault.at_risk, usdc(10));
    assert_eq!(vault.perps[0], Perp { position: w.position(LONG), cost: usdc(10) });
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
}

#[test]
fn short_with_usdc_collateral_opens_closes_and_settles() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, SHORT, usdc(100), usdc(20));
    assert_eq!(w.position_owner(SHORT), w.authority);
    assert_eq!(w.position_size(SHORT), usdc(100));
    assert_eq!(w.state().at_risk, usdc(20));

    let request = w.close(&owner, SHORT).unwrap();
    w.execute_close(SHORT, &request).unwrap();
    let proceeds = w.vault_balance() - usdc(280);
    assert!(proceeds > 0 && proceeds < usdc(20));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(20) - proceeds);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, 0);
    assert_eq!(w.position_size(SHORT), 0);
}

#[test]
fn deposit_and_withdraw_go_through_while_an_open_waits() {
    let (mut w, owner) = world();
    let funder = w.wallet(usdc(50));
    let request = w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();

    w.deposit(&funder, usdc(50)).unwrap();
    w.withdraw(&owner, usdc(30)).unwrap();
    assert_eq!(w.vault_balance(), usdc(300));
    assert_eq!(w.wallet_balance(&owner.pubkey()), usdc(30));

    w.execute_open(LONG, &request).unwrap();
    w.settle().unwrap();
    let vault = w.state();
    assert_eq!(vault.at_risk, usdc(20));
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.pending, Pending::default());
}

#[test]
fn deposit_and_withdrawal_while_a_close_waits_leave_the_booked_loss_exact() {
    let (mut w, owner) = world();
    let funder = w.wallet(usdc(50));
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));

    let request = w.close(&owner, LONG).unwrap();
    assert_eq!(w.state().pending.mark, usdc(280) as i64);
    w.deposit(&funder, usdc(50)).unwrap();
    w.withdraw(&owner, usdc(120)).unwrap();
    assert_eq!(w.state().pending.mark, usdc(210) as i64);

    w.execute_close(LONG, &request).unwrap();
    let proceeds = w.vault_balance() - usdc(210);
    assert!(proceeds > 0 && proceeds < usdc(20));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(20) - proceeds);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, 0);
}

#[test]
fn proceeds_withdrawn_before_they_are_booked_still_count() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, SHORT, usdc(100), usdc(20));

    let request = w.close(&owner, SHORT).unwrap();
    w.execute_close(SHORT, &request).unwrap();
    let proceeds = w.vault_balance() - usdc(280);
    w.withdraw(&owner, usdc(280) + proceeds).unwrap();
    // more has left than was there when the close was asked for
    assert_eq!(w.state().pending.mark, -(proceeds as i64));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(20) - proceeds);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.locked_until, 0);
}

/// The closest a bound may sit to the market, and one unit closer than that.
fn bounds(w: &World, buying: bool) -> (u64, u64) {
    let price = w.sol_price() / 100;
    let margin = (price * MIN_SLIPPAGE_BPS).div_ceil(10_000);
    if buying {
        (price + margin, price + margin - 1)
    } else {
        (price - margin, price - margin + 1)
    }
}

#[test]
fn bound_too_close_to_the_market_is_refused_on_open_and_on_close_for_both_sides() {
    for side in [LONG, SHORT] {
        let (mut w, owner) = world();
        w.stamp_prices(w.now);
        let open = |w: &mut World, price_slippage: u64| {
            let args = PerpOpenArgs {
                side: if side == LONG { jupiter::LONG } else { jupiter::SHORT },
                size_usd: usdc(100),
                collateral: usdc(20),
                price_slippage,
                min_out: (side == LONG).then_some(0),
                counter: w.next_counter(),
            };
            let (ix, request) = w.open_ix(&owner, side, args);
            w.send(&[World::units(UNITS), ix], &owner, &[]).map(|_| request)
        };
        // opening a long buys, opening a short sells
        let (loose, tight) = bounds(&w, side == LONG);
        refused(open(&mut w, tight), BrakeError::SlippageTooTight);
        assert_eq!(w.state().pending, Pending::default());
        assert_eq!(w.vault_balance(), usdc(300));
        let request = open(&mut w, loose).unwrap();
        // a bound at the margin is one the keeper fills
        w.execute_open(side, &request).unwrap();
        w.settle().unwrap();
        assert_eq!(w.position_size(side), usdc(100));

        let close = |w: &mut World, price_slippage: u64| {
            let args = PerpCloseArgs { price_slippage, min_out: None, counter: w.next_counter() };
            let (ix, request) = w.close_ix(&owner, side, args);
            w.send(&[World::units(UNITS), ix], &owner, &[]).map(|_| request)
        };
        // closing a long sells, closing a short buys
        let (loose, tight) = bounds(&w, side == SHORT);
        refused(close(&mut w, tight), BrakeError::SlippageTooTight);
        assert_eq!(w.state().pending, Pending::default());
        let request = close(&mut w, loose).unwrap();
        w.execute_close(side, &request).unwrap();
        w.settle().unwrap();
        assert_eq!(w.position_size(side), 0);
        assert_eq!(w.state().at_risk, 0);
    }
}

#[test]
fn open_against_a_stale_price_or_another_markets_price_is_refused() {
    let (mut w, owner) = world();
    let long = |w: &mut World| PerpOpenArgs {
        side: jupiter::LONG,
        size_usd: usdc(100),
        collateral: usdc(20),
        price_slippage: w.sol_price() / 50,
        min_out: Some(0),
        counter: w.next_counter(),
    };

    w.stamp_prices(w.now - MAX_PRICE_AGE - 1);
    let args = long(&mut w);
    let (ix, _) = w.open_ix(&owner, LONG, args);
    refused(w.send(&[World::units(UNITS), ix], &owner, &[]), BrakeError::StaleOracle);

    w.stamp_prices(w.now);
    let args = long(&mut w);
    let (ix, _) = w.open_ix_priced_by(&owner, LONG, args, key(USDC_ORACLE));
    refused(w.send(&[World::units(UNITS), ix], &owner, &[]), BrakeError::InvalidOracle);

    assert_eq!(w.state().at_risk, 0);
    assert_eq!(w.vault_balance(), usdc(300));
    let args = long(&mut w);
    let (ix, _) = w.open_ix(&owner, LONG, args);
    w.send(&[World::units(UNITS), ix], &owner, &[]).unwrap();
}

#[test]
fn stranger_cannot_trade_the_vault() {
    let (mut w, owner) = world();
    let stranger = w.wallet(0);
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));

    refused(w.open(&stranger, SHORT, usdc(100), usdc(20)), BrakeError::NotAuthorised);
    refused(w.close(&stranger, LONG), BrakeError::NotAuthorised);
    assert_eq!(w.state().pending, Pending::default());
    assert_eq!(w.vault_balance(), usdc(280));
}

#[test]
fn trader_can_open_and_close_but_not_withdraw_or_change_rules() {
    let (mut w, owner) = world();
    let trader = w.wallet(0);
    refused(w.set_trader(&trader, trader.pubkey()), BrakeError::NotAuthorised);
    w.set_trader(&owner, trader.pubkey()).unwrap();

    filled(&mut w, &trader, LONG, usdc(100), usdc(20));
    assert_eq!(w.state().at_risk, usdc(20));
    let request = w.close(&trader, LONG).unwrap();
    w.execute_close(LONG, &request).unwrap();
    w.settle().unwrap();
    assert_eq!(w.state().at_risk, 0);

    refused(w.withdraw(&trader, usdc(10)), BrakeError::NotAuthorised);
    refused(w.set_rules(&trader, rules(usdc(1_000), 40)), BrakeError::NotAuthorised);
    refused(w.pause(&trader, w.now + DAY), BrakeError::NotAuthorised);
    assert_eq!(w.wallet_balance(&trader.pubkey()), 0);
    assert_eq!(w.state().rules, rules(usdc(100), 40));
}

#[test]
fn tightening_the_weekly_limit_is_immediate() {
    let (mut w, owner) = world();
    w.set_rules(&owner, rules(usdc(30), 40)).unwrap();
    assert_eq!(w.state().rules, rules(usdc(30), 40));
    refused(w.open(&owner, LONG, usdc(100), usdc(40)), BrakeError::OverLimit);
}

#[test]
fn loosening_the_weekly_limit_waits_72_hours() {
    let (mut w, owner) = world();
    w.set_rules(&owner, rules(usdc(200), 40)).unwrap();
    let vault = w.state();
    assert_eq!(vault.rules, rules(usdc(100), 40));
    assert_eq!(vault.queued, rules(usdc(200), 40));
    assert_eq!(vault.queued_at, w.now + LOOSEN_DELAY);

    refused(w.open(&owner, LONG, usdc(300), usdc(150)), BrakeError::OverLimit);
    w.advance(LOOSEN_DELAY - 1);
    refused(w.open(&owner, LONG, usdc(300), usdc(150)), BrakeError::OverLimit);
    w.advance(1);
    w.open(&owner, LONG, usdc(300), usdc(150)).unwrap();

    let vault = w.state();
    assert_eq!(vault.rules, rules(usdc(200), 40));
    assert_eq!(vault.at_risk, usdc(150));
}

#[test]
fn fill_comes_a_second_or_more_after_the_request_and_stamps_the_position() {
    let (mut w, owner) = world();
    for side in [LONG, SHORT] {
        for (size, collateral) in [(100, 20), (50, 10)] {
            let request = w.open(&owner, side, usdc(size), usdc(collateral)).unwrap();
            let requested_at = w.now;
            assert!(w.position_updated(side) <= requested_at);
            refused_by_jupiter(w.keeper_increase(side, &request), REQUEST_TOO_RECENT);

            w.advance(1);
            w.keeper_increase(side, &request).unwrap();
            assert_eq!(w.position_updated(side), requested_at + 1);
            w.keeper_close_request(side, &request, true).unwrap();
            w.settle().unwrap();
        }
    }
    assert_eq!(w.state().at_risk, usdc(60));
}

#[test]
fn refund_leaves_the_position_stamp_alone() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    let stamp = w.position_updated(LONG);

    w.advance(10);
    let add = w.open(&owner, LONG, usdc(50), usdc(10)).unwrap();
    assert_eq!(w.position_updated(LONG), stamp);
    w.advance(5);
    w.refund(LONG, &add).unwrap();
    assert_eq!(w.position_updated(LONG), stamp);
}

#[test]
fn liquidation_stamps_the_position() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));
    w.advance(10);
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();
    assert_eq!(w.position_updated(LONG), w.now);
}

#[test]
fn top_up_after_a_fill_does_not_pass_for_a_refund() {
    let (mut w, owner) = world();
    let donor = w.wallet(usdc(20));
    let request = w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();
    w.execute_open(LONG, &request).unwrap();
    w.top_up(&donor, usdc(20));
    assert_eq!(w.vault_balance(), usdc(300));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.perps[0], Perp { position: w.position(LONG), cost: usdc(20) });
    assert_eq!(vault.at_risk, usdc(20));
    assert_eq!(vault.pending, Pending::default());
    w.close(&owner, LONG).unwrap();
}

#[test]
fn top_up_after_a_losing_close_hides_no_more_than_the_slack() {
    let (mut w, owner) = world();
    let donor = w.wallet(usdc(20));
    filled(&mut w, &owner, LONG, usdc(300), usdc(20));
    fall(&mut w, 3);

    let request = w.close(&owner, LONG).unwrap();
    let cap = w.state().pending.cap;
    w.execute_close(LONG, &request).unwrap();
    let proceeds = w.vault_balance() - usdc(280);
    assert!(proceeds < cap && cap < usdc(20));
    w.top_up(&donor, usdc(20));
    w.settle().unwrap();

    let booked = w.state().lost();
    let true_loss = usdc(20) - proceeds;
    assert_eq!(booked, usdc(20) - cap);
    assert_eq!(true_loss - booked, cap - proceeds);
    // what a fair close gives up to the close fee and the swap back, under 15 bps of size
    let fees = usdc(300) * 15 / 10_000;
    assert!(cap - proceeds <= usdc(300) * CLOSE_SLACK_BPS / 10_000 + fees);
}

#[test]
fn liquidation_while_a_close_waits_books_the_whole_cost_and_locks() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(500), usdc(15));
    let request = w.close(&owner, LONG).unwrap();
    fall(&mut w, 6);
    w.liquidate(LONG).unwrap();

    w.settle().unwrap();
    assert_eq!(w.state().lost(), 0);
    assert_eq!(w.state().at_risk, usdc(15));

    w.advance(2);
    assert!(w.keeper_decrease(LONG, &request).is_err());
    w.keeper_close_request(LONG, &request, false).unwrap();
    assert_eq!(w.vault_balance(), usdc(285));
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.lost(), usdc(15));
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.perps[0], Perp::default());
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
}

#[test]
fn refunded_add_releases_only_the_add() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    let add = w.open(&owner, LONG, usdc(50), usdc(10)).unwrap();
    assert_eq!(w.state().at_risk, usdc(30));

    w.refund(LONG, &add).unwrap();
    w.settle().unwrap();

    let vault = w.state();
    assert_eq!(vault.perps[0], Perp { position: w.position(LONG), cost: usdc(20) });
    assert_eq!(vault.at_risk, usdc(20));
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.locked_until, 0);
    assert_eq!(w.position_size(LONG), usdc(100));
    assert_eq!(w.vault_balance(), usdc(280));
}

#[test]
fn close_against_a_stale_price_is_refused_and_goes_out_once_the_price_is_fresh() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    let feed = key(SOL_ORACLE);

    w.set_oracle(&feed, w.sol_price(), w.now - MAX_PRICE_AGE - 1);
    refused(w.close_priced_by(&owner, LONG, feed), BrakeError::StaleOracle);
    assert_eq!(w.state().pending, Pending::default());

    let request = w.close(&owner, LONG).unwrap();
    w.execute_close(LONG, &request).unwrap();
    w.settle().unwrap();
    assert_eq!(w.state().at_risk, 0);
}

#[test]
fn close_against_a_price_at_the_age_limit_is_still_valued() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    let feed = key(SOL_ORACLE);

    w.set_oracle(&feed, w.sol_price(), w.now - MAX_PRICE_AGE);
    w.close_priced_by(&owner, LONG, feed).unwrap();
    let cap = w.state().pending.cap;
    assert!(cap > usdc(19) && cap < usdc(20), "{cap}");
}

#[test]
fn close_against_another_markets_price_is_refused() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    w.stamp_prices(w.now);
    refused(w.close_priced_by(&owner, LONG, key(USDC_ORACLE)), BrakeError::InvalidOracle);
    assert_eq!(w.state().pending, Pending::default());
    assert_eq!(w.position_size(LONG), usdc(100));
}

#[test]
fn close_against_a_feed_jupiter_has_laid_out_anew_goes_through_and_books_the_whole_cost() {
    for broken in ["tag", "owner", "length"] {
        let (mut w, owner) = world();
        filled(&mut w, &owner, LONG, usdc(100), usdc(20));
        let feed = key(SOL_ORACLE);
        w.stamp_prices(w.now);
        let intact = w.svm.get_account(&feed).unwrap();
        let mut account = intact.clone();
        match broken {
            "tag" => account.data[0] ^= 1,
            "owner" => account.owner = SYSTEM,
            // shorter than the program accepts, long enough for the harness to read the price
            _ => account.data.truncate(180),
        }
        w.svm.set_account(feed, account).unwrap();

        // Jupiter does not read the feed to take the request, only to fill it
        let request = w.close_priced_by(&owner, LONG, feed).unwrap();
        assert_eq!(w.state().pending.cap, 0);
        w.svm.set_account(feed, intact).unwrap();

        w.execute_close(LONG, &request).unwrap();
        assert!(w.vault_balance() > usdc(299));
        w.settle().unwrap();
        let vault = w.state();
        assert_eq!(vault.lost(), usdc(20), "{broken}");
        assert_eq!(vault.at_risk, 0);
        assert_eq!(vault.perps[0], Perp::default());
        assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
    }
}

#[test]
fn pause_blocks_opens_until_it_ends_and_never_blocks_a_close() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, LONG, usdc(100), usdc(20));
    let until = w.now + 3_600;
    w.pause(&owner, until).unwrap();
    refused(w.open(&owner, SHORT, usdc(100), usdc(20)), BrakeError::Locked);

    let request = w.close(&owner, LONG).unwrap();
    w.execute_close(LONG, &request).unwrap();
    w.settle().unwrap();
    assert_eq!(w.state().at_risk, 0);

    w.advance(until - w.now - 1);
    refused(w.open(&owner, SHORT, usdc(100), usdc(20)), BrakeError::Locked);
    w.advance(1);
    w.open(&owner, SHORT, usdc(100), usdc(20)).unwrap();
}

#[test]
fn owner_can_withdraw_an_open_the_keeper_never_fills() {
    let (mut w, owner) = world();
    w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();
    assert_eq!(w.vault_balance(), usdc(280));
    // one request at a time
    refused(w.open(&owner, SHORT, usdc(50), usdc(10)), BrakeError::RequestPending);

    // Jupiter only lets an owner take a request back once the keeper's time is up
    refused_by_jupiter(w.cancel(&owner, LONG), ("InstructionNotAllowed", 6027));
    w.advance(REQUEST_LIFETIME + 1);
    w.cancel(&owner, LONG).unwrap();

    assert_eq!(w.vault_balance(), usdc(300));
    let vault = w.state();
    assert_eq!(vault.pending, Pending::default());
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.lost(), 0);
    assert!(!vault.locked(w.now));
    w.withdraw(&owner, usdc(300)).unwrap();
}

#[test]
fn withdrawing_a_close_request_leaves_the_position_open_and_tracked() {
    let (mut w, owner) = world();
    filled(&mut w, &owner, SHORT, usdc(100), usdc(20));
    w.close(&owner, SHORT).unwrap();

    w.advance(REQUEST_LIFETIME + 1);
    w.cancel(&owner, SHORT).unwrap();

    assert_eq!(w.position_size(SHORT), usdc(100));
    let vault = w.state();
    assert_eq!(vault.pending, Pending::default());
    assert_eq!(vault.at_risk, usdc(20));
    assert_eq!(vault.lost(), 0);

    let request = w.close(&owner, SHORT).unwrap();
    w.execute_close(SHORT, &request).unwrap();
    w.settle().unwrap();
    assert_eq!(w.state().at_risk, 0);
}

#[test]
fn only_the_owner_or_trader_can_withdraw_a_request() {
    let (mut w, owner) = world();
    let stranger = w.wallet(0);
    w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();

    w.advance(REQUEST_LIFETIME + 1);
    refused(w.cancel(&stranger, LONG), BrakeError::NotAuthorised);
    assert_eq!(w.state().at_risk, usdc(20));
}

#[test]
fn open_makes_up_a_drained_rent_float_from_the_signer() {
    let (mut w, owner) = world();
    let float = w.lamports(&w.authority);
    w.withdraw_sol(&owner, float).unwrap();
    assert_eq!(w.lamports(&w.authority), 0);

    let request = w.open(&owner, LONG, usdc(100), usdc(20)).unwrap();
    w.execute_open(LONG, &request).unwrap();
    w.settle().unwrap();

    assert_eq!(w.state().at_risk, usdc(20));
    assert!(w.lamports(&w.authority) > 0);
}
