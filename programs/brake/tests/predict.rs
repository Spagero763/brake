mod common;

use {
    brake::{constants::*, error::BrakeError, state::*},
    common::*,
    solana_signer::Signer,
};

const YES: bool = true;
const NO: bool = false;
const HOUR: i64 = 3_600;

/// What a transaction costs the one who signs it, in lamports.
const FEE: u64 = 5_000;

fn world() -> (World, solana_keypair::Keypair) {
    World::with_vault(rules(usdc(100), 40), usdc(300))
}

/// An even market with an hour to run.
fn market(w: &mut World) -> Market {
    w.open_market(w.now + HOUR, 5_000)
}

/// Stakes on YES and returns the tokens that bought.
fn staked(w: &mut World, owner: &solana_keypair::Keypair, market: &Market, amount: u64) -> u64 {
    let before = w.held(market).0;
    w.bet_buy(owner, market, YES, amount).unwrap();
    w.held(market).0 - before
}

fn outcome_accounts_are_closed(w: &World, market: &Market) -> bool {
    let (yes, no) = w.outcome_accounts(market);
    !w.exists(&yes) && !w.exists(&no)
}

#[test]
fn buy_takes_exactly_the_stake_and_the_authority_holds_the_tokens_at_risk() {
    let (mut w, owner) = world();
    let market = market(&mut w);

    w.bet_buy(&owner, &market, YES, usdc(40)).unwrap();

    assert_eq!(w.vault_balance(), usdc(260));
    // at even odds a unit buys close to two tokens
    let (yes, no) = w.held(&market);
    assert!(yes > usdc(70) && yes < usdc(80), "{yes}");
    assert_eq!(no, 0);
    let vault = w.state();
    assert_eq!(vault.bets[0], Bet { market: market.address, cost: usdc(40), yes, no: 0 });
    assert_eq!(vault.at_risk, usdc(40));
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.locked_until, 0);
}

#[test]
fn buy_over_the_weekly_limit_is_refused() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    refused(w.bet_buy(&owner, &market, YES, usdc(101)), BrakeError::OverLimit);

    w.bet_buy(&owner, &market, YES, usdc(70)).unwrap();
    refused(w.bet_buy(&owner, &market, NO, usdc(31)), BrakeError::OverLimit);
    w.bet_buy(&owner, &market, NO, usdc(30)).unwrap();

    let (yes, no) = w.held(&market);
    let vault = w.state();
    assert_eq!(vault.bets[0], Bet { market: market.address, cost: usdc(100), yes, no });
    assert_eq!(vault.at_risk, usdc(100));
    assert_eq!(w.vault_balance(), usdc(200));
}

#[test]
fn pause_blocks_a_buy_and_never_a_sell() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(20));

    w.pause(&owner, w.now + HOUR / 2).unwrap();
    refused(w.bet_buy(&owner, &market, YES, usdc(10)), BrakeError::Locked);
    assert_eq!(w.vault_balance(), usdc(280));

    w.bet_sell(&owner, &market, YES, tokens).unwrap();
    assert_eq!(w.state().at_risk, 0);
    assert_eq!(w.held(&market), (0, 0));
}

#[test]
fn partial_sell_pays_the_stake_down_and_the_last_sell_books_what_never_came_back() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(40));

    w.bet_sell(&owner, &market, YES, tokens / 2).unwrap();
    let first = w.vault_balance() - usdc(260);
    assert!(first > 0 && first < usdc(40));
    let (left, vault) = (tokens - tokens / 2, w.state());
    assert_eq!(vault.bets[0], Bet { market: market.address, cost: usdc(40) - first, yes: left, no: 0 });
    assert_eq!(vault.at_risk, usdc(40) - first);
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.room(), usdc(60) + first);

    w.bet_sell(&owner, &market, YES, left).unwrap();
    let back = w.vault_balance() - usdc(260);
    assert!(back > first && back < usdc(40));
    let vault = w.state();
    assert_eq!(vault.lost(), usdc(40) - back);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.locked_until, 0);
    assert_eq!(w.held(&market), (0, 0));
}

