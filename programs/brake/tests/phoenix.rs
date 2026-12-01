//! The Phoenix leg against the deployed Phoenix binaries. The exchange itself is a local one,
//! built as `common/phoenix.rs` describes; what is tested here is what those binaries do with an
//! account only this program can sign for, and what the program books of it.

mod common;

use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::instruction::{AccountMeta, Instruction},
        InstructionData, ToAccountMetas,
    },
    brake::{constants::*, error::BrakeError, instructions::PhoenixOrderArgs, phoenix, state::*},
    common::{phoenix::*, *},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

const LIMIT: u64 = 300_000_000;

/// Ten SOL bought at the maker's 150.50 costs this, and the taker fee on it.
const TEN_SOL: i64 = 1_505_000_000;
const OPEN_FEE: u64 = 526_750;
/// What 300 is down to once ten SOL have been bought at 150.50 and sold at 149.50.
const AFTER_ROUND_TRIP: u64 = 288_950_000;
/// What a day of funding comes to on ten SOL with the perp price 2% off spot.
const DAY_OF_FUNDING: i64 = 11_500_000;

fn world() -> (World, Keypair) {
    World::with_phoenix(rules(LIMIT, 20), usdc(1_000))
}

/// A vault with 300 in Phoenix and ten SOL long.
fn long() -> (World, Keypair) {
    let (mut w, owner) = world();
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 1_000, 151.0).unwrap();
    (w, owner)
}

fn second_key(w: &mut World, owner: &Keypair, share_bps: u16) -> Keypair {
    let trader = w.wallet(0);
    w.set_trader(owner, trader.pubkey()).unwrap();
    if share_bps > 0 {
        w.set_share(owner, share_bps).unwrap();
    }
    trader
}

fn key_at(data: &[u8], at: usize) -> Pubkey {
    Pubkey::new_from_array(data[at..at + 32].try_into().unwrap())
}

#[test]
fn ember_keeps_its_state_where_the_program_expects_it() {
    let derived = |seed: &[u8]| Pubkey::find_program_address(&[phoenix::ID.as_ref(), seed], &phoenix::EMBER).0;
    assert_eq!(derived(b"state"), phoenix::EMBER_STATE);
    assert_eq!(derived(b"vault"), phoenix::EMBER_VAULT);
    let w = World::with_exchange();
    assert!(w.exists(&phoenix::EMBER_STATE) && w.exists(&phoenix::EMBER_VAULT));
}

#[test]
fn registering_leaves_an_account_only_the_program_can_use_and_only_phoenix_can_switch_on() {
    let mut w = World::with_exchange();
    let owner = w.wallet(usdc(1_000));
    w.open_vault(&owner, rules(LIMIT, 20)).unwrap();
    w.deposit(&owner, usdc(1_000)).unwrap();
    // a vault with no account names none, which is also the address of the system program
    let accounts = brake::accounts::PhoenixSync { vault: w.vault, authority: w.authority, trader: SYSTEM };
    let data = brake::instruction::PhoenixSync {}.data();
    let sync = Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None));
    refused(w.send(&[sync], &owner, &[]), BrakeError::NoPhoenixAccount);

    w.phoenix_register(&owner).unwrap();
    let trader = w.trader();
    let data = w.account_data(&trader);
    assert_eq!(w.svm.get_account(&trader).unwrap().owner, phoenix::ID);
    assert_eq!(key_at(&data, 56), w.authority, "authority");
    assert_eq!(key_at(&data, 120), w.authority, "position authority");
    assert_eq!(key_at(&data, 156), owner.pubkey(), "who paid the rent");
    assert_eq!(w.trader_flags(), FROZEN);
    let vault = w.state();
    assert_eq!((vault.phoenix.trader, vault.phoenix.token), (trader, w.phoenix_token()));

    // registered is not activated, and the program says so before Phoenix does
    refused(w.phoenix_deposit(&owner, usdc(100)), BrakeError::PhoenixFrozen);

    // only the key Phoenix gave the permission to can activate: not a stranger with that
    // permission account, and not a stranger with a permission account of his own
    let stranger = w.stranger();
    let (_, permission) = w.onboarder();
    let borrowed = w.activation(&trader, &stranger.pubkey(), &permission);
    let refusal = w.send(&[borrowed], &stranger, &[]).unwrap_err();
    assert!(refusal.contains("IncorrectAuthority"), "{refusal}");
    let own = Pubkey::find_program_address(
        &[b"permission", stranger.pubkey().as_ref(), stranger.pubkey().as_ref()],
        &phoenix::ID,
    )
    .0;
    let homemade = w.activation(&trader, &stranger.pubkey(), &own);
    assert!(w.send(&[homemade], &stranger, &[]).is_err());
    assert_eq!(w.trader_flags(), FROZEN);

    w.activate(&trader).unwrap();
    assert_eq!(w.trader_flags(), ACTIVE);
    w.phoenix_deposit(&owner, usdc(100)).unwrap();
    assert_eq!(w.collateral(), 100_000_000);

    // and the account cannot be swapped for another while the vault has money in it
    refused(w.phoenix_register(&owner), BrakeError::PhoenixInUse);
}

