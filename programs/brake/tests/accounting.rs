//! Random walks over the books. A small world plays the parts the program
//! cannot see (keepers executing, refunding and liquidating, strangers
//! sending tokens in, time passing) and keeps its own record of what was
//! really lost. After every step the vault's books are checked against it.

use anchor_lang::prelude::Pubkey;
use brake::{constants::*, state::*};

const WEEK: i64 = 7 * DAY;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.below(100) < percent
    }
}

#[derive(Clone, Copy)]
enum Request {
    Open { slot: usize, amount: u64 },
    /// `fair` is what the position is worth when the close is requested.
    Close { slot: usize, fair: u64, slack: u64 },
}

struct World {
    vault: Vault,
    now: i64,
    balance: u64,
    /// Collateral really sitting in each position; zero means no position.
    held: [u64; MAX_PERPS],
    updated: [i64; MAX_PERPS],
    request: Option<Request>,
    /// (paid in, got back, tokens held) for each market while anything is held in it.
    staked: [(u64, u64, u64); MAX_BETS],
    /// (time, amount) of every real loss.
    losses: Vec<(i64, u64)>,
    /// (time of the loss, most that a top-up could have hidden of it).
    hidden: Vec<(i64, u64)>,
    /// Most that a top-up could hide of the close now pending.
    close_bound: u64,
    close_cap: u64,
    close_topped_up: bool,
    close_done_at: Option<i64>,
    close_noted: bool,
    /// (time, weekly limit) of every rule request, the first being the opening rules.
    asked: Vec<(i64, u64)>,
    last_wipeout_seen: i64,
    accepted: u64,
    refused: u64,
}

fn position(slot: usize) -> Pubkey {
    Pubkey::new_from_array([slot as u8 + 1; 32])
}

fn market(id: usize) -> Pubkey {
    Pubkey::new_from_array([id as u8 + 101; 32])
}

impl World {
    fn new(limit: u64, start: i64) -> Self {
        let vault = Vault {
            owner: Pubkey::default(),
            trader: Pubkey::default(),
            mint: Pubkey::default(),
            token: Pubkey::default(),
            bump: 0,
            authority_bump: 0,
            rules: Rules { weekly_loss: limit, max_leverage_bps: 100 * LEVERAGE_ONE },
            queued: Rules::default(),
            queued_at: 0,
            day: start.div_euclid(DAY),
            losses: [0; WINDOW],
            at_risk: 0,
            locked_until: 0,
            pending: Pending::default(),
            perps: [Perp::default(); MAX_PERPS],
            bets: [Bet::default(); MAX_BETS],
        };
        World {
            vault,
            now: start,
            balance: 1_000_000_000_000,
            held: [0; MAX_PERPS],
            updated: [0; MAX_PERPS],
            request: None,
            staked: [(0, 0, 0); MAX_BETS],
            losses: Vec::new(),
            hidden: Vec::new(),
            close_bound: 0,
            close_cap: 0,
            close_topped_up: false,
            close_done_at: None,
            close_noted: false,
            asked: vec![(i64::MIN, limit)],
            last_wipeout_seen: i64::MIN,
            accepted: 0,
            refused: 0,
        }
    }

    fn seen(&self) -> Seen {
        Seen {
            balance: self.balance,
            sizes: self.held,
            updated: self.updated,
            request_live: self.request.is_some(),
        }
    }

    fn reconcile(&mut self) -> bool {
        let locked_before = self.vault.locked_until;
        let seen = self.seen();
        let learned = self.vault.reconcile(self.now, &seen);
        if self.vault.locked_until > locked_before {
            self.last_wipeout_seen = self.now;
        }
        learned
    }