#[test]
fn selling_for_more_than_was_staked_books_no_loss_and_leaves_the_limit_as_it_was() {
    let (mut w, owner) = world();
    let crowd = w.wallet(usdc(600));
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(40));

    w.outside_buy(&crowd, &market, YES, usdc(600)).unwrap();
    w.bet_sell(&owner, &market, YES, tokens).unwrap();

    assert!(w.vault_balance() > usdc(300));
    let vault = w.state();
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.room(), usdc(100));
    refused(w.bet_buy(&owner, &market, YES, usdc(101)), BrakeError::OverLimit);
}

#[test]
fn stake_paid_down_in_full_keeps_its_slot_and_a_profit_on_the_rest_books_nothing() {
    let (mut w, owner) = world();
    let crowd = w.wallet(usdc(600));
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(20));
    w.outside_buy(&crowd, &market, YES, usdc(600)).unwrap();

    let kept = tokens / 10;
    w.bet_sell(&owner, &market, YES, tokens - kept).unwrap();
    assert!(w.vault_balance() > usdc(300));
    let vault = w.state();
    assert_eq!(vault.bets[0], Bet { market: market.address, cost: 0, yes: kept, no: 0 });
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.room(), usdc(100));
    assert!(!outcome_accounts_are_closed(&w, &market));

    w.resolve(&market, YES);
    w.bet_claim(&owner, &market).unwrap();
    let vault = w.state();
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.room(), usdc(100));
}

/// A YES stake of 40 sold out after the price has fallen. With `gift`, YES tokens bought outside
/// are sent to the authority first and sold along. Returns the loss booked and the vault's balance.
fn losing_sell(gift: bool) -> (u64, u64) {
    let (mut w, owner) = world();
    let crowd = w.wallet(usdc(600));
    let giver = w.wallet(usdc(40));
    let market = market(&mut w);
    w.bet_buy(&owner, &market, YES, usdc(40)).unwrap();
    w.outside_buy(&crowd, &market, NO, usdc(600)).unwrap();
    w.outside_buy(&giver, &market, YES, usdc(40)).unwrap();
    if gift {
        let bought = w.balance(&token_account(&giver.pubkey(), &market.yes_mint));
        w.give_tokens(&giver, &market.yes_mint, bought);
    }

    let (yes, _) = w.held(&market);
    w.bet_sell(&owner, &market, YES, yes).unwrap();
    let vault = w.state();
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.at_risk, 0);
    (vault.lost(), w.vault_balance())
}

#[test]
fn tokens_sent_in_before_a_losing_sell_do_not_shrink_the_loss() {
    let (lost, balance) = losing_sell(false);
    let (lost_with_gift, balance_with_gift) = losing_sell(true);

    assert!(lost > usdc(10), "{lost}");
    // the larger sale fetches a worse price for every token in it, the vault's own included
    assert!(lost_with_gift >= lost, "{lost_with_gift} against {lost}");
    assert!(balance_with_gift > balance + usdc(30), "{balance_with_gift} against {balance}");
}

#[test]
fn winning_tokens_sent_in_before_a_losing_claim_do_not_shrink_the_loss() {
    let (mut w, owner) = world();
    let giver = w.wallet(usdc(60));
    let market = market(&mut w);
    w.bet_buy(&owner, &market, YES, usdc(40)).unwrap();
    w.outside_buy(&giver, &market, NO, usdc(60)).unwrap();
    w.give_tokens(&giver, &market.no_mint, usdc(40));

    w.resolve(&market, NO);
    w.bet_claim(&owner, &market).unwrap();

    // what the given tokens pay still lands in the vault
    assert_eq!(w.vault_balance(), usdc(300));
    let vault = w.state();
    assert_eq!(vault.lost(), usdc(40));
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.room(), usdc(60));
}