#[test]
fn an_account_a_stranger_registered_first_is_taken_only_if_the_authority_alone_controls_it() {
    let mut w = World::with_exchange();
    let owner = w.wallet(usdc(1_000));
    w.open_vault(&owner, rules(LIMIT, 20)).unwrap();
    w.deposit(&owner, usdc(1_000)).unwrap();
    let stranger = w.stranger();
    w.register_from_outside(&stranger, 64).unwrap();
    let trader = w.trader();
    let data = w.account_data(&trader);
    assert_eq!(key_at(&data, 156), stranger.pubkey(), "the stranger paid");
    assert_eq!(u32::from_le_bytes(data[112..116].try_into().unwrap()), 64, "and chose its size");

    // somebody else's account, whatever its state, is not this vault's
    let (_, other) = w.exchange().actor("taker0");
    let mut ix = w.phoenix_register_ix(&owner.pubkey());
    ix.accounts.iter_mut().filter(|a| a.pubkey == trader).for_each(|a| a.pubkey = other);
    refused(w.send(&[World::units(400_000), ix], &owner, &[]), BrakeError::WrongAccount);

    // Phoenix would let nobody but the authority hand the trading key to someone else, so the
    // test writes it in: an account another key could trade is refused
    w.overwrite(&trader, 120, owner.pubkey().as_ref());
    refused(w.phoenix_register(&owner), BrakeError::InvalidPhoenixAccount);
    let authority = w.authority;
    w.overwrite(&trader, 120, authority.as_ref());

    // a stranger can push collateral into it before the vault has anything to do with it
    w.activate(&trader).unwrap();
    w.transfer_collateral("taker0", &trader, usdc(50)).unwrap();

    w.phoenix_register(&owner).unwrap();
    let vault = w.state();
    assert_eq!(vault.phoenix.trader, trader);
    assert_eq!((vault.phoenix.book, vault.phoenix.reserved, vault.at_risk), (0, 0, 0));

    // what was there before is nobody's proceeds: it comes out as plain balance
    w.phoenix_withdraw(&owner, usdc(50)).unwrap();
    let vault = w.state();
    assert_eq!(w.vault_balance(), usdc(1_050));
    assert_eq!((vault.funded.banked, vault.at_risk, vault.lost()), (0, 0, 0));
}

#[test]
fn money_moved_in_is_at_risk_at_once_and_never_past_the_limit() {
    let (mut w, owner) = world();
    w.phoenix_deposit(&owner, usdc(200)).unwrap();
    assert_eq!(w.collateral(), 200_000_000);
    assert_eq!(w.vault_balance(), usdc(800));
    assert_eq!(w.balance(&w.phoenix_token()), 0, "nothing is left wrapped on the way");
    let vault = w.state();
    assert_eq!((vault.phoenix.book, vault.phoenix.reserved), (usdc(200), usdc(200)));
    assert_eq!((vault.at_risk, vault.room(), vault.funded.banked), (usdc(200), usdc(100), -200_000_000));

    refused(w.phoenix_deposit(&owner, usdc(100) + 1), BrakeError::OverLimit);
    w.phoenix_deposit(&owner, usdc(100)).unwrap();
    assert_eq!(w.state().room(), 0);
    refused(w.phoenix_deposit(&owner, 1), BrakeError::OverLimit);
}

#[test]
fn an_order_fills_in_the_same_transaction_and_is_booked_to_the_unit() {
    let (w, _owner) = long();
    let held = w.position_at_phoenix(SOL).expect("no position");
    assert_eq!((held.base, held.quote), (1_000, -TEN_SOL));
    assert_eq!(w.collateral() as u64, LIMIT - OPEN_FEE);

    let vault = w.state();
    assert_eq!(vault.phoenix.positions[0], held);
    assert_eq!(vault.phoenix.book, LIMIT - OPEN_FEE);
    // the fee is gone, so it is lost; the rest is still at risk
    assert_eq!((vault.lost(), vault.at_risk, vault.phoenix.reserved), (OPEN_FEE, LIMIT - OPEN_FEE, LIMIT - OPEN_FEE));
}

#[test]
fn an_order_over_the_leverage_cap_is_undone_byte_for_byte() {
    let (mut w, owner) = World::with_phoenix(rules(LIMIT, 2), usdc(1_000));
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    let (orderbook, spline) = w.exchange().book("SOL");
    let watched = [
        w.trader(),
        orderbook,
        spline,
        w.exchange().address("perpAssetMap"),
        phoenix::GLOBAL_CONFIG,
        w.vault,
        w.token,
    ];
    let before: Vec<Vec<u8>> = watched.iter().map(|a| w.account_data(a)).collect();

    // ten SOL on 300 is five times
    refused(w.phoenix_buy(&owner, 1_000, 151.0), BrakeError::OverLeverage);
    let after: Vec<Vec<u8>> = watched.iter().map(|a| w.account_data(a)).collect();
    assert!(before == after, "a refused order left something behind");

    // the cap is entry cost over the book: 3.99 SOL costs 600.495 against twice 299.79
    refused(w.phoenix_buy(&owner, 399, 151.0), BrakeError::OverLeverage);
    w.phoenix_buy(&owner, 398, 151.0).unwrap();
    let vault = w.state();
    assert_eq!(vault.phoenix.positions[0].quote, -598_990_000);
    assert!(598_990_000 <= 2 * vault.phoenix.book);
}

#[test]
fn closing_at_a_loss_books_it_and_what_comes_home_is_counted() {
    let (mut w, owner) = long();
    w.phoenix_reduce(&owner, true, 1_000, 149.0).unwrap();
    assert!(w.position_at_phoenix(SOL).is_none());
    assert_eq!(w.collateral() as u64, AFTER_ROUND_TRIP);
    let vault = w.state();
    assert_eq!((vault.lost(), vault.at_risk), (LIMIT - AFTER_ROUND_TRIP, AFTER_ROUND_TRIP));
    assert!(!vault.locked(w.now), "a loss by one's own close does not lock");

    w.phoenix_withdraw(&owner, AFTER_ROUND_TRIP).unwrap();
    let vault = w.state();
    assert_eq!(w.vault_balance(), usdc(700) + AFTER_ROUND_TRIP);
    assert_eq!((w.collateral(), vault.at_risk, vault.phoenix.book), (0, 0, 0));
    assert_eq!(vault.lost(), LIMIT - AFTER_ROUND_TRIP);
    assert_eq!(vault.funded.banked, AFTER_ROUND_TRIP as i64 - LIMIT as i64);
}