    fn open(&mut self, slot: usize, amount: u64) {
        if self.reconcile() {
            return;
        }
        // a slot can only be reused for the position it already tracks
        if self.vault.perps[slot].cost == 0 && self.held[slot] != 0 {
            return;
        }
        if self.vault.pending.kind != PENDING_NONE || self.vault.check_open(self.now, amount).is_err() {
            self.refused += 1;
            return;
        }
        // the transfer to Jupiter would fail
        if amount > self.balance {
            return;
        }
        self.balance -= amount;
        self.vault.put_at_risk(slot, position(slot), amount);
        self.vault.pending = Pending {
            kind: PENDING_OPEN,
            slot: slot as u8,
            request: Pubkey::default(),
            amount,
            requested_at: self.now,
            expected_size: self.held[slot] + amount,
            mark: 0,
            cap: 0,
        };
        self.request = Some(Request::Open { slot, amount });
        self.accepted += 1;

        assert!(
            self.vault.lost() + self.vault.at_risk <= self.vault.rules.weekly_loss,
            "an accepted open went over the limit"
        );
        assert!(
            self.now >= self.last_wipeout_seen.saturating_add(WIPEOUT_LOCK),
            "an open was accepted inside the lock"
        );
        assert!(
            self.vault.rules.weekly_loss <= self.oldest_allowed_limit(),
            "a looser limit was used before its delay ran out"
        );
    }

    fn close(&mut self, slot: usize, rng: &mut Rng) {
        if self.reconcile() {
            return;
        }
        if self.vault.pending.kind != PENDING_NONE || self.vault.perps[slot].cost == 0 {
            return;
        }
        let held = self.held[slot];
        let fair = match rng.below(4) {
            0 => 0,
            1 => held / 20,
            2 => rng.below(held + 1),
            _ => held + rng.below(held * 2 + 1),
        };
        let slack = held / 50;
        self.vault.pending = Pending {
            kind: PENDING_CLOSE,
            slot: slot as u8,
            request: Pubkey::default(),
            amount: 0,
            requested_at: self.now,
            expected_size: 0,
            mark: self.balance as i64,
            cap: fair + slack,
        };
        self.request = Some(Request::Close { slot, fair, slack });
        self.close_bound = 2 * slack;
        self.close_cap = fair + slack;
        self.close_topped_up = false;
        self.close_done_at = None;
        self.close_noted = false;
    }

    fn note_hidden(&mut self) {
        if self.close_noted || !self.close_topped_up {
            return;
        }
        if let Some(at) = self.close_done_at {
            self.hidden.push((at, self.close_bound));
            self.close_noted = true;
        }
    }

    fn keeper(&mut self, rng: &mut Rng) {
        let Some(request) = self.request.take() else { return };
        // a keeper never acts in the same second as the request
        self.now += 1;
        match request {
            Request::Open { slot, amount } => {
                if rng.chance(85) {
                    self.held[slot] += amount;
                    self.updated[slot] = self.now;
                } else {
                    self.balance += amount;
                }
            }
            Request::Close { slot, fair, slack } => {
                if self.held[slot] == 0 || rng.chance(10) {
                    return;
                }
                let held = self.held[slot];
                let drift = rng.below(slack + 1);
                let back = if rng.chance(50) { fair + drift } else { fair.saturating_sub(drift) };
                self.balance += back;
                self.held[slot] = 0;
                self.updated[slot] = self.now;
                if back < held {
                    self.losses.push((self.now, held - back));
                }
                self.close_done_at = Some(self.now);
                self.note_hidden();
            }
        }
    }

    fn bet(&mut self, id: usize, amount: u64) {
        if self.reconcile() {
            return;
        }
        if self.vault.check_open(self.now, amount).is_err() {
            self.refused += 1;
            return;
        }
        let Some(slot) = self.vault.bet_of(&market(id)).or(self.vault.free_bet()) else { return };
        if amount > self.balance {
            return;
        }
        // one token per unit staked is as good a price as any for the books
        self.moved(self.balance - amount);
        self.vault.stake(slot, market(id), true, amount, amount);
        self.staked[id].0 += amount;
        self.staked[id].2 += amount;
        self.accepted += 1;
        assert!(
            self.vault.lost() + self.vault.at_risk <= self.vault.rules.weekly_loss,
            "an accepted bet went over the limit"
        );
    }