#[test]
fn sell_that_exits_closes_the_outcome_accounts_and_hands_their_rent_back() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let funds = w.lamports(&owner.pubkey());

    let tokens = staked(&mut w, &owner, &market, usdc(40));
    let (yes, no) = w.outcome_accounts(&market);
    let rent = w.lamports(&yes) + w.lamports(&no);
    assert!(rent > 0);
    assert_eq!(w.lamports(&owner.pubkey()), funds - rent - FEE);

    w.bet_sell(&owner, &market, YES, tokens).unwrap();
    assert!(outcome_accounts_are_closed(&w, &market));
    assert_eq!(w.lamports(&owner.pubkey()), funds - 2 * FEE);
    assert_eq!(w.lamports(&w.authority), RENT_FLOAT);
}

#[test]
fn one_stray_token_does_not_stop_an_exit_and_keeps_both_accounts_for_a_later_claim() {
    let (mut w, owner) = world();
    let pest = w.wallet(usdc(5));
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(40));
    w.outside_buy(&pest, &market, NO, usdc(5)).unwrap();
    w.give_tokens(&pest, &market.no_mint, 1);
    let funds = w.lamports(&owner.pubkey());

    w.bet_sell(&owner, &market, YES, tokens).unwrap();

    let back = w.vault_balance() - usdc(260);
    let vault = w.state();
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.lost(), usdc(40) - back);
    assert_eq!(vault.at_risk, 0);
    let (yes, no) = w.outcome_accounts(&market);
    // the market's claim needs both accounts, so neither is closed yet
    assert!(w.exists(&yes) && w.exists(&no));
    assert_eq!(w.held(&market), (0, 1));
    assert_eq!(w.lamports(&owner.pubkey()), funds - FEE);

    w.resolve(&market, NO);
    w.bet_claim(&owner, &market).unwrap();
    assert_eq!(w.vault_balance(), usdc(260) + back + 1);
    assert_eq!(w.state().lost(), usdc(40) - back);
    assert!(outcome_accounts_are_closed(&w, &market));
}

#[test]
fn market_lost_books_the_stake_still_out_closes_the_outcome_accounts_and_does_not_lock() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(40));
    w.bet_sell(&owner, &market, YES, tokens / 4).unwrap();
    let back = w.vault_balance() - usdc(260);

    w.resolve(&market, NO);
    w.bet_claim(&owner, &market).unwrap();

    assert_eq!(w.vault_balance(), usdc(260) + back);
    let vault = w.state();
    assert_eq!(vault.lost(), usdc(40) - back);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.locked_until, 0);
    assert!(outcome_accounts_are_closed(&w, &market));
}

#[test]
fn market_won_pays_one_for_each_token_and_books_no_loss() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(40));

    w.resolve(&market, YES);
    w.bet_claim(&owner, &market).unwrap();

    assert_eq!(w.vault_balance(), usdc(260) + tokens);
    let vault = w.state();
    assert_eq!(vault.lost(), 0);
    assert_eq!(vault.at_risk, 0);
    assert_eq!(vault.bets[0], Bet::default());
    assert_eq!(vault.room(), usdc(100));
    assert!(outcome_accounts_are_closed(&w, &market));
}

#[test]
fn claim_forwards_the_rent_of_the_outcome_accounts_to_the_owner() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let funds = w.lamports(&owner.pubkey());

    w.bet_buy(&owner, &market, YES, usdc(40)).unwrap();
    w.resolve(&market, YES);
    w.bet_claim(&owner, &market).unwrap();

    assert_eq!(w.lamports(&owner.pubkey()), funds - 2 * FEE);
    assert_eq!(w.lamports(&w.authority), RENT_FLOAT);
}

#[test]
fn bet_and_a_perps_position_share_one_limit() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    w.bet_buy(&owner, &market, YES, usdc(70)).unwrap();

    refused(w.open(&owner, Side::Long, usdc(100), usdc(31)), BrakeError::OverLimit);
    let request = w.open(&owner, Side::Long, usdc(100), usdc(30)).unwrap();
    w.execute_open(Side::Long, &request).unwrap();
    w.settle().unwrap();

    assert_eq!(w.state().at_risk, usdc(100));
    refused(w.bet_buy(&owner, &market, YES, 1), BrakeError::OverLimit);
}

