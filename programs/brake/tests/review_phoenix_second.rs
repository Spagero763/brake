//! Second pass: the fixes for the first review, attacked the way the original code was.
//!
//! The finding tests first passed on the code as reviewed, and passing was the flaw. S1, S3 and
//! S4 are fixed and their tests now state what holds; S2 and S5 are limits the README states,
//! and their tests pin them. The `held_` tests are what was tried against each fix and stood.

mod common;

use {
    anchor_lang::prelude::Pubkey,
    brake::{constants::*, error::BrakeError, state::*},
    common::{phoenix::*, *},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

const LIMIT: u64 = 300_000_000;

fn second_key(w: &mut World, owner: &Keypair, share_bps: u16) -> Keypair {
    let trader = w.wallet(0);
    w.set_trader(owner, trader.pubkey()).unwrap();
    if share_bps > 0 {
        w.set_share(owner, share_bps).unwrap();
    }
    trader
}

/// 300 in, 20 SOL long, the price to 137 and a liquidation in four cuts. 4 SOL and 80.58 are
/// left, and the program has looked.
fn liquidated() -> (World, Keypair) {
    let (mut w, owner) = World::with_phoenix(rules(usdc(1_000), 20), usdc(1_000));
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 2_000, 151.0).unwrap();
    w.move_sol(137.0);
    let liquidator = w.stranger();
    while w.liquidate_at_phoenix(&liquidator, 400, 130.0).is_ok() {}
    w.phoenix_sync().unwrap();
    let vault = w.state();
    assert_eq!((vault.lost(), vault.phoenix.held, vault.phoenix.borne), (LIMIT, 80_579_860, BORNE_UNKNOWN));
    assert_eq!(w.position_at_phoenix(SOL).unwrap().base, 400);
    (w, owner)
}

// Findings.

/// S3, fixed. The cap on `phoenix_withdraw` sets what the open positions cost against the book,
/// and after a write-off the book is nothing until the account has been emptied. So it is read
/// only while the book holds something: once everything of the vault's there is booked as lost,
/// taking anything home only lowers what is exposed.
///
/// After the liquidation the price comes back to 150 and somebody adds 500 to the account. 4 SOL
/// are still long and no bid stands. Before the fix 580 sat there behind the position, refused
/// at 500, 20 and 1, before and after the lock. Now whatever Phoenix will pay comes home, the
/// lock notwithstanding, and what the write-off holds gives way only as the account runs short
/// of it. Once a bid is back the position is closed and the rest comes home in one call.
#[test]
fn after_a_write_off_what_phoenix_will_pay_comes_home_with_a_position_open() {
    let (mut w, owner) = liquidated();
    w.move_sol(150.0);
    w.transfer_collateral("taker0", &w.trader(), usdc(500)).unwrap();
    w.quote_sol(&[], &[]);

    assert!(w.phoenix_reduce(&owner, true, 400, 100.0).is_err(), "nobody to sell to");
    assert_eq!(w.collateral() as u64, 580_579_860);
    assert!(w.state().locked(w.now));
    w.phoenix_withdraw(&owner, usdc(500)).unwrap();
    let vault = w.state();
    assert_eq!((vault.phoenix.held, vault.at_risk, w.vault_balance()), (80_579_860, 80_579_860, usdc(1_200)));
    w.phoenix_withdraw(&owner, usdc(20)).unwrap();
    assert_eq!(w.state().phoenix.held, 60_579_860);
    w.advance(WIPEOUT_LOCK + 1);
    w.publish_prices(150.0, 150.0);
    w.phoenix_withdraw(&owner, 1).unwrap();
    assert_eq!((w.collateral() as u64, w.vault_balance()), (60_579_859, usdc(1_220) + 1));
    assert_eq!(w.position_at_phoenix(SOL).unwrap().base, 400, "still open");
    // nothing booked on the way: what is held was booked once, at the write-off
    assert_eq!(w.state().lost(), LIMIT);

    // a bid comes back, the position is closed, and then everything leaves at once
    w.move_sol(150.0);
    w.phoenix_reduce(&owner, true, 400, 149.0).unwrap();
    w.phoenix_withdraw(&owner, WITHDRAW_ALL).unwrap();
    let vault = w.state();
    assert_eq!(w.collateral(), 0);
    assert_eq!((vault.phoenix.held, vault.phoenix.borne, vault.at_risk), (0, 0, 0));
}