    /// Sells half of a bet, or all of it, for `back`. Runs inside one
    /// instruction, so nothing can be slipped into the balance in between.
    /// `extra` tokens sent in by someone else are sold along with it.
    fn sell_bet(&mut self, id: usize, back: u64, exit: bool, extra: u64) {
        let (paid, _, held) = self.staked[id];
        if paid == 0 || self.reconcile() {
            return;
        }
        // tokens are alike, so the vault's own are taken to leave first
        let sold = if exit || held < 2 { held } else { held / 2 } + extra;
        let ours = sold.min(held);
        self.moved(self.balance + back);
        let counted = (back as u128 * ours as u128 / sold as u128) as u64;
        self.staked[id].1 += counted;
        self.staked[id].2 -= ours;
        if let Some(slot) = self.vault.bet_of(&market(id)) {
            self.vault.bet_sold(slot, true, sold, back);
        }
        if self.staked[id].2 == 0 {
            let (paid, got, _) = self.staked[id];
            if got < paid {
                self.losses.push((self.now, paid - got));
            }
            self.staked[id] = (0, 0, 0);
        }
    }

    fn liquidate(&mut self, slot: usize) {
        if self.held[slot] == 0 {
            return;
        }
        self.losses.push((self.now, self.held[slot]));
        self.held[slot] = 0;
        self.updated[slot] = self.now;
        // Liquidated while its close was waiting: a top-up can now pass for
        // everything the close could have returned.
        let closing = self.vault.pending.kind == PENDING_CLOSE && self.vault.pending.slot as usize == slot;
        if closing && self.close_done_at.is_none() {
            self.close_bound = self.close_cap;
            self.close_done_at = Some(self.now);
            self.note_hidden();
        }
    }

    /// The program moves the balance itself, and tells the books exactly as
    /// its own instructions do.
    fn moved(&mut self, balance: u64) {
        self.vault.balance_moved(self.balance, balance);
        self.balance = balance;
    }

    fn deposit(&mut self, amount: u64) {
        self.moved(self.balance + amount);
    }

    fn withdraw(&mut self, amount: u64) {
        self.moved(self.balance - amount.min(self.balance));
    }

    /// Anyone can send tokens straight to the vault's token account.
    fn top_up(&mut self, amount: u64) {
        self.balance += amount;
        if self.vault.pending.kind == PENDING_CLOSE {
            self.close_topped_up = true;
            self.note_hidden();
        }
    }

    fn ask_rules(&mut self, limit: u64) {
        self.vault.refresh(self.now);
        let wanted = Rules { weekly_loss: limit, max_leverage_bps: self.vault.rules.max_leverage_bps };
        self.vault.request_rules(wanted, self.now);
        self.asked.push((self.now, limit));
    }

    /// The loosest limit that has been asked for long enough ago to count.
    fn oldest_allowed_limit(&self) -> u64 {
        self.asked
            .iter()
            .filter(|(at, _)| *at == i64::MIN || *at <= self.now - LOOSEN_DELAY)
            .map(|(_, limit)| *limit)
            .max()
            .unwrap()
    }

    fn really_lost_since(&self, from: i64) -> u64 {
        self.losses.iter().filter(|(at, _)| *at > from).map(|(_, amount)| *amount).sum()
    }

    fn hidden_since(&self, from: i64) -> u64 {
        self.hidden.iter().filter(|(at, _)| *at > from).map(|(_, amount)| *amount).sum()
    }