#[test]
fn buy_sell_and_claim_wait_for_a_pending_perps_request() {
    let (mut w, owner) = world();
    let decided = market(&mut w);
    let open = w.open_market(w.now + 2 * HOUR, 5_000);
    w.bet_buy(&owner, &decided, YES, usdc(20)).unwrap();
    let tokens = staked(&mut w, &owner, &open, usdc(20));
    w.resolve(&decided, YES);

    let request = w.open(&owner, Side::Long, usdc(100), usdc(20)).unwrap();
    refused(w.bet_buy(&owner, &open, YES, usdc(10)), BrakeError::RequestPending);
    refused(w.bet_sell(&owner, &open, YES, tokens), BrakeError::RequestPending);
    refused(w.bet_claim(&owner, &decided), BrakeError::RequestPending);
    assert_eq!(w.state().at_risk, usdc(60));

    w.execute_open(Side::Long, &request).unwrap();
    w.settle().unwrap();
    w.bet_sell(&owner, &open, YES, tokens).unwrap();
    w.bet_claim(&owner, &decided).unwrap();
    assert_eq!(w.state().at_risk, usdc(20));
}

#[test]
fn stranger_and_trader_cannot_bet_or_take_sol() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let tokens = staked(&mut w, &owner, &market, usdc(20));
    let stranger = w.wallet(0);
    let trader = w.wallet(0);
    w.set_trader(&owner, trader.pubkey()).unwrap();

    for signer in [&stranger, &trader] {
        refused(w.bet_buy(signer, &market, YES, usdc(10)), BrakeError::NotAuthorised);
        refused(w.bet_sell(signer, &market, YES, tokens), BrakeError::NotAuthorised);
        refused(w.bet_claim(signer, &market), BrakeError::NotAuthorised);
        refused(w.bet_write_off(signer, &market), BrakeError::NotAuthorised);
        refused(w.withdraw_sol(signer, 1), BrakeError::NotAuthorised);
    }
    assert_eq!(w.vault_balance(), usdc(280));
    assert_eq!(w.held(&market), (tokens, 0));
    assert_eq!(w.state().at_risk, usdc(20));
    assert_eq!(w.lamports(&w.authority), RENT_FLOAT);
}

#[test]
fn write_off_waits_for_the_end_of_trading_and_a_later_claim_only_pays() {
    for resolved_first in [false, true] {
        let (mut w, owner) = world();
        let market = market(&mut w);
        let tokens = staked(&mut w, &owner, &market, usdc(40));

        refused(w.bet_write_off(&owner, &market), BrakeError::MarketStillOpen);
        w.advance(market.end - w.now - 1);
        refused(w.bet_write_off(&owner, &market), BrakeError::MarketStillOpen);
        w.advance(1);
        if resolved_first {
            w.resolve(&market, YES);
        } else {
            // with no outcome named the market takes neither a sell nor a claim
            refused_by_market(w.bet_sell(&owner, &market, YES, tokens), MARKET_EXPIRED);
            refused_by_market(w.bet_claim(&owner, &market), MARKET_UNRESOLVED);
        }

        w.bet_write_off(&owner, &market).unwrap();
        let vault = w.state();
        assert_eq!(vault.lost(), usdc(40));
        assert_eq!(vault.at_risk, 0);
        assert_eq!(vault.bets[0], Bet::default());
        refused(w.bet_write_off(&owner, &market), BrakeError::NoPosition);

        if !resolved_first {
            w.resolve(&market, YES);
        }
        w.bet_claim(&owner, &market).unwrap();
        assert_eq!(w.vault_balance(), usdc(260) + tokens);
        let vault = w.state();
        assert_eq!(vault.lost(), usdc(40));
        assert_eq!(vault.room(), usdc(60));
    }
}

#[test]
fn market_in_another_mint_cannot_be_used() {
    let (mut w, owner) = world();
    let mint = w.other_mint();
    let market = w.open_market_in(mint, w.now + HOUR, 5_000);

    refused_by_market(w.bet_buy(&owner, &market, YES, usdc(40)), WRONG_COLLATERAL);
    assert_eq!(w.vault_balance(), usdc(300));
    assert_eq!(w.state().at_risk, 0);
}