/// S4, fixed. A written-off account takes no new risk until the program has seen it empty. A
/// withdrawal that names an amount can be kept from emptying it by anyone at Phoenix moving one
/// unit in between the owner's look and his call; before the fix that kept the vault out of
/// Phoenix for as long as somebody paid for it. `WITHDRAW_ALL` takes whatever the account holds
/// as the call reads it, so the account is empty when the call ends and the carry goes with it,
/// with nothing anyone can put in between.
///
/// Also shown: after a write-off the lock is read first, so a deposit is refused `Locked` for a
/// day, and once the lock has run out the overdrawn rule refuses it until the account is empty.
#[test]
fn everything_comes_home_in_one_call_whatever_a_stranger_sends_in_first() {
    let (mut w, owner) = liquidated();
    let trader = second_key(&mut w, &owner, 0);
    w.move_sol(150.0);
    refused(w.phoenix_deposit(&owner, usdc(10)), BrakeError::Locked);
    assert!(w.phoenix_withdraw(&owner, WITHDRAW_ALL).is_err(), "Phoenix keeps the margin of an open position");
    w.phoenix_reduce(&owner, true, 400, 149.0).unwrap();
    w.advance(WIPEOUT_LOCK + 1);
    w.publish_prices(150.0, 150.0);

    // the old way still leaves the stranger's unit, and the overdrawn rule now stands alone
    let seen = w.collateral() as u64;
    w.transfer_collateral("taker0", &w.trader(), 1).unwrap();
    w.phoenix_withdraw(&owner, seen).unwrap();
    assert_eq!((w.collateral(), w.state().phoenix.borne), (1, BORNE_UNKNOWN));
    refused(w.phoenix_deposit(&owner, usdc(10)), BrakeError::PhoenixOverdrawn);
    refused(w.set_share(&owner, 2_000), BrakeError::ShareLocked);

    for round in 0..3 {
        w.transfer_collateral("taker0", &w.trader(), 1 + round).unwrap();
        let balance = w.vault_balance();
        w.phoenix_withdraw(&trader, WITHDRAW_ALL).unwrap();
        let vault = w.state();
        assert_eq!((w.collateral(), vault.phoenix.held, vault.phoenix.borne), (0, 0, 0));
        assert!(w.vault_balance() > balance);
    }
    // with nothing there it only looks
    w.phoenix_withdraw(&owner, WITHDRAW_ALL).unwrap();
    w.set_share(&owner, 2_000).unwrap();
    w.phoenix_deposit(&trader, usdc(10)).unwrap();
    refused(w.phoenix_register(&owner), BrakeError::PhoenixInUse);
}

/// S1, fixed. `perp_open` refuses a key with a share so that it cannot park the losing leg of a
/// hedge on Jupiter and be paid on the other. A key with no share may open there, and before the
/// fix a share given afterwards left that leg in place: long 1,500 of SOL on Jupiter, half a
/// share, short 10 SOL on Phoenix, SOL down 6%, and the vault paid the key 41.49 of a pair of
/// legs that lost 9.35 together.
///
/// A share's reckoning now starts only when nothing of the vault's is at risk anywhere and no
/// request waits: Phoenix clear, no Jupiter position, no bet. The request, then the position,
/// each keep the share from starting; once the position is closed and settled it starts, and
/// from then on the key cannot open on Jupiter at all.
#[test]
fn a_share_starts_only_when_nothing_of_the_vaults_is_at_risk_anywhere() {
    let (mut w, owner) = World::with_phoenix(rules(LIMIT, 20), usdc(1_000));
    let trader = second_key(&mut w, &owner, 0);
    let request = w.open(&trader, Side::Long, usdc(1_500), usdc(150)).unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::ShareLocked);
    w.execute_open(Side::Long, &request).unwrap();
    w.settle().unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::ShareLocked);

    let request = w.close(&trader, Side::Long).unwrap();
    refused(w.set_share(&owner, 5_000), BrakeError::ShareLocked);
    w.execute_close(Side::Long, &request).unwrap();
    w.settle().unwrap();
    assert_eq!(w.state().at_risk, 0);
    w.set_share(&owner, 5_000).unwrap();
    let vault = w.state();
    assert_eq!((vault.funded.share_bps, vault.funded.banked, vault.funded.high), (5_000, 0, 0));
    refused(w.open(&trader, Side::Long, usdc(1_500), usdc(150)), BrakeError::NotAuthorised);

    // raising a share in force stays instant, with risk out
    w.phoenix_deposit(&trader, usdc(150)).unwrap();
    w.set_share(&owner, 6_000).unwrap();
    assert_eq!(w.state().funded.banked, -(usdc(150) as i64));
}