#[test]
fn winnings_do_not_raise_the_ceiling_and_must_come_home_before_more_is_risked() {
    let (mut w, owner) = long();
    w.move_sol(160.0);
    w.phoenix_reduce(&owner, true, 1_000, 159.0).unwrap();
    let vault = w.state();
    let won = vault.phoenix.book - vault.phoenix.reserved;
    assert!(won > usdc(90), "ten SOL up 9.40 each, less fees: {won}");
    assert_eq!(vault.phoenix.book, w.collateral() as u64);
    // nothing was lost but the fee on the way in, and nothing more is at risk than was put in
    assert_eq!((vault.lost(), vault.at_risk, vault.room()), (OPEN_FEE, LIMIT - OPEN_FEE, 0));

    // the winnings sit in Phoenix as margin. Nothing new may ride on them.
    let account = w.account_data(&w.trader());
    refused(w.phoenix_buy(&owner, 100, 161.0), BrakeError::PhoenixExcess);
    assert!(account == w.account_data(&w.trader()), "the refused order was not undone");
    refused(w.phoenix_deposit(&owner, 1), BrakeError::OverLimit);

    // brought home they are plain money in the vault, and the room is what it was
    w.phoenix_withdraw(&owner, won).unwrap();
    assert_eq!(w.vault_balance(), usdc(700) + won);
    w.phoenix_buy(&owner, 100, 161.0).unwrap();
    let vault = w.state();
    assert!(vault.lost() + vault.at_risk <= LIMIT);
    assert_eq!(vault.phoenix.reserved, vault.phoenix.book, "all of it is counted once more is risked");
}

#[test]
fn a_liquidation_by_anyone_is_found_by_the_next_order_which_locks_and_does_not_trade() {
    let (mut w, owner) = world();
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 2_000, 151.0).unwrap();
    let liquidator = w.stranger();
    assert!(!w.exists(&phoenix::trader_address(&liquidator.pubkey())), "the liquidator holds nothing at Phoenix");
    refused_by_phoenix(w.liquidate_at_phoenix(&liquidator, 2_000, 100.0), NOT_LIQUIDATABLE);

    w.move_sol(137.0);
    let books = w.account_data(&w.vault);
    w.liquidate_at_phoenix(&liquidator, 2_000, 130.0).unwrap();
    assert!(w.position_at_phoenix(SOL).is_none());
    assert_eq!(w.trader_flags(), ACTIVE, "nothing in the account says what happened");
    let left = w.collateral() as u64;
    assert_eq!(left, 25_988_200);
    assert!(books == w.account_data(&w.vault), "the program was not called");

    // the next order finds it, saves the lock and trades nothing
    w.phoenix_buy(&owner, 100, 138.0).unwrap();
    assert!(w.position_at_phoenix(SOL).is_none());
    let vault = w.state();
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
    assert_eq!((vault.lost(), vault.phoenix.book, vault.phoenix.reserved), (LIMIT, 0, 0));
    // what is left in the account could be lost again as margin, so it stays counted
    assert_eq!((vault.phoenix.held, vault.at_risk), (left, left));

    refused(w.phoenix_buy(&owner, 100, 138.0), BrakeError::Locked);
    refused(w.phoenix_deposit(&owner, 1), BrakeError::Locked);
    // nor can the account be registered afresh to drop what is held
    refused(w.phoenix_register(&owner), BrakeError::PhoenixInUse);

    // the way out is open, and what comes back from a written-off account is not proceeds
    w.phoenix_withdraw(&owner, left).unwrap();
    let vault = w.state();
    assert_eq!(w.vault_balance(), usdc(700) + left);
    assert_eq!((vault.lost(), vault.at_risk, vault.phoenix.held), (LIMIT, 0, 0));
    assert_eq!(vault.funded.banked, -(LIMIT as i64));
}

#[test]
fn anyone_can_sync_and_a_second_sync_does_not_lock_again() {
    let (mut w, owner) = world();
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 2_000, 151.0).unwrap();
    let liquidator = w.stranger();
    w.move_sol(137.0);
    w.liquidate_at_phoenix(&liquidator, 2_000, 130.0).unwrap();

    w.phoenix_sync().unwrap();
    let vault = w.state();
    assert_eq!((vault.lost(), vault.locked_until), (LIMIT, w.now + WIPEOUT_LOCK));
    w.advance(3_600);
    w.phoenix_sync().unwrap();
    assert_eq!(w.state().locked_until, vault.locked_until);
    assert_eq!(w.state().lost(), LIMIT);
}

fn jupiter_long(w: &mut World, owner: &Keypair, size: u64, collateral: u64) {
    let request = w.open(owner, Side::Long, size, collateral).unwrap();
    w.execute_open(Side::Long, &request).unwrap();
    w.settle().unwrap();
}

#[test]
fn a_phoenix_liquidation_locks_the_other_venues_before_they_take_anything() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + 30 * DAY, 5_000);
    w.phoenix_deposit(&owner, usdc(200)).unwrap();
    w.phoenix_buy(&owner, 1_300, 151.0).unwrap();
    let liquidator = w.stranger();
    w.move_sol(137.0);
    w.liquidate_at_phoenix(&liquidator, 1_300, 130.0).unwrap();

    // a Jupiter open is shown the Phoenix account, finds the liquidation and asks for nothing
    w.open(&owner, Side::Long, usdc(100), usdc(20)).unwrap();
    let vault = w.state();
    assert_eq!((vault.pending.kind, vault.locked_until), (PENDING_NONE, w.now + WIPEOUT_LOCK));
    refused(w.open(&owner, Side::Long, usdc(100), usdc(20)), BrakeError::Locked);
    refused(w.bet_buy(&owner, &market, true, usdc(10)), BrakeError::Locked);
}