    fn check(&self) {
        let perps: u64 = self.vault.perps.iter().map(|p| p.cost).sum();
        let bets: u64 = self.vault.bets.iter().map(|b| b.cost).sum();
        assert_eq!(self.vault.at_risk, perps + bets, "at risk drifted from the slots");
        for (id, (_, _, held)) in self.staked.iter().enumerate() {
            let tracked = self.vault.bet_of(&market(id)).map(|slot| self.vault.bets[slot].yes).unwrap_or(0);
            assert_eq!(tracked, *held, "market {id}: tokens tracked and tokens held differ");
        }
        for bet in &self.vault.bets {
            let empty = bet.cost == 0 && bet.yes == 0 && bet.no == 0;
            assert_eq!(empty, bet.market == Pubkey::default(), "bet slot half cleared");
        }
        for (slot, perp) in self.vault.perps.iter().enumerate() {
            assert_eq!(perp.cost == 0, perp.position == Pubkey::default(), "slot {slot} half cleared");
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Honest,
    RuleChanges,
    TopUps,
}

fn walk(seed: u64, steps: usize, limit: u64, mode: Mode) -> World {
    let mut rng = Rng(seed | 1);
    let mut world = World::new(limit, 1_800_000_000 + (seed % 86_400) as i64);
    for _ in 0..steps {
        let slot = rng.below(MAX_PERPS as u64) as usize;
        match rng.below(124) {
            100..=106 => {
                let amount = 1 + rng.below(limit / 2 + 1);
                world.bet(rng.below(MAX_BETS as u64) as usize, amount);
            }
            112..=117 => world.deposit(1 + rng.below(1_000_000_000_000)),
            118..=123 => {
                // now and then everything, proceeds of a close not yet booked included
                let amount = if rng.chance(25) { world.balance } else { rng.below(world.balance + 1) };
                world.withdraw(amount);
            }
            107..=111 => {
                let id = rng.below(MAX_BETS as u64) as usize;
                let paid = world.staked[id].0;
                let back = match rng.below(3) {
                    0 => 0,
                    1 => rng.below(paid + 1),
                    _ => rng.below(paid * 2 + 1),
                };
                let extra = if rng.chance(20) { rng.below(paid + 1) } else { 0 };
                world.sell_bet(id, back, rng.chance(45), extra);
            }
            0..=29 => {
                let amount = 1 + rng.below(limit / 2 + 1);
                world.open(slot, amount);
            }
            30..=54 => world.keeper(&mut rng),
            55..=66 => world.close(slot, &mut rng),
            67..=74 => world.liquidate(slot),
            75..=82 => {
                world.reconcile();
            }
            83..=94 => world.now += rng.below(3 * DAY as u64) as i64,
            95..=97 => {
                if mode == Mode::TopUps {
                    world.top_up(1 + rng.below(limit));
                }
            }
            _ => {
                if mode == Mode::RuleChanges {
                    world.ask_rules(1 + rng.below(limit * 3));
                }
            }
        }
        world.check();
        if mode != Mode::RuleChanges {
            let from = world.now - WEEK;
            let lost = world.really_lost_since(from);
            let allowed = limit + world.hidden_since(from);
            assert!(lost <= allowed, "seed {seed}: really lost {lost} in seven days, allowed {allowed}");
        }
    }
    world
}

#[test]
fn never_loses_more_than_the_limit_in_seven_days() {
    let mut accepted = 0;
    let mut refused = 0;
    let mut losses = 0;
    for seed in 0..4_000u64 {
        let limit = 1_000_000 + (seed % 97) * 5_000_000;
        let world = walk(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15), 400, limit, Mode::Honest);
        assert!(world.hidden.is_empty());
        accepted += world.accepted;
        refused += world.refused;
        losses += world.losses.len();
    }
    // the walk must actually exercise both outcomes or it proves nothing
    assert!(accepted > 10_000 && refused > 10_000 && losses > 10_000, "{accepted} {refused} {losses}");
}

#[test]
fn tokens_sent_in_by_anyone_cannot_buy_room() {
    // A top-up during an open or between trades changes nothing. One timed
    // inside a close can hide at most the slack the close was given, or what
    // the position was worth if it is liquidated while the close waits.
    let mut hidden = 0;
    for seed in 0..4_000u64 {
        let limit = 1_000_000 + (seed % 89) * 5_000_000;
        let world = walk(seed.wrapping_mul(0xbf58_476d_1ce4_e5b9) ^ 3, 400, limit, Mode::TopUps);
        hidden += world.hidden.len();
    }
    assert!(hidden > 1_000, "{hidden}");
}

#[test]
fn loosening_waits_and_tightening_does_not() {
    for seed in 0..2_000u64 {
        walk(seed.wrapping_mul(0xd1b5_4a32_d192_ed03) ^ 0xabcd, 400, 50_000_000, Mode::RuleChanges);
    }
}

#[test]
fn every_seven_day_span_is_covered_not_only_the_current_one() {
    // checks each loss against the seven days before it, at the moment it happened
    for seed in 0..1_000u64 {
        let limit = 20_000_000;
        let world = walk(seed.wrapping_mul(0x94d0_49bb_1331_11eb) ^ 7, 600, limit, Mode::Honest);
        for (at, _) in &world.losses {
            let span: u64 = world
                .losses
                .iter()
                .filter(|(t, _)| *t <= *at && *t > *at - WEEK)
                .map(|(_, amount)| *amount)
                .sum();
            assert!(span <= limit, "seed {seed}: {span} lost in the seven days to {at}");
        }
    }
}

fn executed(world: &mut World, slot: usize, amount: u64) {
    world.request = None;
    world.now += 1;
    world.held[slot] += amount;
    world.updated[slot] = world.now;
    world.reconcile();
}

#[test]
fn a_liquidation_locks_for_a_day_and_closing_stays_open() {
    let mut rng = Rng(11);
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 30_000_000);
    executed(&mut world, 0, 30_000_000);
    world.open(1, 20_000_000);
    executed(&mut world, 1, 20_000_000);
    assert_eq!(world.vault.at_risk, 50_000_000);

