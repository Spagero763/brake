//! Adversarial review of the Phoenix leg and the funded account, against the same Phoenix
//! binaries and the same local exchange as `phoenix.rs`.
//!
//! The first half are findings. Each of those tests was written to pass on the code as reviewed,
//! with assertions that stated the flaw. Each now asserts the fixed behaviour, with the attack
//! kept as it was, and the one limit that was accepted is pinned at its true bound. The second
//! half is what was tried and held, kept so that nobody tries it twice.

mod common;

use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::instruction::{AccountMeta, Instruction},
    },
    brake::{constants::*, error::BrakeError, instructions::PhoenixOrderArgs, phoenix, state::*},
    common::{phoenix::*, *},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

const LIMIT: u64 = 300_000_000;

fn world(leverage: u32) -> (World, Keypair) {
    World::with_phoenix(rules(LIMIT, leverage), usdc(1_000))
}

fn order_ix(w: &World, signer: &Keypair, symbol: &str, sell: bool, lots: u64, limit: f64, reduce_only: bool) -> Instruction {
    let args = PhoenixOrderArgs {
        sell,
        base_lots: lots,
        min_base_lots: lots,
        price_limit: w.exchange().ticks(symbol, limit),
        reduce_only,
    };
    w.phoenix_order_ix(&signer.pubkey(), symbol, args)
}

fn order(w: &mut World, signer: &Keypair, symbol: &str, sell: bool, lots: u64, limit: f64, reduce_only: bool) -> Result<(), String> {
    let ix = order_ix(w, signer, symbol, sell, lots, limit, reduce_only);
    w.send(&[World::units(1_400_000), ix], signer, &[])
}

/// What the open positions cost to enter, as the leverage check adds it up.
fn entered(vault: &Vault) -> u64 {
    vault.phoenix.positions.iter().map(|p| p.quote.unsigned_abs()).sum()
}

fn second_key(w: &mut World, owner: &Keypair, share_bps: u16) -> Keypair {
    let trader = w.wallet(0);
    w.set_trader(owner, trader.pubkey()).unwrap();
    if share_bps > 0 {
        w.set_share(owner, share_bps).unwrap();
    }
    trader
}

/// The maker's SOL account, standing for a second account of whoever holds the second key.
fn other_account(w: &mut World) -> i64 {
    // a maker is credited its fills the next time it touches its account, so it quotes afresh
    w.quote_sol(&[(100.0, 1)], &[(200.0, 1)]);
    let (_, maker) = w.exchange().actor("orderbookTrader");
    w.collateral_of(&maker)
}

fn lamports_to(from: &Keypair, to: Pubkey, lamports: u64) -> Instruction {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction::new_with_bytes(SYSTEM, &data, vec![AccountMeta::new(from.pubkey(), true), AccountMeta::new(to, false)])
}

fn keys_of(w: &World) -> Vec<u64> {
    w.entries().iter().map(|e| u64::from_le_bytes(e[..8].try_into().unwrap())).collect()
}

// Findings.

/// HIGH, fixed. The claim: the second key's share never exceeds its share of real cash gains.
///
/// The share is reckoned on `banked`, which is "returned less sent". The reckoning used to
/// start from nothing whenever the key changed, with money in Phoenix or not, so whatever was
/// out at that moment counted as a gain the day it came home: the funder put 300 in, named a
/// key, gave it half, and the key brought the 300 home and claimed 150 of it.
///
/// A reckoning now starts in one place, when a share comes into force, and only with nothing
/// of the vault's in Phoenix: no book, nothing reserved, nothing held, no position. Every order
/// of the same calls ends at that check.
#[test]
fn a_share_starts_only_once_nothing_of_the_vaults_is_in_phoenix_and_the_stake_there_is_never_its_gain() {
    let (mut w, owner) = world(20);
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    assert_eq!(w.state().funded.banked, -(LIMIT as i64));

    // a share needs a key, naming one is still instant, and giving it a share now waits
    refused(w.set_share(&owner, 5_000), BrakeError::InvalidShare);
    let trader = w.wallet(0);
    w.set_trader(&owner, trader.pubkey()).unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::ShareLocked);
    // taking the name away and giving it back, or the owner naming himself, changes nothing
    w.set_trader(&owner, owner.pubkey()).unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::InvalidShare);
    w.set_trader(&owner, trader.pubkey()).unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::ShareLocked);

    // the key brings the 300 home, as it may, and is owed nothing for it
    w.phoenix_withdraw(&trader, LIMIT).unwrap();
    assert_eq!(w.vault_balance(), usdc(1_000), "the vault has what it started with and not a unit more");
    assert_eq!(w.state().funded.owed, 0);
    refused(w.claim_share(&trader), BrakeError::ZeroAmount);

    // with nothing there the share starts, from nothing, and the funder keeps every door
    w.set_share(&owner, 5_000).unwrap();
    let vault = w.state();
    assert_eq!((vault.funded.banked, vault.funded.high, vault.funded.owed), (0, 0, 0));
    w.withdraw(&owner, usdc(1_000)).unwrap();
    assert_eq!(w.wallet_balance(&trader.pubkey()), 0);
}