#[test]
fn a_bet_finds_a_phoenix_liquidation_too_and_a_jupiter_one_locks_phoenix() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + 30 * DAY, 5_000);
    w.phoenix_deposit(&owner, usdc(100)).unwrap();
    w.phoenix_buy(&owner, 650, 151.0).unwrap();
    let liquidator = w.stranger();
    w.move_sol(137.0);
    w.liquidate_at_phoenix(&liquidator, 650, 130.0).unwrap();

    w.bet_buy(&owner, &market, true, usdc(10)).unwrap();
    assert_eq!(w.held(&market), (0, 0), "the bet was not placed");
    assert_eq!(w.state().locked_until, w.now + WIPEOUT_LOCK);

    // the other way round: once the lock has run out, a Jupiter liquidation is found by a
    // Phoenix deposit, which saves the lock and moves nothing
    w.advance(WIPEOUT_LOCK + 1);
    w.move_sol(150.0);
    jupiter_long(&mut w, &owner, usdc(290), usdc(15));
    w.set_sol_price(w.sol_price() * 92 / 100);
    w.liquidate(Side::Long).unwrap();
    let left = w.vault_balance();
    w.phoenix_deposit(&owner, usdc(50)).unwrap();
    assert_eq!(w.vault_balance(), left);
    assert_eq!(w.state().locked_until, w.now + WIPEOUT_LOCK);
    refused(w.phoenix_deposit(&owner, usdc(50)), BrakeError::Locked);
}

#[test]
fn one_limit_covers_a_bet_a_jupiter_position_and_phoenix() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + 30 * DAY, 5_000);
    w.bet_buy(&owner, &market, true, usdc(100)).unwrap();
    jupiter_long(&mut w, &owner, usdc(500), usdc(100));
    w.phoenix_deposit(&owner, usdc(100)).unwrap();
    let vault = w.state();
    assert_eq!((vault.at_risk, vault.room()), (LIMIT, 0));

    refused(w.phoenix_deposit(&owner, 1), BrakeError::OverLimit);
    refused(w.bet_buy(&owner, &market, true, 1), BrakeError::OverLimit);
    refused(w.open(&owner, Side::Long, usdc(10), usdc(1)), BrakeError::OverLimit);

    // room freed on one venue is room on another
    w.phoenix_withdraw(&owner, usdc(40)).unwrap();
    w.bet_buy(&owner, &market, true, usdc(40)).unwrap();
    assert_eq!(w.state().room(), 0);
}

#[test]
fn phoenix_waits_for_a_jupiter_request_and_money_coming_home_does_not_pass_for_its_proceeds() {
    let (mut w, owner) = world();
    jupiter_long(&mut w, &owner, usdc(100), usdc(20));
    w.phoenix_deposit(&owner, usdc(100)).unwrap();
    w.phoenix_buy(&owner, 300, 151.0).unwrap();

    let request = w.close(&owner, Side::Long).unwrap();
    refused(w.phoenix_deposit(&owner, usdc(10)), BrakeError::RequestPending);
    refused(w.phoenix_buy(&owner, 100, 151.0), BrakeError::RequestPending);

    // ways out do not wait. The 50 coming home lands in the same token account the close pays
    // into, and must not be read as what the close paid.
    let before = w.vault_balance();
    w.phoenix_reduce(&owner, true, 100, 149.0).unwrap();
    w.phoenix_withdraw(&owner, usdc(50)).unwrap();
    w.execute_close(Side::Long, &request).unwrap();
    let paid = w.vault_balance() - before - usdc(50);
    let phoenix_lost = w.state().lost();
    w.settle().unwrap();
    assert!(paid < usdc(20));
    assert_eq!(w.state().lost() - phoenix_lost, usdc(20) - paid, "the close was booked for what it alone paid");
}

#[test]
fn collateral_a_stranger_transfers_in_is_never_counted_and_hides_no_loss() {
    let (mut w, owner) = long();
    w.phoenix_reduce(&owner, true, 1_000, 149.0).unwrap();
    let lost = LIMIT - AFTER_ROUND_TRIP;

    // exactly what was lost comes in from another trader's account
    let (_, stranger) = w.exchange().actor("taker0");
    let theirs = w.collateral_of(&stranger);
    w.transfer_collateral("taker0", &w.trader(), lost).unwrap();
    assert_eq!(w.collateral() as u64, LIMIT);
    assert_eq!(w.collateral_of(&stranger), theirs - lost as i64);

    w.phoenix_sync().unwrap();
    let vault = w.state();
    assert_eq!((vault.phoenix.book, vault.lost(), vault.at_risk), (AFTER_ROUND_TRIP, lost, AFTER_ROUND_TRIP));

    // all 300 comes out. 288.95 of it is the vault's own coming back; the rest is not proceeds.
    w.phoenix_withdraw(&owner, LIMIT).unwrap();
    let vault = w.state();
    assert_eq!(w.vault_balance(), usdc(1_000));
    assert_eq!((vault.lost(), vault.at_risk, vault.room()), (lost, 0, LIMIT - lost));
    assert_eq!(vault.funded.banked, -(lost as i64));
}

#[test]
fn a_strangers_collateral_backs_no_extra_size() {
    let (mut w, owner) = long();
    w.transfer_collateral("taker0", &w.trader(), usdc(10_000)).unwrap();
    // 40 SOL would be 20.1 times the book. Phoenix, counting the stranger's money, fills it.
    refused(w.phoenix_buy(&owner, 3_000, 151.0), BrakeError::OverLeverage);
    w.phoenix_buy(&owner, 2_900, 151.0).unwrap();
    assert_eq!(w.state().phoenix.book, w.collateral() as u64 - usdc(10_000));
}

#[test]
fn sol_a_stranger_syncs_in_is_ignored_by_the_books_and_backs_nothing() {
    let (mut w, owner) = long();
    w.enable_sol_collateral();
    let stranger = w.stranger();
    let before = w.state();
    w.sync_sol_in(&stranger, 2_000_000_000).unwrap();

    let entries = w.entries();
    assert_eq!(entries.len(), 2);
    assert_eq!(u64::from_le_bytes(entries[1][..8].try_into().unwrap()), 0xFFFF_0000, "an entry that is no position");
    assert_eq!(u64::from_le_bytes(entries[1][8..16].try_into().unwrap()), 2_000_000_000);
    assert_eq!(w.collateral() as u64, LIMIT - OPEN_FEE, "it is not in the collateral figure");

    w.phoenix_sync().unwrap();
    let vault = w.state();
    assert_eq!((vault.phoenix, vault.at_risk, vault.lost()), (before.phoenix, before.at_risk, before.lost()));

    // Phoenix now sees margin for far more. The cap is still twenty times the book.
    refused(w.phoenix_buy(&owner, 3_000, 151.0), BrakeError::OverLeverage);

    // and the vault's own result is still its own, to the unit
    w.phoenix_reduce(&owner, true, 1_000, 149.0).unwrap();
    assert_eq!(w.state().phoenix.book, AFTER_ROUND_TRIP);
    assert_eq!(w.entries().len(), 1);
}