/// The walks' cash ledger (`Cash` in accounting.rs), copied as it is, to show what it can see.
#[derive(Default)]
struct Cash {
    mine: u64,
    theirs: u64,
    owed: u64,
    prior: u64,
    banked: i128,
    high: i128,
    share: u16,
    due: u64,
}

impl Cash {
    fn sent(&mut self, amount: u64) {
        self.mine += amount;
        self.banked -= amount as i128;
    }

    fn result(&mut self, result: i128) {
        if result >= 0 {
            let repaid = (result as u64).min(self.owed);
            self.owed -= repaid;
            self.theirs += repaid;
            self.mine += result as u64 - repaid;
            return;
        }
        let lost = result.unsigned_abs() as u64;
        let own = lost.min(self.mine);
        self.mine -= own;
        self.prior -= own.min(self.prior);
        let borne = (lost - own).min(self.theirs);
        self.theirs -= borne;
        self.owed += borne;
    }

    fn home(&mut self, amount: u64) {
        let own = amount.min(self.mine);
        let earned = own.min(self.mine - self.prior);
        self.prior -= own - earned;
        self.mine -= own;
        self.theirs -= amount - own;
        self.banked += earned as i128;
        if self.banked > self.high {
            let rise = (self.banked - self.high) as u128;
            self.due += (rise * self.share as u128 / SHARE_ONE as u128) as u64;
            self.high = self.banked;
        }
    }

    fn start(&mut self, share: u16) {
        self.prior = self.mine;
        self.banked = 0;
        self.high = 0;
        self.share = share;
    }
}

/// S2, a stated limit. Money put into the Phoenix account other than through the program is not
/// the vault's, whoever sent it: the share is reckoned on the vault's own cash only, and a
/// funder funds through the vault. So a direct top-up that is lost past the book is carried
/// until the account is emptied and then forgotten, and the key's mark never sees it.
///
/// Half share. 100 in, 5 SOL long at 150.10, the price to 140, the funder adds 100 from his own
/// Phoenix account, the price to 120, closed: the book is gone and the top-up bore 53.47. The
/// key sweeps what is left, which ends the carry. Next week 100 in, 5 SOL long, sold at 199.90.
/// The key is owed half of the vault's own gain of 148.39, 74.19; counted with the top-up as
/// his, the funder is up 94.91, half of which is 47.46. The difference is the share of what the
/// top-up bore, and that is the rule: fund only through the vault.
///
/// The cash ledger copied from the walks agrees with the program to the unit here, which is why
/// the walks now also carry a check that knows nothing of the program's attribution.
#[test]
fn money_put_into_the_exchange_account_directly_is_not_the_vaults_and_its_loss_does_not_reduce_the_share() {
    let (mut w, owner) = World::with_phoenix(rules(usdc(1_000), 20), usdc(1_000));
    let trader = second_key(&mut w, &owner, 5_000);
    let mut cash = Cash::default();
    cash.start(5_000);
    // the funder's purse at Phoenix: the vault's money home, less the vault's money sent, less
    // what he put in from his own account there
    let mut purse = 0i128;
    let mut seen = w.collateral() as i128;
    let result = |w: &World, cash: &mut Cash, seen: &mut i128, moved: i128| {
        let now = w.collateral() as i128;
        cash.result(now - *seen - moved);
        *seen = now;
    };

    w.phoenix_deposit(&trader, usdc(100)).unwrap();
    cash.sent(usdc(100));
    purse -= usdc(100) as i128;
    result(&w, &mut cash, &mut seen, usdc(100) as i128);
    w.phoenix_buy(&trader, 500, 151.0).unwrap();
    result(&w, &mut cash, &mut seen, 0);
    w.move_sol(140.0);
    w.transfer_collateral("taker0", &w.trader(), usdc(100)).unwrap();
    cash.theirs += usdc(100);
    purse -= usdc(100) as i128;
    result(&w, &mut cash, &mut seen, usdc(100) as i128);
    w.move_sol(120.0);
    w.phoenix_reduce(&trader, true, 500, 119.0).unwrap();
    result(&w, &mut cash, &mut seen, 0);
    let vault = w.state();
    let borne = vault.phoenix.borne;
    assert_eq!((vault.phoenix.book, vault.lost()), (0, usdc(100)));
    assert!(borne > usdc(40) && borne == cash.owed, "{borne} carried");
    refused(w.phoenix_deposit(&trader, usdc(10)), BrakeError::PhoenixOverdrawn);

    // the account is emptied, as it has to be before it takes new risk, and the carry goes
    let left = w.collateral() as u64;
    w.phoenix_withdraw(&trader, left).unwrap();
    cash.home(left);
    purse += left as i128;
    seen = 0;
    cash.owed = 0; // as the walks do when the program sees the account empty
    let vault = w.state();
    assert_eq!((vault.phoenix.borne, vault.funded.banked, vault.funded.owed), (0, -(usdc(100) as i64), 0));

    w.advance(8 * DAY);
    w.move_sol(150.0);
    w.phoenix_deposit(&trader, usdc(100)).unwrap();
    cash.sent(usdc(100));
    purse -= usdc(100) as i128;
    result(&w, &mut cash, &mut seen, usdc(100) as i128);
    w.phoenix_buy(&trader, 500, 151.0).unwrap();
    result(&w, &mut cash, &mut seen, 0);
    w.move_sol(200.0);
    w.phoenix_reduce(&trader, true, 500, 199.0).unwrap();
    result(&w, &mut cash, &mut seen, 0);
    let all = w.collateral() as u64;
    w.phoenix_withdraw(&trader, all).unwrap();
    cash.home(all);
    purse += all as i128;

    let vault = w.state();
    let (banked, owed) = (vault.funded.banked as i128, vault.funded.owed);
    println!("forgiven: {borne} of the funder's top-up lost and forgiven; banked {banked}, owed {owed}; funder's purse {purse}, half of it {}", purse / 2);
    assert_eq!(owed, cash.due, "the walks' ledger agrees with the program to the unit");
    assert_eq!(purse, banked - borne as i128, "the funder is down what the carry was, and the key's mark never saw it");
    assert_eq!(owed as i128, banked / 2);
    assert!(owed as i128 > purse / 2 + usdc(20) as i128, "the key is paid half of a gain the funder did not make");
    w.claim_share(&trader).unwrap();
    assert_eq!(w.wallet_balance(&trader.pubkey()), owed);
}