    world.liquidate(0);
    assert!(world.reconcile());
    assert_eq!(world.vault.lost(), 30_000_000);
    assert_eq!(world.vault.at_risk, 20_000_000);
    assert!(world.vault.locked(world.now));

    let accepted = world.accepted;
    world.open(2, 1_000_000);
    assert_eq!(world.accepted, accepted, "opened while locked");

    world.close(1, &mut rng);
    assert_eq!(world.vault.pending.kind, PENDING_CLOSE, "closing was blocked by the lock");

    world.vault.pending.cap = u64::MAX;
    world.request = None;
    world.now += WIPEOUT_LOCK;
    world.held[1] = 0;
    world.balance += 20_000_000;
    world.reconcile();
    world.open(2, 1_000_000);
    assert_eq!(world.accepted, accepted + 1, "still locked after a day");
}

#[test]
fn a_refunded_request_is_not_a_loss() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    world.request = None;
    world.balance += 40_000_000;
    assert!(world.reconcile());
    assert_eq!(world.vault.at_risk, 0);
    assert_eq!(world.vault.lost(), 0);
    assert!(!world.vault.locked(world.now));
}

#[test]
fn a_top_up_does_not_pass_for_a_refund() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    world.request = None;
    world.now += 1;
    world.held[0] = 40_000_000;
    world.updated[0] = world.now;
    world.top_up(40_000_000);
    world.reconcile();
    assert_eq!(world.vault.at_risk, 40_000_000, "an executed open was written off as refunded");
}

#[test]
fn a_top_up_cannot_hide_a_close_loss_beyond_the_cap() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    executed(&mut world, 0, 40_000_000);

    world.vault.pending = Pending {
        kind: PENDING_CLOSE,
        slot: 0,
        request: Pubkey::default(),
        amount: 0,
        requested_at: world.now,
        expected_size: 0,
        mark: world.balance as i64,
        cap: 25_000_000,
    };
    world.held[0] = 0;
    world.balance += 24_000_000;
    world.top_up(500_000_000);
    world.reconcile();
    assert_eq!(world.vault.lost(), 15_000_000);
}

#[test]
fn old_losses_age_out_after_eight_days_not_before() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 100_000_000);
    executed(&mut world, 0, 100_000_000);
    world.liquidate(0);
    world.reconcile();
    assert_eq!(world.vault.room(), 0);

    world.now += WEEK - 2;
    world.vault.refresh(world.now);
    assert_eq!(world.vault.room(), 0, "room came back inside seven days");

    world.now += DAY + 2;
    world.vault.refresh(world.now);
    assert_eq!(world.vault.room(), 100_000_000);
}