#[test]
fn a_withdrawal_phoenix_would_queue_is_refused_and_nothing_is_queued() {
    let (mut w, owner) = world();
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    // a budget of 1,000 shared by every trader, of which another uses 900
    w.set_withdraw_budget(usdc(1_000), 1);
    w.actor_withdraws("taker0", usdc(900)).unwrap();

    let queue = w.exchange().address("withdrawQueue");
    let watched = [queue, w.trader(), w.vault, w.token, w.phoenix_token()];
    let before: Vec<Vec<u8>> = watched.iter().map(|a| w.account_data(a)).collect();
    refused(w.phoenix_withdraw(&owner, usdc(200)), BrakeError::WithdrawQueued);
    let after: Vec<Vec<u8>> = watched.iter().map(|a| w.account_data(a)).collect();
    assert!(before == after, "a refused withdrawal left a request behind");

    // what the budget can pay at once still comes
    w.phoenix_withdraw(&owner, usdc(50)).unwrap();
    assert_eq!(w.vault_balance(), usdc(750));
    assert_eq!(w.state().at_risk, usdc(250));
}

#[test]
fn funding_a_stranger_settles_is_booked_whatever_he_adds_on_top() {
    let (mut w, owner) = long();
    let account = w.account_data(&w.trader());
    w.hours_pass(24, 153.0, 150.0);
    assert!(account == w.account_data(&w.trader()), "funding accrues without the account changing");

    // a stranger's transfer settles the vault's funding, and brings far more than it cost
    w.transfer_collateral("taker0", &w.trader(), usdc(50)).unwrap();
    let held = w.position_at_phoenix(SOL).unwrap();
    assert_eq!((held.base, held.quote, held.funding), (1_000, -TEN_SOL, -DAY_OF_FUNDING));
    assert_eq!(w.collateral(), (LIMIT - OPEN_FEE) as i64 + 50_000_000 - DAY_OF_FUNDING);
    let unsynced = w.state();
    assert_eq!(unsynced.lost(), OPEN_FEE);

    w.phoenix_sync().unwrap();
    let vault = w.state();
    let paid = DAY_OF_FUNDING as u64;
    assert_eq!(vault.phoenix.book, LIMIT - OPEN_FEE - paid);
    assert_eq!((vault.lost(), vault.at_risk), (OPEN_FEE + paid, LIMIT - OPEN_FEE - paid));
    assert!(!vault.locked(w.now), "funding is a cost, not a wipeout");
    let _ = owner;
}

#[test]
fn funding_received_is_the_positions_own_gain_whoever_settles_it() {
    let (mut w, owner) = long();
    w.hours_pass(24, 147.0, 150.0);
    w.transfer_collateral("taker0", &w.trader(), 1).unwrap();
    assert_eq!(w.position_at_phoenix(SOL).unwrap().funding, DAY_OF_FUNDING);

    w.phoenix_sync().unwrap();
    let vault = w.state();
    let got = DAY_OF_FUNDING as u64;
    assert_eq!(vault.phoenix.book, LIMIT - OPEN_FEE + got);
    assert_eq!(w.collateral() as u64, vault.phoenix.book + 1);
    // it is a gain: nothing more is at risk and nothing less is lost
    assert_eq!((vault.lost(), vault.at_risk), (OPEN_FEE, LIMIT - OPEN_FEE));
    let _ = owner;
}

#[test]
fn funding_settled_inside_the_programs_own_call_is_booked_with_it() {
    let (mut w, owner) = long();
    w.hours_pass(24, 153.0, 150.0);
    w.move_sol(150.0);
    w.phoenix_reduce(&owner, true, 1_000, 149.0).unwrap();
    let vault = w.state();
    assert_eq!(vault.phoenix.book, w.collateral() as u64);
    assert!(vault.lost() > OPEN_FEE + DAY_OF_FUNDING as u64, "the day's funding is in the loss: {}", vault.lost());
    assert_eq!(vault.lost() + vault.at_risk, LIMIT);
}

#[test]
fn a_reduce_only_order_cannot_grow_or_turn_a_position_and_is_never_held_back() {
    let (mut w, owner) = long();
    // Phoenix itself refuses a reduce-only order on the wrong side, and one that cannot fill
    // at its smallest size without turning the position over
    assert!(w.phoenix_reduce(&owner, false, 500, 151.0).is_err());
    assert!(w.phoenix_reduce(&owner, true, 1_500, 149.0).is_err());
    assert_eq!(w.position_at_phoenix(SOL).unwrap().base, 1_000);

    // asked for more than is held with no smallest size, it closes what is held and stops
    let args = PhoenixOrderArgs {
        sell: true,
        base_lots: 1_500,
        min_base_lots: 0,
        price_limit: w.exchange().ticks("SOL", 149.0),
        reduce_only: true,
    };
    let lock = w.now + 2 * DAY;
    w.pause(&owner, lock).unwrap();
    refused(w.phoenix_buy(&owner, 100, 151.0), BrakeError::Locked);
    let ix = w.phoenix_order_ix(&owner.pubkey(), "SOL", args);
    w.send(&[World::units(600_000), ix], &owner, &[]).unwrap();
    assert!(w.position_at_phoenix(SOL).is_none());
    w.phoenix_withdraw(&owner, AFTER_ROUND_TRIP).unwrap();
    assert_eq!(w.state().at_risk, 0);
}