/// The same for what is not plain stake: a position still open, winnings not yet home, and
/// what a write-off left in the account. The last was the reviewer's variant by reading: a key
/// with a share could be replaced with `held` still in Phoenix.
#[test]
fn an_open_position_winnings_and_what_a_write_off_left_all_hold_a_new_share_back() {
    let (mut w, owner) = world(20);
    let trader = w.wallet(0);
    w.set_trader(&owner, trader.pubkey()).unwrap();
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 1_000, 151.0).unwrap();
    w.move_sol(160.0);
    refused(w.set_share(&owner, SHARE_ONE), BrakeError::ShareLocked);
    w.phoenix_reduce(&owner, true, 1_000, 159.0).unwrap();
    let all = w.collateral() as u64;
    assert!(all > LIMIT + usdc(90));
    refused(w.set_share(&owner, SHARE_ONE), BrakeError::ShareLocked);

    // the owner's own gain comes home before the key has a share, and none of it is the key's
    w.phoenix_withdraw(&trader, all).unwrap();
    w.set_share(&owner, SHARE_ONE).unwrap();
    assert_eq!(w.state().funded.owed, 0);
    // raising a share in force stays instant, with money in Phoenix or not
    w.set_share(&owner, 0).unwrap();
    w.set_share(&owner, 4_000).unwrap();
    w.advance(8 * DAY);
    w.move_sol(150.0);
    w.phoenix_deposit(&trader, LIMIT).unwrap();
    w.set_share(&owner, 5_000).unwrap();

    // a liquidation leaves about 26 in an account that is otherwise empty of the vault's
    w.phoenix_buy(&trader, 2_000, 151.0).unwrap();
    let liquidator = w.stranger();
    w.move_sol(137.0);
    w.liquidate_at_phoenix(&liquidator, 2_000, 130.0).unwrap();
    w.phoenix_sync().unwrap();
    let vault = w.state();
    let left = w.collateral() as u64;
    assert!(vault.phoenix_idle(), "no book, nothing reserved, no position");
    assert!(left > usdc(20) && vault.phoenix.held == left, "{left} left, {} held", vault.phoenix.held);

    // the key cannot be replaced over it, nor the share ended and started again
    let other = w.wallet(0);
    refused(w.set_trader(&owner, other.pubkey()), BrakeError::ShareLocked);
    refused(w.set_trader(&owner, owner.pubkey()), BrakeError::ShareLocked);
    w.set_share(&owner, 0).unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::ShareLocked);
    // with no share the key can go at once, and its successor waits like any other
    w.set_trader(&owner, other.pubkey()).unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::ShareLocked);

    w.phoenix_withdraw(&other, left).unwrap();
    w.set_share(&owner, 5_000).unwrap();
    let vault = w.state();
    assert_eq!((vault.funded.banked, vault.funded.high, vault.funded.owed), (0, 0, 0));
    assert_eq!(vault.at_risk, 0);
}