/// S5, a stated limit, and the README's bound corrected. A key dealing with its own other
/// account can take everything in the account, not only the book: a reduce-only order takes any
/// price, and a loss past the book is carried, not refused. So a top-up made straight into the
/// account crosses as well. What the vault books stays within the limit.
///
/// The owner puts 300 in and goes 10 SOL long; the funder adds 1,000 from his own Phoenix
/// account to keep the position safe. A key with no share sells the 10 SOL to its own bid at 60.
/// 904.97 crosses on a book of 299.47; the program books 300 and carries 605.74.
#[test]
fn a_key_dealing_with_itself_can_take_everything_in_the_account_not_only_the_book() {
    let (mut w, owner) = World::with_phoenix(rules(LIMIT, 20), usdc(1_000));
    let trader = second_key(&mut w, &owner, 0);
    w.phoenix_deposit(&owner, LIMIT).unwrap();
    w.phoenix_buy(&owner, 1_000, 151.0).unwrap();
    w.transfer_collateral("taker0", &w.trader(), usdc(1_000)).unwrap();
    let book = w.state().phoenix.book;

    let maker = |w: &mut World| {
        w.quote_sol(&[(100.0, 1)], &[(200.0, 1)]);
        let (_, maker) = w.exchange().actor("orderbookTrader");
        w.collateral_of(&maker)
    };
    let theirs = maker(&mut w);
    w.quote_sol(&[(60.0, 1_000)], &[]);
    w.phoenix_reduce(&trader, true, 1_000, 59.0).unwrap();
    let taken = (maker(&mut w) - theirs) as u64;
    let vault = w.state();
    println!("self-dealing with a top-up: {taken} taken, book {book}, booked {}, carried {}", vault.lost(), vault.phoenix.borne);
    assert!(taken > 2 * book, "{taken} crossed on a book of {book}");
    assert_eq!(vault.lost(), LIMIT);
}

// Tried against the fixes, and held.

const NOW: i64 = 1_800_000_000;

fn books() -> Vault {
    Vault {
        owner: Pubkey::default(),
        trader: Pubkey::default(),
        mint: Pubkey::default(),
        token: Pubkey::default(),
        bump: 0,
        authority_bump: 0,
        rules: Rules { weekly_loss: 1_000_000_000, max_leverage_bps: 20 * LEVERAGE_ONE },
        queued: Rules::default(),
        queued_at: 0,
        day: NOW.div_euclid(DAY),
        losses: [0; WINDOW],
        at_risk: 0,
        locked_until: 0,
        pending: Pending::default(),
        perps: [Perp::default(); MAX_PERPS],
        bets: [Bet::default(); MAX_BETS],
        phoenix: Phoenix { trader: Pubkey::new_from_array([1; 32]), ..Default::default() },
        funded: Funded::default(),
    }
}