#[test]
fn the_second_key_trades_and_moves_money_within_phoenix_and_does_nothing_else() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + 30 * DAY, 5_000);
    let trader = second_key(&mut w, &owner, 0);

    w.phoenix_deposit(&trader, usdc(200)).unwrap();
    w.phoenix_buy(&trader, 1_000, 151.0).unwrap();
    w.phoenix_reduce(&trader, true, 1_000, 149.0).unwrap();
    w.phoenix_withdraw(&trader, usdc(50)).unwrap();
    assert_eq!(w.vault_balance(), usdc(850), "what it brings back goes to the vault");
    assert_eq!(w.wallet_balance(&trader.pubkey()), 0);

    refused(w.withdraw(&trader, usdc(1)), BrakeError::NotAuthorised);
    refused(w.withdraw_sol(&trader, 1), BrakeError::NotAuthorised);
    refused(w.set_rules(&trader, rules(usdc(1_000), 50)), BrakeError::NotAuthorised);
    refused(w.set_trader(&trader, trader.pubkey()), BrakeError::NotAuthorised);
    refused(w.set_share(&trader, 5_000), BrakeError::NotAuthorised);
    refused(w.pause(&trader, w.now + DAY), BrakeError::NotAuthorised);
    refused(w.phoenix_register(&trader), BrakeError::NotAuthorised);
    refused(w.bet_buy(&trader, &market, true, usdc(1)), BrakeError::NotAuthorised);
    refused(w.claim_share(&trader), BrakeError::ZeroAmount);

    // a key that is neither gets nowhere
    let stranger = w.wallet(0);
    refused(w.phoenix_deposit(&stranger, usdc(1)), BrakeError::NotAuthorised);
    refused(w.phoenix_buy(&stranger, 1, 151.0), BrakeError::NotAuthorised);
    refused(w.phoenix_reduce(&stranger, true, 1, 149.0), BrakeError::NotAuthorised);
    refused(w.phoenix_withdraw(&stranger, usdc(1)), BrakeError::NotAuthorised);
    refused(w.claim_share(&stranger), BrakeError::NotAuthorised);

    // and at Phoenix neither the owner's wallet nor the second key is anybody
    let (orderbook, spline) = w.exchange().book("SOL");
    for key in [&owner, &trader] {
        // a market buy of one lot sent straight to Phoenix, signed in the authority's place
        let data = [&tag("place_market_order")[..], &[2, 0, 0], &1u64.to_le_bytes(), &[0; 38]].concat();
        let accounts = [
            vec![
                AccountMeta::new_readonly(phoenix::ID, false),
                AccountMeta::new_readonly(phoenix::LOG_AUTHORITY, false),
                AccountMeta::new(phoenix::GLOBAL_CONFIG, false),
                AccountMeta::new_readonly(key.pubkey(), true),
                AccountMeta::new(w.trader(), false),
                AccountMeta::new(w.exchange().address("perpAssetMap"), false),
            ],
            w.exchange().lists().into_iter().map(|a| AccountMeta::new(a, false)).collect(),
            vec![AccountMeta::new(orderbook, false), AccountMeta::new(spline, false)],
        ]
        .concat();
        let ix = Instruction::new_with_bytes(phoenix::ID, &data, accounts);
        let refusal = w.send(&[World::units(600_000), ix], key, &[]).unwrap_err();
        assert!(refusal.contains("IncorrectAuthority"), "{refusal}");
    }
}

#[test]
fn money_leaving_phoenix_can_only_arrive_in_the_vaults_own_account() {
    let (mut w, owner) = world();
    let trader = second_key(&mut w, &owner, 0);
    w.phoenix_deposit(&trader, usdc(200)).unwrap();
    let mint = w.exchange().collateral_mint();

    // the second key names its own accounts for the wrapped token and for the token itself
    let create = spl_associated_token_account_interface::instruction::create_associated_token_account_idempotent(
        &trader.pubkey(),
        &trader.pubkey(),
        &mint,
        &TOKEN,
    );
    w.send(&[create], &trader, &[]).unwrap();
    let swaps = [
        (w.phoenix_token(), token_account(&trader.pubkey(), &mint)),
        (w.token, token_account(&trader.pubkey(), &World::usdc_mint())),
    ];
    for (real, own) in swaps {
        let mut ix = w.phoenix_withdraw_ix(&trader.pubkey(), usdc(100));
        ix.accounts.iter_mut().filter(|a| a.pubkey == real).for_each(|a| a.pubkey = own);
        refused(w.send(&[World::units(600_000), ix], &trader, &[]), BrakeError::WrongAccount);
    }
    // nor can Ember's own accounts be swapped for others
    for real in [phoenix::EMBER_STATE, phoenix::EMBER_VAULT] {
        let mut ix = w.phoenix_withdraw_ix(&trader.pubkey(), usdc(100));
        ix.accounts.iter_mut().filter(|a| a.pubkey == real).for_each(|a| a.pubkey = w.token);
        refused_by_a_constraint(w.send(&[World::units(600_000), ix], &trader, &[]), WRONG_ADDRESS);
    }
    assert_eq!(w.collateral(), 200_000_000);
    assert_eq!(w.wallet_balance(&trader.pubkey()), 0);
}

/// Ten SOL bought at 150.50 and sold at 159.90, with everything brought home.
fn banked_win(w: &mut World, key: &Keypair) -> u64 {
    w.phoenix_deposit(key, LIMIT).unwrap();
    w.phoenix_buy(key, 1_000, 151.0).unwrap();
    w.move_sol(160.0);
    w.phoenix_reduce(key, true, 1_000, 159.0).unwrap();
    let all = w.collateral() as u64;
    w.phoenix_withdraw(key, all).unwrap();
    all - LIMIT
}