/// MEDIUM, fixed. A liquidation of any size comes in cuts: Phoenix caps what one call may take,
/// and a liquidator sends several. Anyone can send `phoenix_sync` between two cuts for a
/// transaction fee. A write-off used to book `reserved + held` as lost and then hold whatever it
/// saw, so each later one booked again what the one before had held: four cuts of a 300 stake
/// that really lost 219.42 booked 869.29.
///
/// A write-off now books what was reserved, once. What it leaves is held at risk with its
/// booking, and when held money goes the booking moves to that day. So the stake is booked
/// once however many looks there are, and when the rest is closed out and brought home the
/// books stand at the 300 that was sent.
#[test]
fn a_liquidation_in_cuts_books_the_stake_once_however_often_anyone_looks() {
    let (mut w, owner) = World::with_phoenix(rules(usdc(1_000), 20), usdc(1_000));
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 2_000, 151.0).unwrap();
    w.move_sol(137.0);

    let liquidator = w.stranger();
    let mut cuts = 0;
    while w.liquidate_at_phoenix(&liquidator, 400, 130.0).is_ok() {
        // a stranger's sync after each cut
        w.phoenix_sync().unwrap();
        cuts += 1;
        let vault = w.state();
        assert_eq!((vault.lost(), vault.phoenix.held), (LIMIT, w.collateral() as u64), "after cut {cuts}");
    }
    assert_eq!(cuts, 4, "then the account is healthy again and Phoenix stops");
    assert_eq!(w.position_at_phoenix(SOL).unwrap().base, 400);

    let left = w.collateral() as u64;
    let really_lost = LIMIT - left;
    let vault = w.state();
    println!("cuts: {really_lost} really lost, {} booked, {left} still in the account and held", vault.lost());
    assert_eq!((left, vault.phoenix.held), (80_579_860, 80_579_860));
    assert_eq!(vault.lost(), LIMIT, "what was sent, booked once");
    // what is left is in the 300 and is also held at risk while it is there
    assert_eq!(vault.room(), usdc(1_000) - LIMIT - left);

    // Nothing comes out from under the four SOL still open: Phoenix has no margin to spare,
    // and the program would refuse it too. So they are closed first. That loses more of what
    // is held, and none of it is booked a second time.
    assert!(w.phoenix_withdraw(&owner, 1).is_err());
    w.phoenix_reduce(&owner, true, 400, 136.0).unwrap();
    let rest = w.collateral() as u64;
    assert!(rest < left);
    assert_eq!((w.state().lost(), w.state().phoenix.held), (LIMIT, rest));
    w.phoenix_withdraw(&owner, rest).unwrap();
    let vault = w.state();
    assert_eq!((vault.lost(), vault.at_risk, vault.room()), (LIMIT, 0, usdc(700)));
    assert_eq!(w.vault_balance(), usdc(700) + rest);
}

/// The same fault with no liquidation at all, fixed with it: an account that could not be read
/// and then could (a layout change at Phoenix, put right) used to be booked lost in full
/// twice, with every unit still in it. It is written off once. Readable again, it locks again
/// and nothing is booked, and the money comes home as plain balance.
#[test]
fn an_account_unreadable_for_a_while_is_booked_once_with_nothing_gone() {
    let (mut w, owner) = world(20);
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    let trader = w.trader();
    let tag = w.account_data(&trader)[..8].to_vec();
    w.overwrite(&trader, 0, &[0; 8]);
    w.phoenix_sync().unwrap();
    assert_eq!(w.state().lost(), LIMIT);
    w.overwrite(&trader, 0, &tag);
    w.phoenix_sync().unwrap();

    let vault = w.state();
    assert_eq!(w.collateral() as u64, LIMIT, "all of it is there");
    assert_eq!((vault.lost(), vault.phoenix.held), (LIMIT, LIMIT));

    w.phoenix_withdraw(&owner, LIMIT).unwrap();
    let vault = w.state();
    assert_eq!((vault.lost(), vault.at_risk, vault.phoenix.held), (LIMIT, 0, 0));
    assert_eq!(w.vault_balance(), usdc(1_000));
}