#[test]
fn fifth_market_is_refused_until_a_slot_comes_free() {
    let (mut w, owner) = world();
    let markets: Vec<Market> = (0..=MAX_BETS).map(|_| market(&mut w)).collect();
    let mut tokens = 0;
    for market in &markets[..MAX_BETS] {
        tokens = staked(&mut w, &owner, market, usdc(10));
    }

    refused(w.bet_buy(&owner, &markets[MAX_BETS], YES, usdc(10)), BrakeError::NoFreeSlot);
    // more on a market already held needs no slot
    w.bet_buy(&owner, &markets[0], NO, usdc(10)).unwrap();

    w.bet_sell(&owner, &markets[MAX_BETS - 1], YES, tokens).unwrap();
    let bought = staked(&mut w, &owner, &markets[MAX_BETS], usdc(10));
    let vault = w.state();
    assert_eq!(
        vault.bets[MAX_BETS - 1],
        Bet { market: markets[MAX_BETS].address, cost: usdc(10), yes: bought, no: 0 }
    );
    assert_eq!(vault.at_risk, usdc(50));
}

#[test]
fn owner_can_take_sol_above_the_float_and_all_of_it_once_nothing_is_open() {
    let (mut w, owner) = world();
    let market = market(&mut w);
    let surplus = 1_000_000;
    w.svm.airdrop(&w.authority, surplus).unwrap();
    let tokens = staked(&mut w, &owner, &market, usdc(20));

    refused(w.withdraw_sol(&owner, surplus + 1), BrakeError::RentFloat);
    let funds = w.lamports(&owner.pubkey());
    w.withdraw_sol(&owner, surplus).unwrap();
    assert_eq!(w.lamports(&w.authority), RENT_FLOAT);
    assert_eq!(w.lamports(&owner.pubkey()), funds + surplus - FEE);
    refused(w.withdraw_sol(&owner, 1), BrakeError::RentFloat);

    w.bet_sell(&owner, &market, YES, tokens).unwrap();
    refused(w.withdraw_sol(&owner, RENT_FLOAT + 1), BrakeError::RentFloat);
    // all of it or enough to keep the account alive, never dust
    refused(w.withdraw_sol(&owner, RENT_FLOAT - 1), BrakeError::RentFloat);
    let funds = w.lamports(&owner.pubkey());
    w.withdraw_sol(&owner, RENT_FLOAT).unwrap();
    assert_eq!(w.lamports(&w.authority), 0);
    assert_eq!(w.lamports(&owner.pubkey()), funds + RENT_FLOAT - FEE);
}

#[test]
fn float_stays_while_a_perps_request_waits_or_a_position_is_open() {
    let (mut w, owner) = world();
    w.svm.airdrop(&w.authority, RENT_FLOAT).unwrap();

    let request = w.open(&owner, Side::Long, usdc(100), usdc(20)).unwrap();
    refused(w.withdraw_sol(&owner, 1), BrakeError::RequestPending);
    w.execute_open(Side::Long, &request).unwrap();
    w.settle().unwrap();

    let spare = w.lamports(&w.authority) - RENT_FLOAT;
    assert!(spare > 0);
    refused(w.withdraw_sol(&owner, spare + 1), BrakeError::RentFloat);
    w.withdraw_sol(&owner, spare).unwrap();
    assert_eq!(w.lamports(&w.authority), RENT_FLOAT);
}

#[test]
fn bet_through_the_vault_fits_well_inside_one_transaction() {
    let (mut w, owner) = world();
    let market = market(&mut w);

    // a transaction may ask for 1.4 million units; the first buy also opens both outcome accounts
    let tokens = staked(&mut w, &owner, &market, usdc(40));
    assert!(w.units < 700_000, "{}", w.units);
    w.bet_sell(&owner, &market, YES, tokens / 2).unwrap();
    assert!(w.units < 700_000, "{}", w.units);
    w.resolve(&market, YES);
    w.bet_claim(&owner, &market).unwrap();
    assert!(w.units < 100_000, "{}", w.units);
}