#[test]
fn a_share_accrues_when_winnings_come_home_and_nobody_can_take_it_from_the_vault() {
    let (mut w, owner) = world();
    let market = w.open_market(w.now + 30 * DAY, 5_000);
    let trader = second_key(&mut w, &owner, 2_000);
    refused(w.open(&trader, Side::Long, usdc(100), usdc(20)), BrakeError::NotAuthorised);

    let won = banked_win(&mut w, &trader);
    let vault = w.state();
    let owed = won / 5;
    assert_eq!((vault.funded.banked, vault.funded.high, vault.funded.owed), (won as i64, won as i64, owed));
    assert_eq!(w.vault_balance(), usdc(1_000) + won);

    // the owner can take out everything but what is owed, by any door
    let free = w.vault_balance() - owed;
    refused(w.withdraw(&owner, free + 1), BrakeError::ShareReserved);
    w.withdraw(&owner, free - usdc(50)).unwrap();
    refused(w.phoenix_deposit(&owner, usdc(50) + 1), BrakeError::ShareReserved);
    refused(w.bet_buy(&owner, &market, true, usdc(50) + 1), BrakeError::ShareReserved);
    refused(w.open(&owner, Side::Long, usdc(200), usdc(50) + 1), BrakeError::ShareReserved);

    // it is paid to an account of the second key and to no other
    refused_by_a_constraint(w.claim_share_to(&owner, token_account(&owner.pubkey(), &World::usdc_mint())), WRONG_TOKEN_OWNER);
    w.claim_share(&owner).unwrap();
    assert_eq!(w.wallet_balance(&trader.pubkey()), owed);
    assert_eq!((w.state().funded.owed, w.vault_balance()), (0, usdc(50)));
    refused(w.claim_share(&trader), BrakeError::ZeroAmount);
}

#[test]
fn a_share_is_earned_only_above_the_most_that_has_come_home() {
    let (mut w, owner) = world();
    let trader = second_key(&mut w, &owner, 2_000);
    let won = banked_win(&mut w, &trader);
    w.claim_share(&trader).unwrap();

    // a deposit by anyone is not a gain
    let stranger = w.wallet(usdc(500));
    w.deposit(&stranger, usdc(500)).unwrap();
    assert_eq!(w.state().funded.owed, 0);

    // 300 goes in again and a round trip loses some of it: nothing is owed on the way down
    w.advance(8 * DAY);
    w.move_sol(150.0);
    w.phoenix_deposit(&trader, LIMIT).unwrap();
    w.phoenix_buy(&trader, 1_000, 151.0).unwrap();
    w.phoenix_reduce(&trader, true, 1_000, 149.0).unwrap();
    let left = w.collateral() as u64;
    w.phoenix_withdraw(&trader, left).unwrap();
    let vault = w.state();
    let down = (LIMIT - left) as i64;
    assert!(down > 0);
    assert_eq!((vault.funded.banked, vault.funded.high, vault.funded.owed), (won as i64 - down, won as i64, 0));

    // while the stake is out, nothing is home: a claim cannot be timed around an open position
    w.advance(8 * DAY);
    w.phoenix_deposit(&trader, usdc(100)).unwrap();
    assert_eq!(w.state().funded.banked, won as i64 - down - 100_000_000);
    w.phoenix_withdraw(&trader, usdc(100)).unwrap();
    assert_eq!(w.state().funded.owed, 0, "back to where it was is not above the mark");
}

#[test]
fn the_share_cannot_be_lowered_nor_the_key_replaced_over_money_still_in_phoenix() {
    let (mut w, owner) = world();
    let trader = second_key(&mut w, &owner, 2_000);
    let other = w.wallet(0);
    w.phoenix_deposit(&trader, LIMIT).unwrap();
    w.phoenix_buy(&trader, 1_000, 151.0).unwrap();
    w.move_sol(160.0);

    // with a winning position open, the funder may raise the share and nothing else
    refused(w.set_share(&owner, 1_999), BrakeError::ShareLocked);
    refused(w.set_share(&owner, 0), BrakeError::ShareLocked);
    refused(w.set_trader(&owner, other.pubkey()), BrakeError::ShareLocked);
    refused(w.set_share(&owner, SHARE_ONE + 1), BrakeError::InvalidShare);
    w.set_share(&owner, 2_500).unwrap();

    // the funder can bring it all home himself, and that is what accrues the share
    w.phoenix_reduce(&owner, true, 1_000, 159.0).unwrap();
    refused(w.set_share(&owner, 0), BrakeError::ShareLocked);
    let all = w.collateral() as u64;
    w.phoenix_withdraw(&owner, all).unwrap();
    let owed = (all - LIMIT) / 4;
    assert_eq!(w.state().funded.owed, owed);

    // now the share can come down, and what has accrued is untouched by it
    w.set_share(&owner, 0).unwrap();
    assert_eq!(w.state().funded.owed, owed);
    // but the key cannot go unpaid
    refused(w.set_trader(&owner, other.pubkey()), BrakeError::ShareOwed);
    w.claim_share(&owner).unwrap();
    w.set_trader(&owner, other.pubkey()).unwrap();
    assert_eq!(w.wallet_balance(&trader.pubkey()), owed);
    assert_eq!(w.state().funded, Funded::default());
    refused(w.phoenix_deposit(&trader, usdc(1)), BrakeError::NotAuthorised);

    // the owner is not his own second key with a share
    w.set_trader(&owner, owner.pubkey()).unwrap();
    refused(w.set_share(&owner, 1), BrakeError::InvalidShare);
}

/// The maker's SOL account, standing for a second account of whoever holds the second key.
fn other_account(w: &mut World) -> i64 {
    // a maker is credited its fills the next time it touches its account, so it quotes afresh
    w.quote_sol(&[(100.0, 1)], &[(200.0, 1)]);
    let (_, maker) = w.exchange().actor("orderbookTrader");
    w.collateral_of(&maker)
}

#[test]
fn a_gain_made_against_ones_own_other_account_costs_more_than_the_share_of_it_pays() {
    let (mut w, owner) = world();
    let trader = second_key(&mut w, &owner, 5_000);
    w.phoenix_deposit(&trader, LIMIT).unwrap();
    let theirs = other_account(&mut w);

    // the other account bids 170 for ten SOL on a book with nothing else in it, the vault
    // sells to it, the other account then offers ten at 150 and the vault buys them back
    w.quote_sol(&[(170.0, 1_000)], &[]);
    w.phoenix_sell(&trader, 1_000, 169.0).unwrap();
    w.quote_sol(&[], &[(150.0, 1_000)]);
    w.phoenix_reduce(&trader, false, 1_000, 151.0).unwrap();
    assert!(w.position_at_phoenix(SOL).is_none());

    let gained = w.collateral() as u64 - LIMIT;
    let cost = (theirs - other_account(&mut w)) as u64;
    w.phoenix_withdraw(&trader, LIMIT + gained).unwrap();
    let owed = w.state().funded.owed;
    println!("wash: the vault gained {gained}, the other account lost {cost}, the share of the gain is {owed}");
    // 200 moved across, and each side paid Phoenix its fee on both legs
    assert!(gained < 200_000_000 && cost > 200_000_000);
    assert_eq!(owed, gained / 2);
    assert!(cost > gained && cost - owed > 100_000_000, "the round trip is a loss to whoever ran it");
}