/// MEDIUM, fixed. The claim: value a stranger pushes into the account is never counted as
/// returned and never raises the second key's share. It was, once it had borne a loss.
///
/// The book used to drop whatever part of a loss it could not hold and credit the next gain to
/// itself in full. The part dropped was paid by somebody else's collateral, and the gain that
/// followed only made that collateral whole, yet it was counted home as the vault's own and
/// banked: 197.30 "gained" on trading that lost 91.87, and 98.65 paid to a key on a half share.
///
/// The part the book cannot hold is now carried, and a gain makes it good before any of it is
/// the vault's. The attack is unchanged: no accomplice and no thin book, the market moves. 300
/// in, a top-up of 1,000 from another Phoenix account (a funder saving the position, say), 39
/// SOL bought at 150.10, 29 sold at 129.90 and 10 at 199.90. The book ends at 300 less the
/// 91.87 the trading lost, the top-up is whole, and the key is owed nothing.
#[test]
fn a_second_key_is_paid_no_share_of_collateral_somebody_else_put_in() {
    let (mut w, owner) = world(20);
    let trader = second_key(&mut w, &owner, 5_000);
    w.phoenix_deposit(&trader, LIMIT).unwrap();
    w.transfer_collateral("taker0", &w.trader(), usdc(1_000)).unwrap();
    let all = w.collateral() as u64;
    assert_eq!(all, usdc(1_300));

    w.quote_sol(&[(149.9, 4_000)], &[(150.1, 4_000)]);
    w.phoenix_buy(&trader, 3_900, 151.0).unwrap();
    w.move_sol(130.0);
    w.phoenix_reduce(&trader, true, 2_900, 129.0).unwrap();
    let vault = w.state();
    assert_eq!((vault.phoenix.book, vault.lost()), (0, LIMIT), "the vault's own 300 is gone, and booked");
    assert_eq!(vault.phoenix.borne, 289_167_350, "and the top-up bore the rest of the loss");

    w.move_sol(200.0);
    w.phoenix_reduce(&trader, true, 1_000, 199.0).unwrap();
    assert!(w.position_at_phoenix(SOL).is_none());
    let traded = (all as i64 - w.collateral()) as u64;
    assert_eq!(traded, 91_867_000, "the account ends below where it started by what the trading lost");

    let vault = w.state();
    let book = vault.phoenix.book;
    assert_eq!((book, vault.phoenix.borne), (LIMIT - traded, 0), "the gain made the top-up good first");
    w.phoenix_withdraw(&trader, book).unwrap();
    let vault = w.state();
    println!(
        "top-up: trading lost {traded}, {book} counted home against 300 sent, banked {}, owed {}",
        vault.funded.banked, vault.funded.owed
    );
    assert_eq!((vault.funded.banked, vault.funded.owed), (-(traded as i64), 0));
    refused(w.claim_share(&trader), BrakeError::ZeroAmount);
    assert_eq!(w.wallet_balance(&trader.pubkey()), 0);
    // the top-up is all there, and comes home as plain balance that is nobody's gain
    assert_eq!(w.collateral() as u64, usdc(1_000));
    w.phoenix_withdraw(&trader, usdc(1_000)).unwrap();
    assert_eq!((w.state().funded.banked, w.state().funded.owed), (-(traded as i64), 0));
}

/// LOW, fixed. The leverage cap used to be read after an order and nowhere else, so collateral
/// could be taken out from under a position down to Phoenix's own margin: deposit, buy at the
/// cap, withdraw, in one transaction, left a vault capped at 2x holding a position at 17x.
///
/// A withdrawal that would leave what is open over the cap is now refused. It still reads no
/// lock and no loss limit, and with nothing open it reads nothing, so nothing can be trapped:
/// close, then withdraw.
#[test]
fn a_withdrawal_that_would_leave_a_position_over_the_leverage_cap_is_refused() {
    let (mut w, owner) = world(2);
    let trader = second_key(&mut w, &owner, 0);
    let ixs = [
        World::units(1_400_000),
        w.phoenix_deposit_ix(&trader.pubkey(), LIMIT),
        order_ix(&w, &trader, "SOL", false, 398, 151.0, false),
        w.phoenix_withdraw_ix(&trader.pubkey(), usdc(265)),
    ];
    refused(w.send(&ixs, &trader, &[]), BrakeError::OverLeverage);
    assert_eq!((w.collateral(), w.state().at_risk), (0, 0), "the whole transaction is undone");

    w.phoenix_deposit(&trader, LIMIT).unwrap();
    w.phoenix_buy(&trader, 398, 151.0).unwrap();
    let vault = w.state();
    let (cost, book) = (entered(&vault), vault.phoenix.book);
    println!("leverage: {cost} of entry cost on a book of {book}, under a cap of 2x");
    assert_eq!((cost, book), (598_990_000, 299_790_353));

    // what the cap does not need may still come out, to the unit, by either key
    let spare = book - cost / 2;
    refused(w.phoenix_withdraw(&trader, spare + 1), BrakeError::OverLeverage);
    refused(w.phoenix_withdraw(&owner, spare + 1), BrakeError::OverLeverage);
    w.phoenix_withdraw(&trader, spare).unwrap();
    assert_eq!(w.state().phoenix.book * 2, cost);
    refused(w.phoenix_withdraw(&trader, 1), BrakeError::OverLeverage);

    // closing is never held back, and with nothing open neither is a withdrawal: not by a
    // lock, and not by a limit that is spent
    w.pause(&owner, w.now + 7 * DAY).unwrap();
    w.phoenix_reduce(&trader, true, 398, 149.0).unwrap();
    let all = w.collateral() as u64;
    w.phoenix_withdraw(&trader, all).unwrap();
    assert_eq!((w.collateral(), w.state().at_risk), (0, 0));
    assert_eq!(w.vault_balance(), usdc(700) + spare + all);
}