fn account(collateral: i64, lots: i64) -> PhoenixSeen {
    let mut seen = PhoenixSeen { collateral, ..Default::default() };
    if lots != 0 {
        seen.positions[0] = PhoenixPosition { asset: 2, base: lots, quote: -1_500_000 * lots, funding: 0 };
    }
    seen
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
}

/// The re-dating, walked at random with its own bookkeeping: 3,000 walks of 300 steps over
/// deposits, orders, results, liquidations in cuts, top-ups, withdrawals, looks and gaps of up
/// to twelve days. Checked after every step, from the buckets themselves:
/// - a new day clears exactly the buckets that aged, puts what is held back in today's if its
///   own bucket was among them, and does nothing else;
/// - within a day no bucket falls except the one that carries what is held, nothing lands
///   anywhere but today, and the sum never falls;
/// - what is held is always booked in full in the bucket of `held_day`, inside the window;
/// - Phoenix's part of `at_risk` is `reserved + held`, and all that is ever booked, with what
///   came back counted, is no more than what was staked.
/// So a loss cannot be aged out early, `lost` cannot be made to shrink, and room cannot be kept.
#[test]
fn held_re_dating_only_moves_a_booking_forward_and_never_makes_the_books_smaller() {
    let bucket = |day: i64| day.rem_euclid(WINDOW as i64) as usize;
    for seed in 1..=3_000u64 {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut vault = books();
        let (mut now, mut collateral, mut lots) = (NOW, 0i64, 0i64);
        let (mut staked, mut back, mut booked) = (0u64, 0u64, 0u64);
        for _ in 0..300 {
            now += [0, 0, 0, 3_600, DAY, 3 * DAY, 9 * DAY, 12 * DAY][rng.below(8) as usize];
            let today = now.div_euclid(DAY);

            // a new day
            let (day, held, held_day) = (vault.day, vault.phoenix.held, vault.phoenix.held_day);
            let mut aged = vault.losses;
            for step in 1..=(today - day).min(WINDOW as i64) {
                aged[bucket(day + step)] = 0;
            }
            if today > day && held > 0 && today - held_day >= WINDOW as i64 {
                aged[bucket(today)] += held;
            }
            vault.refresh(now);
            assert_eq!(vault.losses, aged, "seed {seed}: a new day did something else to the buckets");

            // a look, as every instruction of the program starts with one
            let before = account(collateral, lots);
            let (was, from) = (vault.losses, bucket(vault.phoenix.held_day));
            let locked = vault.phoenix_sync(now, Some(&before));
            booked += only_forward(&was, &vault.losses, from, bucket(today), seed);

            let (was, from, kept) = (vault.losses, bucket(vault.phoenix.held_day), vault.clone());
            match rng.below(7) {
                0 if !locked => {
                    let amount = 1 + rng.below(200_000_000);
                    let after = account(collateral + amount as i64, lots);
                    let mut done = vault.check_open(now, amount).is_ok();
                    if done {
                        vault.phoenix_booked(&before, &after, amount, 0, true);
                        let reserved = vault.phoenix.reserved;
                        done = vault.phoenix_cover().is_ok();
                        if done {
                            collateral = after.collateral;
                            staked += amount + vault.phoenix.reserved - reserved;
                        }
                    }
                    if !done {
                        vault = kept;
                    }
                }
                1 if !locked => {
                    // an order that adds risk, with a fee
                    let after = account(collateral - rng.below(300_000) as i64, lots + 1 + rng.below(50) as i64);
                    vault.phoenix_booked(&before, &after, 0, 0, true);
                    let reserved = vault.phoenix.reserved;
                    if after.collateral >= 0 && vault.check_open(now, 0).is_ok() && vault.phoenix_cover().is_ok() && vault.check_phoenix_leverage(&after).is_ok() {
                        (collateral, lots) = (after.collateral, after.positions[0].base);
                        staked += vault.phoenix.reserved - reserved;
                    } else {
                        vault = kept;
                    }
                }
                2 if lots > 0 => {
                    // a reduce-only order, for a gain or a loss
                    let result = rng.below(120_000_000) as i64 - 60_000_000;
                    let after = account((collateral + result).max(0), lots - 1 - rng.below(lots as u64) as i64);
                    vault.phoenix_booked(&before, &after, 0, 0, true);
                    (collateral, lots) = (after.collateral, after.positions[0].base);
                }
                3 if lots > 0 => {
                    // a cut of a liquidation, which no call of the program sees
                    lots -= 1 + rng.below(lots as u64) as i64;
                    collateral -= rng.below(collateral.max(0) as u64 + 1) as i64;
                }
                4 => collateral += 1 + rng.below(100_000_000) as i64,
                5 if collateral > 0 => {
                    let amount = if rng.below(3) == 0 { collateral as u64 } else { 1 + rng.below(collateral as u64) };
                    let after = account(collateral - amount as i64, lots);
                    let (banked, reserved) = (vault.funded.banked, vault.phoenix.reserved);
                    vault.phoenix_booked(&before, &after, 0, amount, true);
                    if vault.check_phoenix_leverage(&after).is_ok() {
                        collateral = after.collateral;
                        back += ((vault.funded.banked - banked) as u64).min(reserved);
                    } else {
                        assert!(lots != 0, "seed {seed}: a withdrawal was refused with nothing open");
                        vault = kept;
                    }
                }
                _ => {}
            }
            booked += only_forward(&was, &vault.losses, from, bucket(today), seed);

            let phoenix = &vault.phoenix;
            assert_eq!(vault.at_risk, phoenix.reserved + phoenix.held, "seed {seed}");
            if phoenix.held > 0 {
                assert!(vault.day - phoenix.held_day < WINDOW as i64, "seed {seed}: what is held fell out of the window");
                let carried = vault.losses[bucket(phoenix.held_day)];
                assert!(carried >= phoenix.held, "seed {seed}: {} held and {carried} booked for it", phoenix.held);
            }
            assert!(booked + back <= staked, "seed {seed}: {booked} booked and {back} back of {staked} staked");
        }
    }
}