#[test]
fn the_cap_follows_the_position_value() {
    let entry = 100_000_000;
    let size = 1_000_000_000;
    let collateral = 100_000_000;
    let fee = size * 6 / 10_000;
    let slack = size * CLOSE_SLACK_BPS / 10_000;
    let cap = |long, price| proceeds_cap(position_value(long, entry, size, collateral, price), size, fee, 0);
    assert_eq!(cap(true, entry), collateral - fee + slack);
    assert_eq!(cap(true, 105_000_000), 150_000_000 - fee + slack);
    assert_eq!(cap(true, 95_000_000), 50_000_000 - fee + slack);
    assert_eq!(cap(true, 80_000_000), slack);
    assert_eq!(cap(false, 95_000_000), 150_000_000 - fee + slack);
    assert_eq!(cap(false, 105_000_000), 50_000_000 - fee + slack);
}

#[test]
fn the_cap_comes_down_by_the_borrow_fee_owed() {
    let size = 1_000_000_000;
    let slack = size * CLOSE_SLACK_BPS / 10_000;
    assert_eq!(proceeds_cap(100_000_000, size, 700_000, 0), 99_300_000 + slack);
    assert_eq!(proceeds_cap(100_000_000, size, 700_000, 30_000_000), 69_300_000 + slack);
    // a position that owes more than it is worth returns nothing but the slack
    assert_eq!(proceeds_cap(100_000_000, size, 700_000, 250_000_000), slack);
}

#[test]
fn a_losing_position_is_valued_down_to_the_last_unit() {
    // a third of a unit lost counts as a whole one
    assert_eq!(position_value(true, 3, 1, 10, 2), 9);
    assert_eq!(position_value(false, 3, 1, 10, 4), 9);
    assert_eq!(position_value(true, 3, 1, 10, 4), 10);
    assert_eq!(position_value(true, 0, 1_000, 10, 4), 0);
}

fn closing(world: &mut World, cap: u64) {
    world.vault.pending = Pending {
        kind: PENDING_CLOSE,
        slot: 0,
        request: Pubkey::default(),
        amount: 0,
        requested_at: world.now,
        expected_size: 0,
        mark: world.balance as i64,
        cap,
    };
}

#[test]
fn a_deposit_and_a_withdrawal_inside_a_close_leave_the_loss_exact() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    executed(&mut world, 0, 40_000_000);
    closing(&mut world, 30_000_000);

    world.deposit(500_000_000);
    world.withdraw(120_000_000);
    world.held[0] = 0;
    world.balance += 24_000_000;
    world.deposit(7_000_000);
    world.reconcile();
    assert_eq!(world.vault.lost(), 16_000_000);
    assert_eq!(world.vault.at_risk, 0);
}

#[test]
fn proceeds_taken_out_before_they_are_booked_still_count() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    executed(&mut world, 0, 40_000_000);
    closing(&mut world, 30_000_000);

    world.held[0] = 0;
    world.balance += 24_000_000;
    world.withdraw(world.balance);
    assert_eq!(world.vault.pending.mark, -24_000_000);
    world.reconcile();
    assert_eq!(world.vault.lost(), 16_000_000);
    assert!(!world.vault.locked(world.now));
}

#[test]
fn a_sale_inside_a_close_leaves_both_losses_exact_and_a_stake_waits() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    executed(&mut world, 0, 40_000_000);
    world.bet(0, 30_000_000);
    closing(&mut world, 30_000_000);
    world.request = Some(Request::Close { slot: 0, fair: 24_000_000, slack: 0 });

    // a second stake waits for the close; the sale does not
    let refused = world.refused;
    world.bet(1, 10_000_000);
    assert_eq!(world.refused, refused + 1);
    world.sell_bet(0, 21_000_000, true, 0);
    assert_eq!(world.vault.lost(), 9_000_000);

    world.request = None;
    world.held[0] = 0;
    world.balance += 24_000_000;
    world.reconcile();
    assert_eq!(world.vault.lost(), 9_000_000 + 16_000_000);
    assert_eq!(world.vault.at_risk, 0);
}