/// LOW, fixed. `perp_open` and `bet_buy` looked for the Phoenix account at `remaining[watched()]`
/// and asked `watched()` after `reconcile` had run. Reconcile only ever learns by clearing the
/// request or emptying a slot, and both change that count, so an open or a stake that found
/// anything to settle read a Jupiter account where it expected Phoenix's and failed with
/// `MissingPositions`: the branch that saves what was learned could not be reached.
///
/// The count is now taken before reconciling, which is the list the sender could build. An open
/// and a stake that find a fill or a liquidation save it, lock and all, and ask for nothing.
#[test]
fn an_open_or_a_stake_that_finds_something_to_settle_saves_it_and_asks_for_nothing() {
    let (mut w, owner) = world(20);
    let market = w.open_market(w.now + 30 * DAY, 5_000);
    let request = w.open(&owner, Side::Long, usdc(100), usdc(20)).unwrap();
    w.execute_open(Side::Long, &request).unwrap();

    // an open finds the fill and books it. Nothing new is asked for.
    w.open(&owner, Side::Long, usdc(50), usdc(10)).unwrap();
    let vault = w.state();
    assert_eq!((vault.pending.kind, vault.at_risk), (PENDING_NONE, usdc(20)));

    // asked again it goes out, is filled, and this time a stake finds the fill
    let request = w.open(&owner, Side::Long, usdc(50), usdc(10)).unwrap();
    assert_eq!(w.state().pending.kind, PENDING_OPEN);
    w.execute_open(Side::Long, &request).unwrap();
    w.bet_buy(&owner, &market, true, usdc(10)).unwrap();
    let vault = w.state();
    assert_eq!((vault.pending.kind, vault.at_risk), (PENDING_NONE, usdc(30)));
    assert_eq!(w.held(&market), (0, 0), "the stake was not placed");

    // a liquidation is no different: an open that finds it saves the lock
    w.set_sol_price(w.sol_price() * 70 / 100);
    w.liquidate(Side::Long).unwrap();
    w.open(&owner, Side::Short, usdc(50), usdc(10)).unwrap();
    let vault = w.state();
    assert_eq!((vault.locked_until, vault.lost(), vault.pending.kind), (w.now + WIPEOUT_LOCK, usdc(30), PENDING_NONE));
    refused(w.open(&owner, Side::Short, usdc(50), usdc(10)), BrakeError::Locked);

    // and so does a stake
    let (mut w, owner) = world(20);
    let market = w.open_market(w.now + 30 * DAY, 5_000);
    let request = w.open(&owner, Side::Long, usdc(100), usdc(20)).unwrap();
    w.execute_open(Side::Long, &request).unwrap();
    w.settle().unwrap();
    w.set_sol_price(w.sol_price() * 70 / 100);
    w.liquidate(Side::Long).unwrap();
    w.bet_buy(&owner, &market, true, usdc(10)).unwrap();
    assert_eq!(w.held(&market), (0, 0));
    assert_eq!((w.state().locked_until, w.state().lost()), (w.now + WIPEOUT_LOCK, usdc(20)));
    refused(w.bet_buy(&owner, &market, true, usdc(10)), BrakeError::Locked);

    // the same vault without a Phoenix account always did this
    let (mut plain, owner) = World::with_vault(rules(LIMIT, 20), usdc(1_000));
    let request = plain.open(&owner, Side::Long, usdc(100), usdc(20)).unwrap();
    plain.execute_open(Side::Long, &request).unwrap();
    plain.open(&owner, Side::Long, usdc(50), usdc(10)).unwrap();
    assert_eq!(plain.state().pending.kind, PENDING_NONE);
}