#[test]
fn a_loss_to_ones_own_other_account_is_a_loss_like_any_other() {
    let (mut w, owner) = world();
    let trader = second_key(&mut w, &owner, 5_000);
    w.phoenix_deposit(&trader, LIMIT).unwrap();
    let theirs = other_account(&mut w);

    // the other way round: the vault buys ten SOL at 170 and sells them back at 150
    w.quote_sol(&[], &[(170.0, 1_000)]);
    w.phoenix_buy(&trader, 1_000, 171.0).unwrap();
    w.quote_sol(&[(150.0, 1_000)], &[]);
    w.phoenix_reduce(&trader, true, 1_000, 149.0).unwrap();

    // this the program cannot tell from a loss to the market. It is booked, and the limit holds.
    let taken = (other_account(&mut w) - theirs) as u64;
    let vault = w.state();
    println!("self-dealing: the vault lost {}, the other account took {taken}", vault.lost());
    assert!(taken < 200_000_000 && vault.lost() > 200_000_000);
    assert_eq!(vault.lost() + vault.at_risk, LIMIT);
    assert_eq!(vault.room(), 0);
    assert_eq!(vault.funded.owed, 0);
}

#[test]
fn an_account_that_can_no_longer_be_read_is_written_off_once_and_takes_no_new_risk() {
    let (mut w, owner) = long();
    let trader = w.trader();
    // only a change on Phoenix's side could bring this about, so the test writes it in
    let tag = w.account_data(&trader)[..8].to_vec();
    w.overwrite(&trader, 0, &[0; 8]);

    w.phoenix_sync().unwrap();
    let vault = w.state();
    assert_eq!((vault.lost(), vault.phoenix.book, vault.locked_until), (LIMIT, 0, w.now + WIPEOUT_LOCK));
    assert_eq!(vault.phoenix.positions[0].base, 1_000, "it is not taken for an empty account");
    assert_eq!(vault.at_risk, LIMIT - OPEN_FEE, "what was there is held until it can be seen to be gone");

    w.advance(WIPEOUT_LOCK + 1);
    w.phoenix_sync().unwrap();
    assert_eq!(w.state().locked_until, vault.locked_until, "a second look does not lock again");
    refused(w.phoenix_deposit(&owner, 1), BrakeError::PhoenixUnreadable);
    refused(w.phoenix_buy(&owner, 1, 151.0), BrakeError::PhoenixUnreadable);

    // readable again, nothing it shows is taken on trust: the worst is assumed of the gap
    w.overwrite(&trader, 0, &tag);
    w.phoenix_sync().unwrap();
    let vault = w.state();
    assert_eq!((vault.phoenix.book, vault.phoenix.held), (0, LIMIT - OPEN_FEE));
    assert_eq!(vault.locked_until, w.now + WIPEOUT_LOCK);
}

#[test]
fn every_phoenix_instruction_fits_one_transaction_with_room_to_spare() {
    // What Phoenix itself uses is far higher on mainnet, where its books and trader lists are
    // full: about 166,000 for a market order by cross-program call against 41,000 here. So the
    // figure that carries over is the program's own share, and the budget is that plus
    // mainnet's figure for the order.
    const MAINNET_ORDER: u64 = 170_000;
    const BUDGET: u64 = 400_000;
    let own = |w: &World| w.units - w.units_of(&phoenix::ID).iter().sum::<u64>() - w.units_of(&phoenix::EMBER).iter().sum::<u64>();

    let mut w = World::with_exchange();
    let owner = w.wallet(usdc(1_000));
    w.open_vault(&owner, rules(LIMIT, 20)).unwrap();
    w.deposit(&owner, usdc(1_000)).unwrap();
    w.phoenix_register(&owner).unwrap();
    println!("compute phoenix_register: {} in all, {} the program's own", w.units, own(&w));
    assert!(w.units < 100_000);
    w.activate(&w.trader()).unwrap();

    // with a Jupiter long, a Jupiter short and a request waiting, an order has the most to read
    jupiter_long(&mut w, &owner, usdc(100), usdc(10));
    let request = w.open(&owner, Side::Short, usdc(100), usdc(10)).unwrap();
    w.execute_open(Side::Short, &request).unwrap();
    w.settle().unwrap();

    w.phoenix_deposit(&owner, usdc(200)).unwrap();
    println!("compute phoenix_deposit: {} in all, {} the program's own", w.units, own(&w));
    assert!(w.units < 150_000);

    w.phoenix_buy(&owner, 1_000, 151.0).unwrap();
    let order = own(&w);
    println!("compute phoenix_order (adds risk, two Jupiter positions watched): {} in all, {order} the program's own", w.units);
    assert!(order + MAINNET_ORDER < BUDGET, "an order would not fit the budget on mainnet");

    w.phoenix_sync().unwrap();
    println!("compute phoenix_sync: {} in all", w.units);
    assert!(w.units < 40_000);

    w.phoenix_reduce(&owner, true, 1_000, 149.0).unwrap();
    let reduce = own(&w);
    println!("compute phoenix_order (reduce only): {} in all, {reduce} the program's own", w.units);
    assert!(reduce + MAINNET_ORDER < BUDGET);

    let all = w.collateral() as u64;
    w.phoenix_withdraw(&owner, all).unwrap();
    println!("compute phoenix_withdraw: {} in all, {} the program's own", w.units, own(&w));
    assert!(w.units < 150_000);
}