#[test]
fn a_deposit_while_an_open_waits_changes_nothing() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    let pending = world.vault.pending;
    world.deposit(40_000_000);
    world.withdraw(15_000_000);
    assert_eq!(world.vault.pending, pending);
    executed(&mut world, 0, 40_000_000);
    assert_eq!(world.vault.at_risk, 40_000_000);
}

#[test]
fn a_second_request_and_a_stake_wait_and_go_once_the_request_is_settled() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.open(0, 40_000_000);
    let (accepted, refused) = (world.accepted, world.refused);
    world.open(1, 10_000_000);
    world.bet(0, 10_000_000);
    assert_eq!((world.accepted, world.refused), (accepted, refused + 2));
    assert_eq!(world.vault.at_risk, 40_000_000);

    executed(&mut world, 0, 40_000_000);
    world.bet(0, 10_000_000);
    assert_eq!(world.accepted, accepted + 1);
    assert_eq!(world.vault.at_risk, 50_000_000);
}

#[test]
fn leverage_is_judged_against_what_backs_the_position_now() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.vault.rules.max_leverage_bps = 40 * LEVERAGE_ONE;
    let haircut = |collateral: u64| collateral * ENTRY_HAIRCUT_BPS / 10_000;

    // a new position: the collateral less the haircut and the fee
    let backing = 10_000_000 - haircut(10_000_000) - 280_000;
    assert!(world.vault.check_leverage(0, backing * 40, 0, 10_000_000, 280_000).is_ok());
    assert!(world.vault.check_leverage(0, backing * 40 + 1, 0, 10_000_000, 280_000).is_err());

    world.open(0, 20_000_000);
    executed(&mut world, 0, 20_000_000);
    let added = 1_000_000 - haircut(1_000_000);
    // down to a quarter of what went in, it carries a quarter of the size
    assert!(world.vault.check_leverage(0, (5_000_000 + added) * 40, 5_000_000, 1_000_000, 0).is_ok());
    assert!(world.vault.check_leverage(0, (5_000_000 + added) * 40 + 1, 5_000_000, 1_000_000, 0).is_err());
    // worth three times what went in, it carries no more than what went in does
    assert!(world.vault.check_leverage(0, (20_000_000 + added) * 40, 60_000_000, 1_000_000, 0).is_ok());
    assert!(world.vault.check_leverage(0, (20_000_000 + added) * 40 + 1, 60_000_000, 1_000_000, 0).is_err());
}

#[test]
fn a_bet_counts_in_full_and_its_loss_is_what_never_came_back() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.bet(0, 60_000_000);
    assert_eq!(world.vault.at_risk, 60_000_000);
    assert_eq!(world.vault.room(), 40_000_000);

    // selling part pays the stake down and frees that much room
    world.sell_bet(0, 25_000_000, false, 0);
    assert_eq!(world.vault.at_risk, 35_000_000);
    assert_eq!(world.vault.lost(), 0);

    world.sell_bet(0, 5_000_000, true, 0);
    assert_eq!(world.vault.at_risk, 0);
    assert_eq!(world.vault.lost(), 30_000_000);
    assert!(!world.vault.locked(world.now));
}

#[test]
fn winnings_on_a_bet_do_not_raise_the_ceiling() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.bet(0, 50_000_000);
    world.sell_bet(0, 400_000_000, true, 0);
    assert_eq!(world.vault.lost(), 0);
    assert_eq!(world.vault.room(), 100_000_000);
}

#[test]
fn a_bet_and_a_position_share_one_limit() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.bet(0, 70_000_000);
    let refused = world.refused;
    world.open(0, 40_000_000);
    assert_eq!(world.refused, refused + 1);
    world.open(0, 30_000_000);
    assert_eq!(world.vault.room(), 0);
}