/// Every bucket but the one that carries what is held may only rise, only today's may rise, and
/// the sum may not fall: a booking can move forward to today and nowhere else.
fn only_forward(was: &[u64; WINDOW], is: &[u64; WINDOW], from: usize, today: usize, seed: u64) -> u64 {
    for i in 0..WINDOW {
        assert!(is[i] >= was[i] || i == from, "seed {seed}: bucket {i} gave up a booking that was not the held one");
        assert!(is[i] <= was[i] || i == today, "seed {seed}: a booking landed in a day that is not today");
    }
    let (before, after): (u64, u64) = (was.iter().sum(), is.iter().sum());
    assert!(after >= before, "seed {seed}: the books shrank from {before} to {after}");
    after - before
}

/// What is carried cannot be cleared by anything short of an empty account. With 60 in and 100
/// of somebody else's, a loss of 90 leaves 30.21 carried. A top-up, a look with the collateral
/// at nothing while a position is open, a look at a full account with nothing open, taking the
/// vault's own money home: none of them clears it, and nothing new may be put at risk. A gain
/// goes to it first. Only a look at an account with no collateral and no position starts afresh,
/// and by then whatever was somebody else's has come home as plain balance, with no share on it.
#[test]
fn held_what_others_bore_is_cleared_only_by_a_gain_or_an_empty_account() {
    let mut vault = books();
    vault.trader = Pubkey::new_from_array([7; 32]);
    vault.change_share(5_000).unwrap();
    vault.phoenix_booked(&account(0, 0), &account(60_000_000, 0), 60_000_000, 0, true);
    vault.phoenix_booked(&account(60_000_000, 0), &account(59_790_000, 400), 0, 0, true);
    assert!(!vault.phoenix_sync(NOW, Some(&account(159_790_000, 400))));
    vault.phoenix_booked(&account(159_790_000, 400), &account(69_790_000, 100), 0, 0, true);
    assert_eq!((vault.phoenix.book, vault.phoenix.borne, vault.lost()), (0, 30_210_000, 60_000_000));

    let carried = |vault: &Vault| (vault.phoenix.borne, vault.clone().phoenix_cover().is_err());
    assert!(!vault.phoenix_sync(NOW, Some(&account(1_069_790_000, 100))));
    assert_eq!(carried(&vault), (30_210_000, true), "a top-up");
    assert!(!vault.phoenix_sync(NOW, Some(&account(0, 100))));
    assert_eq!(carried(&vault), (30_210_000, true), "no collateral, with a position open");
    assert!(!vault.phoenix_sync(NOW, Some(&account(-5_000_000, 100))));
    assert_eq!(carried(&vault), (30_210_000, true), "collateral under nothing, with a position open");

    // the rest is sold for a gain of 50: 30.21 makes the others whole, 19.79 is the vault's
    vault.phoenix_booked(&account(69_790_000, 100), &account(119_790_000, 0), 0, 0, true);
    assert_eq!((vault.phoenix.book, vault.phoenix.borne), (19_790_000, 0));
    vault.phoenix_booked(&account(119_790_000, 0), &account(0, 0), 0, 119_790_000, true);
    assert_eq!((vault.funded.banked, vault.funded.owed), (-40_210_000, 0));

    // the other way out: sold flat, everything brought home, and the carry ends with nothing counted
    let mut vault = books();
    vault.phoenix_booked(&account(0, 0), &account(60_000_000, 0), 60_000_000, 0, true);
    vault.phoenix_booked(&account(60_000_000, 0), &account(59_790_000, 400), 0, 0, true);
    assert!(!vault.phoenix_sync(NOW, Some(&account(159_790_000, 400))));
    vault.phoenix_booked(&account(159_790_000, 400), &account(69_790_000, 0), 0, 0, true);
    assert!(!vault.phoenix_sync(NOW, Some(&account(69_790_000, 0))));
    assert_eq!(carried(&vault), (30_210_000, true), "a full account with nothing open");
    vault.phoenix_booked(&account(69_790_000, 0), &account(0, 0), 0, 69_790_000, true);
    assert_eq!((vault.phoenix.borne, vault.funded.banked, vault.lost()), (0, -60_000_000, 60_000_000));
}