/// ACCEPTED, with its true bound. The README used to say a key trading against its own other
/// account can take at most the weekly limit. It can take everything in the book: what was
/// staked, which the limit bounds, and every winning still in Phoenix, when a position is open
/// to take them through. Neither a lock nor a pause stops it, because a reduce-only order reads
/// neither and takes any price. The README now says so.
///
/// The owner wins 146 and leaves it in Phoenix with five SOL still long. A second key with no
/// share sells those five to its own bid at 70 while the vault is paused. 402 crosses to the
/// other account under a limit of 300, and 256 is booked. No more than the book held can cross.
#[test]
fn a_key_dealing_with_itself_takes_the_limit_and_the_winnings_left_in_phoenix_through_a_pause() {
    let (mut w, owner) = world(20);
    let trader = second_key(&mut w, &owner, 0);
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 1_000, 151.0).unwrap();
    w.move_sol(180.0);
    w.phoenix_reduce(&owner, true, 500, 179.0).unwrap();
    w.pause(&owner, w.now + 7 * DAY).unwrap();
    let book = w.state().phoenix.book;

    let theirs = other_account(&mut w);
    w.quote_sol(&[(70.0, 500)], &[]);
    w.phoenix_reduce(&trader, true, 500, 69.0).unwrap();
    let taken = (other_account(&mut w) - theirs) as u64;
    let vault = w.state();
    println!("self-dealing past the limit: {taken} taken, {} booked, limit {LIMIT}, book {book}", vault.lost());
    assert!(taken > usdc(400) && vault.lost() < usdc(260));
    assert!(book > LIMIT + usdc(140) && taken < book, "the bound is the book: the stake and the winnings left with it");
}

// Tried, and held.

/// Three markets at once, which the author's tests do not trade. Phoenix keeps entries in the
/// order they were opened and closes by moving the last into the gap; the reader sorts, so a
/// sync after each change sees nothing moved, and the book stays exact to the unit.
#[test]
fn held_three_positions_opened_and_closed_out_of_order_keep_the_book_exact() {
    let (mut w, owner) = world(20);
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    order(&mut w, &owner, "SOL", false, 200, 151.0, false).unwrap();
    order(&mut w, &owner, "BTC", false, 100, 100_600.0, false).unwrap();
    order(&mut w, &owner, "ETH", false, 100, 3_520.0, false).unwrap();
    assert_eq!(keys_of(&w), [SOL, BTC, ETH]);
    let vault = w.state();
    assert_eq!(vault.phoenix.positions.map(|p| p.asset)[..3], [BTC, ETH, SOL]);
    assert_eq!((vault.phoenix.book, vault.lost() + vault.at_risk), (w.collateral() as u64, LIMIT));

    for (symbol, lots, limit, left) in [("ETH", 100, 3_480.0, vec![SOL, BTC]), ("SOL", 200, 149.0, vec![BTC])] {
        order(&mut w, &owner, symbol, true, lots, limit, true).unwrap();
        assert_eq!(keys_of(&w), left);
        w.phoenix_sync().unwrap();
        let vault = w.state();
        assert!(!vault.locked(w.now), "a reordering is not somebody else's change");
        assert_eq!((vault.phoenix.book, vault.lost() + vault.at_risk), (w.collateral() as u64, LIMIT));
    }
    // a reduce-only order in a market with no position is Phoenix's to refuse, and it does
    assert!(order(&mut w, &owner, "SOL", true, 100, 149.0, true).is_err());
}