#[test]
fn tokens_sent_in_by_anyone_do_not_count_as_a_bet_coming_back() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.bet(0, 40_000_000);
    // as many tokens again arrive from outside and are sold in the same breath
    world.sell_bet(0, 40_000_000, true, 40_000_000);
    assert_eq!(world.vault.lost(), 20_000_000, "the outside half of the sale was counted");
}

#[test]
fn a_claim_pays_for_no_more_tokens_than_the_vault_bought() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.bet(0, 40_000_000);
    let slot = world.vault.bet_of(&market(0)).unwrap();
    world.vault.bets[slot].yes = 10_000_000;
    // the market pays out 50 because 40 winning tokens were sent in beforehand
    world.vault.bet_claimed(slot, true, 50_000_000);
    assert_eq!(world.vault.lost(), 30_000_000);
    assert_eq!(world.vault.at_risk, 0);
    assert!(world.vault.bet_of(&market(0)).is_none());
}

fn both_sides(world: &mut World, yes: u64, no: u64) -> usize {
    world.vault.stake(0, market(0), true, 40_000_000, yes);
    world.vault.stake(0, market(0), false, 40_000_000, no);
    0
}

#[test]
fn pairs_of_the_vaults_own_tokens_pay_the_stake_down() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    let slot = both_sides(&mut world, 70_000_000, 75_000_000);

    world.vault.bet_redeemed(slot, 30_000_000, 30_000_000);
    let bet = world.vault.bets[slot];
    assert_eq!((bet.cost, bet.yes, bet.no), (50_000_000, 40_000_000, 45_000_000));
    assert_eq!(world.vault.at_risk, 50_000_000);
    assert_eq!(world.vault.lost(), 0);

    // the rest of the pairs; five NO are left with nothing to pair them
    world.vault.bet_redeemed(slot, 40_000_000, 40_000_000);
    let bet = world.vault.bets[slot];
    assert_eq!((bet.cost, bet.yes, bet.no), (10_000_000, 0, 5_000_000));
    assert_eq!(world.vault.lost(), 0);
    world.vault.bet_written_off(slot);
    assert_eq!(world.vault.lost(), 10_000_000);
    assert_eq!(world.vault.at_risk, 0);
}

#[test]
fn a_pair_made_with_a_token_sent_in_does_not_count() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.vault.stake(0, market(0), true, 40_000_000, 70_000_000);
    // seventy NO arrive from outside and are handed in with the vault's seventy YES
    world.vault.bet_redeemed(0, 70_000_000, 70_000_000);
    assert_eq!(world.vault.lost(), 40_000_000);
    assert_eq!(world.vault.at_risk, 0);
    assert!(world.vault.bet_of(&market(0)).is_none());
}

#[test]
fn pairs_only_part_the_vaults_own_count_for_that_part() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    let slot = both_sides(&mut world, 60_000_000, 20_000_000);
    // forty NO from outside make sixty pairs, of which twenty are the vault's on both sides
    world.vault.bet_redeemed(slot, 60_000_000, 60_000_000);
    assert_eq!(world.vault.lost(), 60_000_000);
    assert_eq!(world.vault.at_risk, 0);
    assert!(world.vault.bet_of(&market(0)).is_none());
}

#[test]
fn a_claim_on_the_losing_side_loses_the_stake() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.bet(0, 40_000_000);
    let slot = world.vault.bet_of(&market(0)).unwrap();
    world.vault.bet_claimed(slot, false, 40_000_000);
    assert_eq!(world.vault.lost(), 40_000_000);
}

#[test]
fn a_write_off_books_the_stake_and_frees_the_slot() {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.bet(0, 40_000_000);
    let slot = world.vault.bet_of(&market(0)).unwrap();
    world.vault.bet_written_off(slot);
    assert_eq!(world.vault.lost(), 40_000_000);
    assert_eq!(world.vault.at_risk, 0);
    assert_eq!(world.vault.free_bet(), Some(0));
}