/// The other doors to a share over money that is out, each shut: the key named first and the
/// share after, the share first and the key after, a share cleared and given again, a key with
/// a share replaced, the owner as his own second key, what a write-off left, a carry with the
/// books otherwise clear. And a share already in force is not restarted by raising it.
#[test]
fn held_every_order_of_naming_a_key_and_giving_a_share_waits_for_phoenix_to_be_clear() {
    let key = |n: u8| Pubkey::new_from_array([n; 32]);
    let staked = || {
        let mut vault = books();
        vault.owner = key(1);
        vault.trader = key(1);
        vault.phoenix_booked(&account(0, 0), &account(60_000_000, 0), 60_000_000, 0, true);
        vault
    };

    // key, then share
    let mut vault = staked();
    vault.replace_trader(key(7)).unwrap();
    assert!(vault.change_share(5_000).is_err());
    // the owner cannot give himself one to start the reckoning and then name the key
    let mut vault = staked();
    assert!(vault.change_share(5_000).is_err());

    // a share in force, cleared with the account idle but holding what a write-off left
    let mut vault = books();
    vault.owner = key(1);
    vault.trader = key(7);
    vault.change_share(5_000).unwrap();
    vault.phoenix_booked(&account(0, 0), &account(60_000_000, 0), 60_000_000, 0, true);
    vault.phoenix_booked(&account(60_000_000, 0), &account(59_790_000, 400), 0, 0, true);
    assert!(vault.change_share(0).is_err() && vault.replace_trader(key(8)).is_err());
    assert!(vault.phoenix_sync(NOW, Some(&account(20_000_000, 0))));
    assert!(vault.replace_trader(key(8)).is_err(), "a key with a share, over what is held");
    vault.change_share(0).unwrap();
    assert!(vault.change_share(5_000).is_err(), "given again over what is held");
    vault.replace_trader(key(8)).unwrap();
    assert!(vault.change_share(5_000).is_err(), "a new key, over what is held");
    // 20 comes home: plain balance, nothing banked, and only now can a share start
    vault.phoenix_booked(&account(20_000_000, 0), &account(0, 0), 0, 20_000_000, true);
    vault.change_share(5_000).unwrap();
    assert_eq!((vault.funded.banked, vault.funded.high, vault.funded.owed), (0, 0, 0));

    // raising a share in force with money out does not restart it
    vault.phoenix_booked(&account(0, 0), &account(60_000_000, 0), 60_000_000, 0, true);
    vault.change_share(9_000).unwrap();
    assert_eq!(vault.funded.banked, -60_000_000);
    vault.phoenix_booked(&account(60_000_000, 0), &account(0, 0), 0, 60_000_000, true);
    assert_eq!((vault.funded.banked, vault.funded.owed), (0, 0));
}