/// Could a stranger make collateral of another kind move inside one of the program's own calls,
/// which writes a way out off? Lamports sent to the account and left unsynced are not picked up
/// by an order, a withdrawal or a deposit: only `sync_native` moves that entry.
#[test]
fn held_lamports_left_loose_in_the_account_do_not_move_inside_the_programs_calls() {
    let (mut w, owner) = world(20);
    w.phoenix_deposit(&owner, usdc(200)).unwrap();
    w.phoenix_buy(&owner, 1_000, 151.0).unwrap();
    w.enable_sol_collateral();
    let stranger = w.stranger();
    w.sync_sol_in(&stranger, 2_000_000_000).unwrap();
    w.send(&[lamports_to(&stranger, w.trader(), 1_000_000_000)], &stranger, &[]).unwrap();

    let entry = w.entries()[1];
    w.phoenix_reduce(&owner, true, 500, 149.0).unwrap();
    w.phoenix_withdraw(&owner, usdc(50)).unwrap();
    w.phoenix_deposit(&owner, usdc(20)).unwrap();
    w.phoenix_buy(&owner, 100, 151.0).unwrap();
    assert_eq!(w.entries()[1], entry);
    let vault = w.state();
    assert_eq!((vault.phoenix.book, vault.phoenix.held), (w.collateral() as u64, 0));
}

/// Could a stranger keep the vault's money in Phoenix? With the cooldown Phoenix's own test
/// setup uses (mainnet's is none), a transfer in or SOL synced in by a stranger does not start
/// the wait again.
#[test]
fn held_a_strangers_transfer_does_not_restart_the_wait_after_a_deposit() {
    let (mut w, owner) = world(20);
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.set_withdraw_fees(Some(150), None, None);
    assert!(w.phoenix_withdraw(&owner, usdc(10)).is_err(), "the wait is on");
    w.skip_slots(200);
    w.publish_prices(150.0, 150.0);
    w.transfer_collateral("taker0", &w.trader(), 1).unwrap();
    w.enable_sol_collateral();
    let stranger = w.stranger();
    w.sync_sol_in(&stranger, 1_000_000).unwrap();
    w.phoenix_withdraw(&owner, usdc(10)).unwrap();
}

/// Could a stranger stop a vault ever having a Phoenix account, or cripple the one it gets?
/// Lamports sent to the address first do not block registration. An account registered from
/// outside for one position still takes more (Phoenix sets its own floor), and one asked for
/// none is refused by Phoenix. Nobody but the authority can close the account: whoever paid its
/// rent is told `IncorrectAuthority`. (The account list for that call is a guess; Phoenix
/// publishes none.)
#[test]
fn held_a_stranger_cannot_block_cripple_or_close_the_account() {
    let mut w = World::with_exchange();
    let owner = w.wallet(usdc(1_000));
    w.open_vault(&owner, rules(LIMIT, 20)).unwrap();
    w.deposit(&owner, usdc(1_000)).unwrap();
    let stranger = w.stranger();
    w.send(&[lamports_to(&stranger, w.trader(), 1_000_000)], &stranger, &[]).unwrap();
    assert!(w.register_from_outside(&stranger, 0).is_err());
    w.register_from_outside(&stranger, 1).unwrap();
    w.phoenix_register(&owner).unwrap();

    let trader = w.trader();
    let mut accounts = vec![
        AccountMeta::new_readonly(phoenix::ID, false),
        AccountMeta::new_readonly(phoenix::LOG_AUTHORITY, false),
        AccountMeta::new(phoenix::GLOBAL_CONFIG, false),
        AccountMeta::new(stranger.pubkey(), true),
        AccountMeta::new(trader, false),
    ];
    accounts.extend(w.exchange().lists().into_iter().map(|a| AccountMeta::new(a, false)));
    let close = Instruction::new_with_bytes(phoenix::ID, &tag("close_trader_account"), accounts);
    let refusal = w.send(&[World::units(600_000), close], &stranger, &[]).unwrap_err();
    assert!(refusal.contains("IncorrectAuthority"), "{refusal}");

    w.activate(&trader).unwrap();
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    order(&mut w, &owner, "SOL", false, 100, 151.0, false).unwrap();
    order(&mut w, &owner, "ETH", false, 100, 3_520.0, false).unwrap();
    assert_eq!(keys_of(&w).len(), 2);
}