/// The rule for S1 on the state alone: a Jupiter position, a request waiting, or a bet each keep a
/// share from starting, and each frees it once it is gone. Bets are the owner's alone (every bet
/// instruction wants the owner), so a key cannot hedge with one; they count anyway, because the
/// rule is that nothing of the vault's is at risk anywhere, and that is one sentence to check.
#[test]
fn held_a_share_waits_for_every_venue_not_only_phoenix() {
    let starts = |vault: &Vault| vault.clone().change_share(5_000).is_ok();
    let mut vault = books();
    vault.trader = Pubkey::new_from_array([7; 32]);
    assert!(starts(&vault));

    vault.put_at_risk(0, Pubkey::new_from_array([3; 32]), 150_000_000);
    vault.pending = Pending { kind: PENDING_OPEN, slot: 0, amount: 150_000_000, ..Default::default() };
    assert!(!starts(&vault), "a request waiting");
    vault.pending = Pending::default();
    assert!(!starts(&vault), "a Jupiter position");
    let mut closing = vault.clone();
    closing.pending = Pending { kind: PENDING_CLOSE, slot: 0, ..Default::default() };
    assert!(!starts(&closing), "a close waiting");
    let seen = Seen { balance: 0, sizes: [0; MAX_PERPS], updated: [0; MAX_PERPS], request_live: false };
    vault.reconcile(NOW, &seen);
    assert_eq!(vault.at_risk, 0);

    vault.stake(0, Pubkey::new_from_array([9; 32]), true, 40_000_000, 40_000_000);
    assert!(!starts(&vault), "a bet");
    vault.bet_sold(0, true, 40_000_000, 40_000_000);
    assert!(starts(&vault));
    // and lowering or raising a share in force reads none of this
    vault.change_share(5_000).unwrap();
    vault.put_at_risk(0, Pubkey::new_from_array([3; 32]), 150_000_000);
    vault.change_share(7_000).unwrap();
    vault.change_share(2_000).unwrap();
}

/// Lowering a share is checked against `phoenix_idle`, which ignores what a write-off left,
/// while replacing a key with a share wants `phoenix_clear`. Lowering over a leftover strands
/// nothing: it is booked as lost already, an account that was written off counts nothing it
/// makes and takes no new risk until it is emptied, and so it comes home as plain balance.
/// Two copies of the same vault, one lowered from half to a tenth over the leftover and one not,
/// end with the same owed, banked and mark after the leftover and a gain on it come home.
#[test]
fn held_lowering_a_share_over_what_a_write_off_left_strands_nothing() {
    let mut vault = books();
    vault.trader = Pubkey::new_from_array([7; 32]);
    vault.change_share(5_000).unwrap();
    // 60 in, closed at 90, all of it home: the key has accrued 15
    vault.phoenix_booked(&account(0, 0), &account(60_000_000, 0), 60_000_000, 0, true);
    vault.phoenix_booked(&account(60_000_000, 0), &account(59_790_000, 400), 0, 0, true);
    vault.phoenix_booked(&account(59_790_000, 400), &account(90_000_000, 0), 0, 0, true);
    vault.phoenix_booked(&account(90_000_000, 0), &account(0, 0), 0, 90_000_000, true);
    assert_eq!(vault.funded.owed, 15_000_000);
    // 60 in again and a position, liquidated by somebody else: written off, 25 left and held
    vault.phoenix_booked(&account(0, 0), &account(60_000_000, 0), 60_000_000, 0, true);
    vault.phoenix_booked(&account(60_000_000, 0), &account(59_790_000, 400), 0, 0, true);
    assert!(vault.phoenix_sync(NOW, Some(&account(25_000_000, 0))));
    assert_eq!((vault.phoenix.held, vault.phoenix.book, vault.phoenix.borne), (25_000_000, 0, BORNE_UNKNOWN));
    assert!(vault.phoenix_idle() && !vault.phoenix_clear());

    let mut lowered = vault.clone();
    lowered.change_share(1_000).unwrap();
    for v in [&mut vault, &mut lowered] {
        // what is left makes 40 somehow, and all of it comes home
        assert!(!v.phoenix_sync(NOW + 60, Some(&account(65_000_000, 0))));
        v.phoenix_booked(&account(65_000_000, 0), &account(0, 0), 0, 65_000_000, true);
        assert_eq!((v.phoenix.held, v.phoenix.borne, v.at_risk), (0, 0, 0));
    }
    let strip = |v: &Vault| (v.funded.owed, v.funded.banked, v.funded.high);
    assert_eq!(strip(&lowered), strip(&vault));
    assert_eq!(vault.funded.owed, 15_000_000, "nothing accrued on the leftover at either rate");
}
