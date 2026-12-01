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
    desk: Desk,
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
            phoenix: Phoenix::default(),
            funded: Funded::default(),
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
            desk: Desk::default(),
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
        if self.reconcile_all() {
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
        // the transfer to Jupiter would fail, or would take what the second key is owed
        if amount > self.balance || self.vault.keeps_owed(self.balance - amount).is_err() {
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
                    let closed = self.held[slot] == 0;
                    self.desk.purse.leg_back(slot, amount, closed);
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
                self.desk.purse.leg_back(slot, back, true);
                if back < held {
                    self.losses.push((self.now, held - back));
                }
                self.close_done_at = Some(self.now);
                self.note_hidden();
            }
        }
    }

    fn bet(&mut self, id: usize, amount: u64) {
        if self.reconcile_all() {
            return;
        }
        if self.vault.check_open(self.now, amount).is_err() {
            self.refused += 1;
            return;
        }
        let Some(slot) = self.vault.bet_of(&market(id)).or(self.vault.free_bet()) else { return };
        if amount > self.balance || self.vault.keeps_owed(self.balance - amount).is_err() {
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
        self.desk.purse.key_legs[slot] = false;
        self.desk.purse.key_out[slot] = 0;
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
        let left = self.balance - amount.min(self.balance);
        if self.vault.keeps_owed(left).is_ok() {
            self.moved(left);
        }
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
        let phoenix = self.vault.phoenix.reserved + self.vault.phoenix.held;
        assert_eq!(self.vault.at_risk, perps + bets + phoenix, "at risk drifted from the slots");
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

/// Markets the walk trades at Phoenix. Their asset ids are 0, 1 and 2.
const MARKETS: usize = 3;
/// Phoenix's taker fee, in hundred-thousandths of what is traded.
const TAKER_FEE: u64 = 35;
const WITHDRAWAL_FEE: u64 = 500_000;

#[derive(Clone, Copy, Default)]
struct Position {
    base: i64,
    /// What it cost to enter.
    cost: u64,
    /// Funding settled so far, which the exchange shows on the position.
    funding: i64,
    /// Funding accrued and not yet settled. Nothing in the account shows it.
    accrued: i64,
}

/// The vault's trader account at Phoenix as the exchange really holds it, and the walk's own
/// record of what happened there. The program only ever sees what `shown` gives it.
#[derive(Clone, Default)]
struct Desk {
    registered: bool,
    unreadable: bool,
    /// The vault's own money in the account. Losses take it first, and nobody else's restores it.
    own: u64,
    /// What anyone else transferred in.
    foreign: u64,
    /// Moves whenever collateral of another kind is added or changed.
    others: u64,
    positions: [Position; MARKETS],
    /// Of `own`, what was moved in or staked again, and is neither back nor lost.
    basis: u64,
    /// What was really lost in the account, ever, and what the program booked for it.
    lost: u64,
    booked: u64,
    /// What really came home less what was sent, and the most that has been.
    banked: i128,
    high: i128,
    /// Paid to the second key, ever, and what it should have accrued by the program's own mark.
    claimed: u64,
    accrued: u64,
    liquidations: u64,
    top_ups: u64,
    exact: bool,
    /// Somebody calls `phoenix_sync` after every transfer into the account.
    watched: bool,
    /// Funding lost and funding received, both settled by somebody else's transaction, since
    /// the program last looked. Phoenix keeps one running total on the position, so a loss that
    /// was made good before the program looked again leaves it nothing to see.
    dipped: u64,
    dipped_at: i64,
    regained: u64,
    /// Losses the vault had no money left to take, so that they came out of other people's
    /// collateral. What the account makes afterwards makes that good before any of it is the
    /// vault's own.
    borne: u64,
    /// All that has been hidden from the program that way.
    unseen: u64,
    cash: Cash,
    purse: Purse,
}

/// The funded account in cash, kept apart from the desk's record and from every figure of the
/// program's. It is told only what moved: the vault's own money going to Phoenix and coming
/// home, what anyone else put in the account, and each result the exchange applied. The
/// vault's own money takes a loss first; what it could not take somebody else's collateral
/// bore, and is owed back out of what the account makes next.
#[derive(Clone, Default)]
struct Cash {
    mine: u64,
    theirs: u64,
    owed: u64,
    /// Of `mine`, what was already in the account when the share's reckoning started. Coming
    /// home, it is no gain of that reckoning.
    prior: u64,
    /// The vault's own money home less its own money sent since the reckoning started, and
    /// the most that has been.
    banked: i128,
    high: i128,
    share: u16,
    /// The most a second key can have accrued: the share in force at each rise of `high`,
    /// times the rise.
    due: u64,
    /// Sent to Phoenix or staked again there with the vault's say, ever, and what came back
    /// counted against it.
    staked: u64,
    recovered: u64,
}

impl Cash {
    fn sent(&mut self, amount: u64) {
        self.mine += amount;
        self.banked -= amount as i128;
        self.staked += amount;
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
        // what was there before the reckoning is taken to go first, which errs towards the key
        self.prior -= own.min(self.prior);
        let borne = (lost - own).min(self.theirs);
        self.theirs -= borne;
        self.owed += borne;
    }

    /// `amount` leaves the account for the vault. Its own money comes first, and of that what
    /// this reckoning put in or made comes before what was there when it started.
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

    /// A share comes into force. Nothing in the account now is its gain when it comes home.
    fn start(&mut self, share: u16) {
        self.prior = self.mine;
        self.banked = 0;
        self.high = 0;
        self.share = share;
    }
}

/// The funded account seen only through tokens that really moved. It knows nothing of the book,
/// of what others bore or of whose money takes a loss first: only every unit that left the
/// vault's token account for Phoenix, every unit that came back to it, what the second key's
/// own Jupiter legs sent and got back, and what anybody put straight into the exchange account.
#[derive(Clone, Default)]
struct Purse {
    /// (time, units) to Phoenix, positive out of the vault's token account and negative back in.
    flows: Vec<(i64, i128)>,
    /// Put straight into the exchange account by anyone, the funder included. While this is
    /// nothing, everything in the account is the vault's.
    direct: u64,
    /// Jupiter slots the second key opened since it was named, and what they sent there and
    /// has not come back.
    key_legs: [bool; MAX_PERPS],
    key_out: [u64; MAX_PERPS],
    /// The vault's net cash since the share in force started, the most it has been, and the
    /// share times every rise of that mark, in units times basis points.
    net: i128,
    high: i128,
    share: u16,
    due: u128,
    starts: u64,
    legs: u64,
}

impl Purse {
    fn rise(&mut self, amount: i128) {
        self.net += amount;
        if self.net > self.high {
            self.due += (self.net - self.high) as u128 * self.share as u128;
            self.high = self.net;
        }
    }

    /// A share comes into force. What is in Phoenix now, and what the key's own Jupiter legs
    /// still have out, counts as sent this moment: none of it is a gain of this share's when it
    /// comes back.
    fn start(&mut self, share: u16, in_phoenix: u64) {
        let legs: u64 = (0..MAX_PERPS).filter(|slot| self.key_legs[*slot]).map(|slot| self.key_out[slot]).sum();
        self.net = -((in_phoenix + legs) as i128);
        self.high = 0;
        self.share = share;
        self.starts += 1;
    }

    /// A key leg's money coming back to the vault.
    fn leg_back(&mut self, slot: usize, amount: u64, closed: bool) {
        if !self.key_legs[slot] {
            return;
        }
        self.key_out[slot] = self.key_out[slot].saturating_sub(amount);
        if closed {
            self.key_legs[slot] = false;
            self.key_out[slot] = 0;
        }
        self.rise(amount as i128);
    }

    /// The most that left the vault's token account for Phoenix, net, over any span of seven
    /// days that ends now.
    fn worst_week(&self, now: i64) -> i128 {
        let (mut sum, mut worst) = (0i128, 0i128);
        for (_, units) in self.flows.iter().rev().take_while(|(at, _)| *at > now - WEEK) {
            sum += units;
            worst = worst.max(sum);
        }
        worst
    }
}

struct Saved {
    vault: Vault,
    desk: Desk,
    balance: u64,
    losses: usize,
    hidden: usize,
    last_wipeout_seen: i64,
}

impl World {
    /// The owner registers the account. Somebody may have registered it first and put collateral in.
    fn register(&mut self, preloaded: u64) {
        self.desk.registered = true;
        self.desk.foreign = preloaded;
        self.desk.cash.theirs = preloaded;
        self.desk.purse.direct = preloaded;
        self.vault.phoenix = Phoenix {
            trader: Pubkey::new_from_array([201; 32]),
            token: Pubkey::new_from_array([202; 32]),
            ..Default::default()
        };
    }

    fn save(&self) -> Saved {
        Saved {
            vault: self.vault.clone(),
            desk: self.desk.clone(),
            balance: self.balance,
            losses: self.losses.len(),
            hidden: self.hidden.len(),
            last_wipeout_seen: self.last_wipeout_seen,
        }
    }

    /// A refused instruction leaves nothing behind.
    fn restore(&mut self, saved: Saved) {
        self.vault = saved.vault;
        self.desk = saved.desk;
        self.balance = saved.balance;
        self.losses.truncate(saved.losses);
        self.hidden.truncate(saved.hidden);
        self.last_wipeout_seen = saved.last_wipeout_seen;
    }

    /// The program has just read the account, which ends the stretch in which a funding loss
    /// could be made good unseen. What it missed is at most the lesser of the loss and of what
    /// came in after it. An account it wrote off instead was booked in full.
    fn looked(&mut self, wrote_off: bool) {
        let seen_whole = wrote_off || self.desk.unreadable;
        let unseen = if seen_whole { 0 } else { self.desk.dipped.min(self.desk.regained) };
        // what this stretch left unbooked is no more than the loss in it and no more than the
        // funding that came in after it, and nothing at all if no funding came in after it
        let short = self.desk.lost.saturating_sub(self.desk.booked + self.desk.unseen);
        assert!(short <= unseen, "{short} went unbooked in a stretch that could hide {unseen}");
        if unseen > 0 {
            self.hidden.push((self.desk.dipped_at, unseen));
            self.desk.unseen += unseen;
        }
        self.desk.dipped = 0;
        self.desk.regained = 0;
    }

    fn shown(&self) -> Option<PhoenixSeen> {
        if self.desk.unreadable {
            return None;
        }
        let mut seen = PhoenixSeen {
            collateral: (self.desk.own + self.desk.foreign) as i64,
            flags: 0b111110,
            ..Default::default()
        };
        let open = self.desk.positions.iter().enumerate().filter(|(_, p)| p.base != 0);
        for (slot, (asset, held)) in seen.positions.iter_mut().zip(open) {
            *slot = PhoenixPosition {
                asset: asset as u64,
                base: held.base,
                quote: -(held.cost as i64) * held.base.signum(),
                funding: held.funding,
            };
        }
        Some(seen)
    }

    fn flat(&self) -> bool {
        self.desk.positions.iter().all(|p| p.base == 0)
    }

    /// One figure for everything that happened to the collateral at once, as the account shows
    /// it. The vault's own money takes a loss before anybody else's does. What it could not
    /// take others bore, and a gain makes them whole before any of it is the vault's. Returns
    /// how much of a gain went to that.
    fn desk_result(&mut self, result: i128) -> u64 {
        self.desk.cash.result(result);
        if result >= 0 {
            let repaid = (result as u64).min(self.desk.borne);
            self.desk.borne -= repaid;
            self.desk.foreign += repaid;
            self.desk.own += result as u64 - repaid;
            return repaid;
        }
        let lost = result.unsigned_abs() as u64;
        let own = lost.min(self.desk.own);
        self.desk.own -= own;
        let borne = (lost - own).min(self.desk.foreign);
        self.desk.foreign -= borne;
        self.desk.borne += borne;
        0
    }

    /// Funding is settled whenever anything touches the account. Returns what it comes to.
    fn funding_due(&mut self) -> i128 {
        // a position pays no more funding than the account has: past that it would have been
        // liquidated, and the exchange does not show as paid what no collateral paid
        let there = (self.desk.own + self.desk.foreign) as i128;
        let mut due = 0;
        for position in self.desk.positions.iter_mut() {
            let accrued = (std::mem::take(&mut position.accrued) as i128).max(-(there + due));
            position.funding += accrued as i64;
            due += accrued;
        }
        due
    }

    /// The real record: whatever of the vault's own money has fallen below what it staked is lost.
    fn true_up(&mut self) {
        let lost = self.desk.basis.saturating_sub(self.desk.own);
        if lost > 0 {
            self.losses.push((self.now, lost));
            self.desk.lost += lost;
            self.desk.basis -= lost;
        }
    }

    /// Runs one of the program's own Phoenix bookings and notes what it booked, locked and accrued.
    fn booking<T>(&mut self, call: impl FnOnce(&mut Vault) -> T) -> T {
        self.vault.refresh(self.now);
        let (lost, locked) = (self.vault.lost(), self.vault.locked_until);
        let (high, share) = (self.vault.funded.high, self.vault.funded.share_bps);
        let out = call(&mut self.vault);
        self.desk.booked += self.vault.lost() - lost;
        if self.vault.locked_until > locked {
            self.last_wipeout_seen = self.now;
        }
        let rise = (self.vault.funded.high - high) as u128;
        self.desk.accrued += (rise * share as u128 / SHARE_ONE as u128) as u64;
        // An account the program has just seen empty has nothing left in it that bore a loss
        // or is owed one.
        if !self.desk.unreadable && self.flat() && self.desk.own + self.desk.foreign == 0 {
            self.desk.borne = 0;
            self.desk.cash.owed = 0;
        }
        out
    }

    /// What must hold whenever the program has just looked at the account.
    fn after_booking(&self) {
        let (phoenix, desk) = (&self.vault.phoenix, &self.desk);
        assert!(
            desk.booked + desk.unseen >= desk.lost,
            "booked {} of {} really lost at Phoenix, and only {} was made good before it looked",
            desk.booked,
            desk.lost,
            desk.unseen
        );
        assert!(phoenix.book <= desk.own, "the book says {} and the vault has {} there", phoenix.book, desk.own);
        if desk.exact {
            assert_eq!(desk.unseen, 0);
            assert_eq!(phoenix.book, desk.own, "the book drifted with nobody else in the account");
            assert_eq!(phoenix.reserved, desk.basis, "what is reserved drifted from what is really staked");
            assert_eq!(desk.booked, desk.lost, "booked and real loss differ with nobody else in the account");
            assert_eq!(phoenix.held, 0);
        }
    }

    /// As `phoenix_sync` and the first lines of every instruction that adds risk do it.
    fn phoenix_sync(&mut self) -> bool {
        if !self.desk.registered {
            return false;
        }
        let (now, shown) = (self.now, self.shown());
        let locked = self.booking(|vault| vault.phoenix_sync(now, shown.as_ref()));
        self.looked(locked);
        self.after_booking();
        locked
    }

    /// An instruction that adds risk looks at every venue first, and stops if it learned of a lock.
    fn reconcile_all(&mut self) -> bool {
        let learned = self.reconcile();
        let locked = self.phoenix_sync();
        learned || locked
    }

    /// Risk was added with the vault's say, so everything of its own in the account is staked.
    /// `at_risk` is what was counted at risk before the instruction booked anything.
    fn risk_added(&mut self, at_risk: u64) {
        self.true_up();
        self.desk.basis = self.desk.basis.max(self.desk.own);
        self.after_booking();
        self.accepted += 1;
        assert!(
            self.vault.at_risk <= at_risk || self.vault.lost() + self.vault.at_risk <= self.vault.rules.weekly_loss,
            "more was put at risk at Phoenix than the limit had room for"
        );
        assert!(
            self.now >= self.last_wipeout_seen.saturating_add(WIPEOUT_LOCK),
            "risk was added at Phoenix inside the lock"
        );
        assert_eq!(self.vault.pending.kind, PENDING_NONE, "risk was added at Phoenix over a pending request");
    }

    fn phoenix_deposit(&mut self, amount: u64, rng: &mut Rng) {
        if !self.desk.registered {
            return;
        }
        let saved = self.save();
        if self.reconcile_all() {
            return;
        }
        let refused = self.desk.unreadable || self.vault.check_open(self.now, amount).is_err();
        if refused || amount > self.balance || self.vault.keeps_owed(self.balance - amount).is_err() {
            self.restore(saved);
            self.refused += u64::from(refused);
            return;
        }
        let (before, at_risk) = (self.shown().unwrap(), self.vault.at_risk);
        self.moved(self.balance - amount);
        self.desk.own += amount;
        self.desk.basis += amount;
        self.desk.banked -= amount as i128;
        self.desk.cash.sent(amount);
        self.desk.purse.flows.push((self.now, amount as i128));
        self.desk.purse.rise(-(amount as i128));
        if rng.chance(50) {
            let due = self.funding_due();
            self.desk_result(due);
        }
        let after = self.shown().unwrap();
        self.booking(|vault| vault.phoenix_booked(&before, &after, amount, 0, true));
        if !self.covered() {
            self.restore(saved);
            self.refused += 1;
            return;
        }
        self.risk_added(at_risk);
    }

    /// Winnings in the account are staked again when risk is added, if the limit has room.
    fn covered(&mut self) -> bool {
        let reserved = self.vault.phoenix.reserved;
        if self.vault.phoenix_cover().is_err() {
            return false;
        }
        self.desk.cash.staked += self.vault.phoenix.reserved - reserved;
        true
    }

    /// The exchange fills an order in one market. Returns false if collateral of another kind
    /// moved in the same call.
    fn fill(&mut self, market: usize, rng: &mut Rng, reduce: bool) -> bool {
        let mut result = self.funding_due();
        let held = self.desk.positions[market];
        let limit = self.vault.rules.weekly_loss;
        if held.base != 0 && (reduce || rng.chance(10)) {
            let lots = held.base.unsigned_abs();
            let part = if reduce && rng.chance(50) { 1 + rng.below(lots) } else { lots };
            let cost = (held.cost as u128 * part as u128 / lots as u128) as u64;
            let position = &mut self.desk.positions[market];
            position.base -= held.base.signum() * part as i64;
            position.cost -= cost;
            if position.base == 0 {
                *position = Position::default();
            }
            // the price has moved up to three tenths either way since entry
            let swing = rng.below(cost * 3 / 10 + 1) as i128;
            result += if rng.chance(45) { swing } else { -swing };
            result -= (cost * TAKER_FEE / 100_000) as i128;
        }
        if !reduce {
            // an order that is not reduce-only may have just closed the other side, and opens now
            let held = self.desk.positions[market];
            let side = match held.base.signum() {
                0 if rng.chance(50) => 1,
                0 => -1,
                side => side,
            };
            let cost = 1 + rng.below(self.desk.own.max(limit / 100) * 25);
            let position = &mut self.desk.positions[market];
            position.base += side * (1 + rng.below(1_000) as i64);
            position.cost += cost;
            result -= (cost * TAKER_FEE / 100_000) as i128;
        }
        self.desk_result(result);
        if self.desk.others > 0 && rng.chance(2) {
            // the exchange turns collateral of another kind into this one while it is at it
            self.desk.others += 1;
            let turned = 1 + rng.below(limit);
            self.desk.foreign += turned;
            self.desk.cash.theirs += turned;
            self.desk.purse.direct += turned;
            return false;
        }
        true
    }

    fn phoenix_add(&mut self, market: usize, rng: &mut Rng) {
        if !self.desk.registered {
            return;
        }
        let saved = self.save();
        if self.reconcile_all() {
            return;
        }
        if self.desk.unreadable || self.vault.check_open(self.now, 0).is_err() {
            self.restore(saved);
            self.refused += 1;
            return;
        }
        let (before, at_risk) = (self.shown().unwrap(), self.vault.at_risk);
        let clean = self.fill(market, rng, false);
        let after = self.shown().unwrap();
        self.booking(|vault| vault.phoenix_booked(&before, &after, 0, 0, clean));
        if !clean || !self.covered() || self.vault.check_phoenix_leverage(&after).is_err() {
            self.restore(saved);
            self.refused += 1;
            return;
        }
        self.risk_added(at_risk);
    }

    /// A way out. It reads no lock and no limit, and nothing here may refuse it.
    fn phoenix_reduce(&mut self, market: usize, rng: &mut Rng) {
        if !self.desk.registered {
            return;
        }
        let (now, before) = (self.now, self.shown());
        let locked = self.booking(|vault| vault.phoenix_sync(now, before.as_ref()));
        self.looked(locked);
        let clean = self.fill(market, rng, true);
        match (before, self.shown()) {
            (Some(before), Some(after)) => {
                assert!(before.reduced_to(&after), "a reduce-only fill grew a position");
                self.booking(|vault| vault.phoenix_booked(&before, &after, 0, 0, clean));
            }
            _ => {
                self.booking(|vault| vault.phoenix_sync(now, None));
            }
        }
        self.true_up();
        self.after_booking();
    }

    /// Phoenix to the vault. Refused by the exchange, when the exchange would queue it, and
    /// when it would leave an open position over the leverage cap. With nothing open no rule
    /// of the program's refuses it.
    fn phoenix_withdraw(&mut self, amount: u64, rng: &mut Rng) {
        if !self.desk.registered || amount == 0 {
            return;
        }
        let saved = self.save();
        let (now, before) = (self.now, self.shown());
        let locked = self.booking(|vault| vault.phoenix_sync(now, before.as_ref()));
        self.looked(locked);
        let fee = if rng.chance(30) { WITHDRAWAL_FEE } else { 0 };
        let result = self.funding_due() - fee as i128;
        self.desk_result(result);
        if amount > self.desk.own + self.desk.foreign || rng.chance(10) {
            self.restore(saved);
            return;
        }
        let own = amount.min(self.desk.own);
        self.desk.own -= own;
        self.desk.foreign -= amount - own;
        self.desk.cash.home(amount);
        self.desk.purse.flows.push((self.now, -(amount as i128)));
        self.desk.purse.rise(amount as i128);
        self.moved(self.balance + amount);
        let (owed, banked, reserved) = (self.vault.funded.owed, self.vault.funded.banked, self.vault.phoenix.reserved);
        match (before, self.shown()) {
            (Some(before), Some(after)) => {
                self.booking(|vault| vault.phoenix_booked(&before, &after, 0, amount, true));
                if self.vault.check_phoenix_leverage(&after).is_err() {
                    assert!(!self.flat(), "a withdrawal was refused with nothing open");
                    self.restore(saved);
                    self.refused += 1;
                    return;
                }
                // what is open still fits the cap on what the program counts as the vault's
                let entered: u128 = self.desk.positions.iter().map(|p| p.cost as u128).sum();
                let backing = self.vault.phoenix.book as u128 * self.vault.rules.max_leverage_bps as u128;
                assert!(entered * LEVERAGE_ONE as u128 <= backing, "a withdrawal left a position over the leverage cap");
            }
            _ => {
                self.booking(|vault| vault.phoenix_sync(now, None));
            }
        }
        assert!(self.vault.funded.owed - owed <= amount, "a share accrued on more than came home");
        // what the program counted as coming back, as far as it was against what was staked
        let counted = (self.vault.funded.banked - banked).max(0) as u64;
        self.desk.cash.recovered += counted.min(reserved);

        self.desk.basis -= own.min(self.desk.basis);
        self.desk.banked += own as i128;
        self.desk.high = self.desk.high.max(self.desk.banked);
        self.true_up();
        self.after_booking();
    }

    /// Any Phoenix trader can move collateral into the account, which also settles its funding.
    fn stranger_transfers(&mut self, amount: u64) {
        if !self.desk.registered {
            return;
        }
        self.desk.foreign += amount;
        self.desk.cash.theirs += amount;
        self.desk.purse.direct += amount;
        self.desk.top_ups += 1;
        let (due, lost) = (self.funding_due(), self.desk.lost);
        let repaid = self.desk_result(due);
        self.true_up();
        let dip = self.desk.lost - lost;
        if dip > 0 {
            if self.desk.dipped == 0 {
                self.desk.dipped_at = self.now;
            }
            self.desk.dipped += dip;
        } else if due > 0 && self.desk.dipped > 0 {
            self.desk.regained += due as u64 - repaid;
        }
        if self.desk.watched {
            self.phoenix_sync();
        }
    }

    fn funding_accrues(&mut self, rng: &mut Rng) {
        for position in self.desk.positions.iter_mut().filter(|p| p.base != 0) {
            let amount = rng.below(position.cost / 50 + 1) as i64;
            position.accrued += if rng.chance(60) { -amount } else { amount };
        }
    }

    /// Funding goes one way and then the other, each time settled by a stranger's transfer, with
    /// no call of the program in between. Phoenix shows only the total.
    fn funding_swings(&mut self, rng: &mut Rng) {
        for sign in [-1, 1] {
            for position in self.desk.positions.iter_mut().filter(|p| p.base != 0) {
                position.accrued += sign * rng.below(position.cost / 50 + 1) as i64;
            }
            self.stranger_transfers(1);
        }
    }

    /// Somebody else closes all or part of a position: a liquidator, the backstop, or the
    /// exchange matching it against another trader, which can even be at a profit.
    fn phoenix_liquidated(&mut self, rng: &mut Rng) {
        let first = rng.below(MARKETS as u64) as usize;
        let open = (0..MARKETS).map(|i| (i + first) % MARKETS).find(|m| self.desk.positions[*m].base != 0);
        let Some(market) = open else { return };
        let mut result = self.funding_due();
        let position = &mut self.desk.positions[market];
        let lots = position.base.unsigned_abs();
        let part = if rng.chance(60) { lots } else { 1 + rng.below(lots) };
        position.cost -= (position.cost as u128 * part as u128 / lots as u128) as u64;
        position.base -= position.base.signum() * part as i64;
        if position.base == 0 {
            *position = Position::default();
        }
        if rng.chance(85) {
            let all = self.desk.own + self.desk.foreign;
            result -= if rng.chance(50) { all } else { rng.below(all + 1) } as i128;
        } else {
            result += rng.below(self.vault.rules.weekly_loss) as i128;
        }
        self.desk_result(result);
        self.desk.liquidations += 1;
        self.true_up();
    }

    /// Whoever holds a key winds the account down: now and then closes what is open, and with
    /// nothing open brings everything home. That banks a gain, and it is what frees an account
    /// that was written off or lost more than the vault had in it: such an account takes no
    /// new risk until it has been emptied. It is also the one moment a share can start. So a
    /// funder whose key is down on the money it was given pays it what it is owed and now and
    /// then names another, and a key with no share is given one.
    fn bring_home(&mut self, rng: &mut Rng) {
        if let Some(market) = (0..MARKETS).find(|market| self.desk.positions[*market].base != 0) {
            if rng.chance(20) {
                self.phoenix_reduce(market, rng);
            }
            return;
        }
        self.phoenix_withdraw(self.desk.own + self.desk.foreign, rng);
        if self.desk.banked < 0 {
            self.claim();
            self.replace_key(7 + rng.below(3) as u8);
        }
        if self.vault.funded.share_bps == 0 {
            // a share starts only with nothing of the vault's at risk anywhere, so the funder
            // winds the other venues down first
            if let Some(slot) = (0..MAX_PERPS).find(|slot| self.vault.perps[*slot].cost > 0) {
                self.close(slot, rng);
                self.keeper(rng);
                self.reconcile();
            }
            if let Some(id) = (0..MAX_BETS).find(|id| self.staked[*id].0 > 0) {
                let back = rng.below(self.staked[id].0 * 2 + 1);
                self.sell_bet(id, back, true, 0);
            }
            self.ask_share(2_000);
        }
    }

    fn claim(&mut self) {
        let owed = self.vault.funded.owed;
        if owed == 0 {
            return;
        }
        self.moved(self.balance - owed);
        self.vault.funded.owed = 0;
        self.desk.claimed += owed;
    }

    /// Nothing the second key could still bank is in the account.
    fn nothing_to_bank(&self) -> bool {
        self.vault.phoenix.book == 0 && self.flat()
    }

    fn ask_share(&mut self, share_bps: u16) {
        let was = self.vault.funded.share_bps;
        if self.vault.change_share(share_bps).is_err() {
            return;
        }
        if share_bps < was {
            assert!(self.nothing_to_bank(), "the share was lowered over gains not yet banked");
        }
        if was == 0 && share_bps > 0 {
            // a share coming into force starts the reckoning
            assert!(self.desk.basis == 0 && self.flat(), "a share was started over money still staked in Phoenix");
            self.desk.banked = 0;
            self.desk.high = 0;
            self.desk.cash.start(share_bps);
            self.desk.purse.start(share_bps, self.desk.own + self.desk.foreign);
        }
        self.desk.cash.share = share_bps;
        self.desk.purse.share = share_bps;
    }

    fn replace_key(&mut self, key: u8) {
        let (was, funded) = (self.vault.trader, self.vault.funded);
        let key = Pubkey::new_from_array([key; 32]);
        if self.vault.replace_trader(key).is_ok() && key != was {
            assert_eq!(funded.owed, 0, "the key was replaced while it was owed");
            assert!(funded.share_bps == 0 || self.nothing_to_bank(), "the key was replaced over gains not yet banked");
            self.desk.banked = 0;
            self.desk.high = 0;
            // the new key has no share until it is given one, and the old key's legs are not its
            self.desk.cash.share = 0;
            self.desk.purse.share = 0;
            self.desk.purse.key_legs = [false; MAX_PERPS];
            self.desk.purse.key_out = [0; MAX_PERPS];
        }
    }

    /// The two things the cash ledger is kept for, checked after every step of a walk.
    fn check_cash(&self) {
        let (funded, desk) = (&self.vault.funded, &self.desk);
        let cash = &desk.cash;
        assert_eq!((cash.mine, cash.theirs), (desk.own, desk.foreign), "the cash ledger and the desk disagree on whose the collateral is");
        assert!(
            funded.owed + desk.claimed <= cash.due,
            "{} accrued to the second key, and its share of what the vault's own money brought home is {}",
            funded.owed + desk.claimed,
            cash.due
        );
        assert!(
            desk.booked + cash.recovered <= cash.staked,
            "{} booked as lost at Phoenix of {} staked there, of which {} came back counted",
            desk.booked,
            cash.staked,
            cash.recovered
        );
    }

    /// An open on Jupiter by the second key or by the owner. `perp_open` refuses a second key
    /// with a share. Whatever goes into a leg the key opened is the key's leg.
    fn open_by(&mut self, slot: usize, amount: u64, key: bool) {
        if key && self.vault.funded.share_bps > 0 {
            self.refused += 1;
            return;
        }
        let accepted = self.accepted;
        self.open(slot, amount);
        if self.accepted > accepted && (key || self.desk.purse.key_legs[slot]) {
            self.desk.purse.key_legs[slot] = true;
            self.desk.purse.legs += u64::from(key);
            self.desk.purse.key_out[slot] += amount;
            self.desk.purse.rise(-(amount as i128));
        }
    }

    /// What the purse is kept for, checked after every step of a walk. While nobody has put
    /// money straight into the exchange account, the second key's pay never exceeds its share
    /// of every rise in what the vault really got back; with anybody's money in it that cannot
    /// be told from cash alone. And the vault's net cash out to Phoenix in any seven days stays
    /// within the limit and what funding settled by others hid.
    fn check_purse(&self) {
        let purse = &self.desk.purse;
        if purse.direct == 0 {
            let paid = (self.vault.funded.owed + self.desk.claimed) as u128;
            assert!(
                paid * SHARE_ONE as u128 <= purse.due,
                "the second key was paid {paid}, and its share of what the vault's cash really rose by is {}",
                purse.due / SHARE_ONE as u128
            );
        }
        let worst = purse.worst_week(self.now);
        let allowed = self.vault.rules.weekly_loss as i128 + self.hidden_since(self.now - WEEK) as i128;
        assert!(worst <= allowed, "{worst} of the vault's cash went to Phoenix net in seven days, allowed {allowed}");
    }

    fn check_phoenix(&self) {
        let (phoenix, funded, desk) = (&self.vault.phoenix, &self.vault.funded, &self.desk);
        assert!(phoenix.reserved <= phoenix.book, "more is reserved than the book holds");
        assert!(
            desk.basis <= phoenix.reserved + phoenix.held,
            "{} is really staked at Phoenix and {} is counted at risk",
            desk.basis,
            phoenix.reserved + phoenix.held
        );
        assert!(
            desk.lost + desk.basis <= desk.booked + phoenix.reserved + phoenix.held + desk.unseen,
            "{} really lost and {} staked at Phoenix, against {} booked, {} at risk and {} made good unseen",
            desk.lost,
            desk.basis,
            desk.booked,
            phoenix.reserved + phoenix.held,
            desk.unseen
        );
        assert!(self.balance >= funded.owed, "the vault holds less than it owes the second key");
        assert_eq!(funded.owed + desk.claimed, desk.accrued, "the share accrued is not the share of the mark's rises");
        assert!(funded.banked as i128 <= desk.banked, "more was counted home than really came");
        assert!(funded.high as i128 <= desk.high, "the mark ran ahead of what really came home");
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Company {
    /// Nobody but the program touches the account.
    Alone,
    /// Strangers, liquidators and a funder with second thoughts act at any step.
    Everyone,
    /// The same, and somebody calls `phoenix_sync` after every transfer into the account, so
    /// that the program never goes from one look to the next across two settlements of funding.
    Watched,
    /// Nobody puts money into the account but through the vault, so all of it is the vault's.
    /// Liquidators act, the account goes unreadable, the funder names keys and gives shares at
    /// any step, and a key with no share opens on Jupiter as it likes.
    Keys,
}

fn phoenix_walk(seed: u64, steps: usize, limit: u64, company: Company) -> World {
    let mut rng = Rng(seed | 1);
    let mut world = World::new(limit, 1_800_000_000 + (seed % 86_400) as i64);
    world.vault.rules.max_leverage_bps = 20 * LEVERAGE_ONE;
    world.desk.exact = company == Company::Alone;
    world.desk.watched = company == Company::Watched;
    let preloaded = if !matches!(company, Company::Alone | Company::Keys) && rng.chance(30) { rng.below(limit * 2) } else { 0 };
    world.register(preloaded);
    world.replace_key(7);
    world.ask_share(2_000);

    for _ in 0..steps {
        let market = rng.below(MARKETS as u64) as usize;
        let slot = rng.below(MAX_PERPS as u64) as usize;
        match rng.below(140) {
            0..=13 => world.phoenix_deposit(1 + rng.below(limit / 2 + 1), &mut rng),
            14..=33 => world.phoenix_add(market, &mut rng),
            34..=47 => world.phoenix_reduce(market, &mut rng),
            48..=57 => {
                let there = world.desk.own + world.desk.foreign;
                let amount = if rng.chance(40) { there } else { rng.below(there + 1) };
                world.phoenix_withdraw(amount, &mut rng);
            }
            58..=62 => {
                world.phoenix_sync();
            }
            63..=68 => world.funding_accrues(&mut rng),
            69..=76 => world.now += rng.below(2 * DAY as u64) as i64,
            77..=79 => world.claim(),
            80..=83 => world.deposit(1 + rng.below(limit)),
            84..=87 => {
                let amount = if rng.chance(25) { world.balance } else { rng.below(world.balance + 1) };
                world.withdraw(amount);
            }
            // the other two venues, under the same limit
            88..=93 if company == Company::Keys => world.open_by(slot, 1 + rng.below(limit / 2 + 1), rng.chance(50)),
            88..=93 => world.open(slot, 1 + rng.below(limit / 2 + 1)),
            94..=99 => world.keeper(&mut rng),
            100..=102 => world.close(slot, &mut rng),
            103..=104 => world.liquidate(slot),
            105..=107 => world.bet(rng.below(MAX_BETS as u64) as usize, 1 + rng.below(limit / 2 + 1)),
            108..=109 => {
                let id = rng.below(MAX_BETS as u64) as usize;
                let back = rng.below(world.staked[id].0 * 2 + 1);
                world.sell_bet(id, back, rng.chance(45), 0);
            }
            _ if company == Company::Alone => {}
            110..=118 | 138..=139 if company == Company::Keys => {}
            110..=117 => world.stranger_transfers(1 + rng.below(limit * 2)),
            118 => world.desk.others += 1,
            119..=126 => world.phoenix_liquidated(&mut rng),
            127..=131 => world.ask_share(rng.below(SHARE_ONE as u64 + 1) as u16),
            132..=134 => world.replace_key(7 + rng.below(3) as u8),
            135..=136 => world.desk.unreadable = !world.desk.unreadable && rng.chance(50),
            137 => world.ask_share(SHARE_ONE),
            _ => world.funding_swings(&mut rng),
        }
        if company != Company::Alone && rng.chance(6) {
            world.bring_home(&mut rng);
        }
        world.check();
        world.check_phoenix();
        world.check_cash();
        world.check_purse();
        let from = world.now - WEEK;
        let lost = world.really_lost_since(from);
        let allowed = limit + world.hidden_since(from);
        assert!(lost <= allowed, "seed {seed}: really lost {lost} in seven days, allowed {allowed}");
    }
    world
}

#[test]
fn the_phoenix_books_are_exact_when_nobody_else_touches_the_account() {
    let mut accepted = 0;
    let mut losses = 0;
    for seed in 0..2_000u64 {
        let limit = 5_000_000 + (seed % 83) * 5_000_000;
        let world = phoenix_walk(seed.wrapping_mul(0xa076_1d64_78bd_642f) ^ 11, 400, limit, Company::Alone);
        assert!(world.hidden.is_empty());
        accepted += world.accepted;
        losses += world.losses.len();
    }
    assert!(accepted > 10_000 && losses > 10_000, "{accepted} {losses}");
}

#[test]
fn phoenix_never_loses_more_than_the_limit_when_every_transfer_in_is_followed_by_a_sync() {
    let (mut accepted, mut refused, mut losses) = (0, 0, 0);
    let (mut liquidations, mut top_ups, mut accrued) = (0, 0, 0);
    for seed in 0..4_000u64 {
        let limit = 5_000_000 + (seed % 79) * 5_000_000;
        let world = phoenix_walk(seed.wrapping_mul(0xe703_7ed1_a0b4_28db) ^ 5, 500, limit, Company::Watched);
        assert!(world.hidden.is_empty());
        accepted += world.accepted;
        refused += world.refused;
        losses += world.losses.len();
        liquidations += world.desk.liquidations;
        top_ups += world.desk.top_ups;
        accrued += u64::from(world.desk.accrued > 0);
    }
    assert!(accepted > 10_000 && refused > 10_000 && losses > 10_000, "{accepted} {refused} {losses}");
    assert!(liquidations > 10_000 && top_ups > 10_000 && accrued > 500, "{liquidations} {top_ups} {accrued}");
}

/// The same walk with nobody syncing unless the walk happens to. Funding lost and made good
/// between two looks is never seen, which `unmet.rs` sets out. The walk measures it at every look,
/// holds it to its bound, and allows the weekly figure that much and no more.
#[test]
fn phoenix_never_loses_more_than_the_limit_with_strangers_at_every_step() {
    for seed in 0..4_000u64 {
        let limit = 5_000_000 + (seed % 79) * 5_000_000;
        phoenix_walk(seed.wrapping_mul(0xe703_7ed1_a0b4_28db) ^ 5, 500, limit, Company::Everyone);
    }
}

/// The purse, which knows only what tokens moved, against keys and shares changing at any step,
/// with nobody putting money into the account but the vault. Every walk checks it; this one is
/// where it bites, because only here is everything in the account the vault's from the first
/// step to the last.
#[test]
fn a_second_key_is_never_paid_more_than_its_share_of_the_cash_the_vault_got_back() {
    let (mut accrued, mut starts, mut key_opens) = (0, 0, 0);
    for seed in 0..4_000u64 {
        let limit = 5_000_000 + (seed % 79) * 5_000_000;
        let world = phoenix_walk(seed.wrapping_mul(0x9fb2_1c65_1e98_df25) ^ 3, 500, limit, Company::Keys);
        assert_eq!(world.desk.purse.direct, 0);
        accrued += u64::from(world.desk.accrued > 0);
        starts += world.desk.purse.starts;
        key_opens += world.desk.purse.legs;
    }
    assert!(accrued > 500 && starts > 4_000, "{accrued} {starts}");
    println!("{accrued} walks paid a share, {starts} shares started, {key_opens} Jupiter opens by a key with no share");
}

#[test]
fn every_seven_day_span_is_covered_with_phoenix_in_it() {
    for seed in 0..1_000u64 {
        let limit = 20_000_000;
        let world = phoenix_walk(seed.wrapping_mul(0x8ebc_6af0_9c88_c6e3) ^ 9, 600, limit, Company::Watched);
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

/// A vault with a Phoenix account, and the account as the program would read it: `collateral`
/// in it and one long in market 2 if `lots` is not zero, on which `funding` has been settled.
fn phoenix_vault() -> World {
    let mut world = World::new(100_000_000, 1_800_000_000);
    world.vault.rules.max_leverage_bps = 20 * LEVERAGE_ONE;
    world.register(0);
    world
}

fn account(collateral: u64, lots: i64, funding: i64) -> PhoenixSeen {
    let mut seen = PhoenixSeen { collateral: collateral as i64, ..Default::default() };
    if lots != 0 {
        seen.positions[0] = PhoenixPosition { asset: 2, base: lots, quote: -1_500_000 * lots, funding };
    }
    seen
}

/// 60 moved in and four SOL bought, for a fee of 0.21.
fn sixty_in_and_long(vault: &mut Vault) -> PhoenixSeen {
    vault.phoenix_booked(&account(0, 0, 0), &account(60_000_000, 0, 0), 60_000_000, 0, true);
    let after = account(59_790_000, 400, 0);
    vault.phoenix_booked(&account(60_000_000, 0, 0), &after, 0, 0, true);
    after
}

#[test]
fn money_moved_into_phoenix_is_at_risk_and_a_fee_is_a_loss() {
    let mut world = phoenix_vault();
    sixty_in_and_long(&mut world.vault);
    let vault = &world.vault;
    assert_eq!((vault.phoenix.book, vault.phoenix.reserved, vault.at_risk), (59_790_000, 59_790_000, 59_790_000));
    assert_eq!((vault.lost(), vault.room(), vault.funded.banked), (210_000, 40_000_000, -60_000_000));
    assert!(vault.check_phoenix_leverage(&account(59_790_000, 400, 0)).is_ok());
    // twenty times the book is 1,195.80 of entry cost, and 8 SOL cost 1,200
    assert!(vault.check_phoenix_leverage(&account(59_790_000, 800, 0)).is_err());
}

#[test]
fn collateral_added_by_anyone_else_is_never_in_the_book() {
    let mut world = phoenix_vault();
    let held = sixty_in_and_long(&mut world.vault);
    // the long is closed for 20 less, and somebody tops the account back up to where it was
    let closed = account(39_790_000, 0, 0);
    world.vault.phoenix_booked(&held, &closed, 0, 0, true);
    assert!(!world.vault.phoenix_sync(world.now, Some(&account(59_790_000, 0, 0))));
    assert_eq!((world.vault.phoenix.book, world.vault.lost()), (39_790_000, 20_210_000));

    // everything comes out: the vault's own 39.79 counts, the stranger's 20 is plain balance
    world.vault.phoenix_booked(&account(59_790_000, 0, 0), &account(0, 0, 0), 0, 59_790_000, true);
    let vault = &world.vault;
    assert_eq!((vault.at_risk, vault.lost(), vault.funded.banked), (0, 20_210_000, -20_210_000));
}

#[test]
fn a_win_left_in_phoenix_backs_nothing_new_until_it_fits_under_the_limit() {
    let mut world = phoenix_vault();
    world.vault.phoenix_booked(&account(0, 0, 0), &account(100_000_000, 0, 0), 100_000_000, 0, true);
    world.vault.phoenix_booked(&account(100_000_000, 0, 0), &account(150_000_000, 0, 0), 0, 0, true);
    // 50 was won. Nothing more is at risk and nothing is lost, but there is no room for it.
    assert_eq!((world.vault.phoenix.book, world.vault.at_risk, world.vault.room()), (150_000_000, 100_000_000, 0));
    assert!(world.vault.phoenix_cover().is_err());

    // 60 comes home: it pays down what was put in, and the rest of the book now fits
    world.vault.phoenix_booked(&account(150_000_000, 0, 0), &account(90_000_000, 0, 0), 0, 60_000_000, true);
    assert_eq!((world.vault.phoenix.reserved, world.vault.room()), (40_000_000, 60_000_000));
    world.vault.phoenix_cover().unwrap();
    let vault = &world.vault;
    assert_eq!((vault.phoenix.reserved, vault.at_risk, vault.room()), (90_000_000, 90_000_000, 10_000_000));
    assert_eq!(vault.lost(), 0);
}

#[test]
fn a_position_changed_by_somebody_else_writes_the_account_off_and_holds_what_is_left() {
    let mut world = phoenix_vault();
    sixty_in_and_long(&mut world.vault);
    // a liquidator closed it, leaving 5, and a top-up of 100 followed to make it look whole
    let now = world.now;
    assert!(world.vault.phoenix_sync(now, Some(&account(105_000_000, 0, 0))));
    let vault = &world.vault;
    assert_eq!((vault.phoenix.book, vault.phoenix.reserved, vault.lost()), (0, 0, 60_000_000));
    assert_eq!(vault.locked_until, now + WIPEOUT_LOCK);
    // whose the 105 is cannot be told. As much of it as the vault had counted there is held
    // at risk until it leaves; the rest was never the vault's to lose
    assert_eq!((vault.phoenix.held, vault.at_risk, vault.room()), (59_790_000, 59_790_000, 0));

    // looking again changes nothing, and does not lock again
    assert!(!world.vault.phoenix_sync(now + 3_600, Some(&account(105_000_000, 0, 0))));
    assert_eq!(world.vault.locked_until, now + WIPEOUT_LOCK);

    // 100 comes home. It is not proceeds, and what is held gives way last: 5 is still there
    // and still held. It is then lost as margin somewhere. It was booked when the account was
    // written off, and money is booked once.
    world.vault.phoenix_booked(&account(105_000_000, 0, 0), &account(5_000_000, 0, 0), 0, 100_000_000, true);
    assert_eq!((world.vault.phoenix.held, world.vault.funded.banked), (5_000_000, -60_000_000));
    world.vault.phoenix_sync(now + 7_200, Some(&account(0, 0, 0)));
    assert_eq!((world.vault.phoenix.held, world.vault.at_risk, world.vault.lost()), (0, 0, 60_000_000));
}

/// A liquidation comes in cuts, and anyone can have the program look between two of them.
/// Each look finds the position changed and less in the account. The stake is booked by the
/// first, and what later looks find gone was in that booking already.
#[test]
fn a_write_off_books_the_stake_once_however_many_looks_it_takes() {
    let mut world = phoenix_vault();
    sixty_in_and_long(&mut world.vault);
    let now = world.now;
    let looks = [(45_000_000, 300), (30_000_000, 200), (30_000_000, 200), (12_000_000, 100)];
    for (hour, (left, lots)) in looks.into_iter().enumerate() {
        world.vault.phoenix_sync(now + hour as i64 * 3_600, Some(&account(left, lots, 0)));
        let vault = &world.vault;
        assert_eq!((vault.lost(), vault.phoenix.held, vault.at_risk), (60_000_000, left, left));
    }
    // a top-up before the last cut adds nothing to what is held and takes nothing off the books
    world.vault.phoenix_sync(now + 4 * 3_600, Some(&account(500_000_000, 0, 0)));
    assert_eq!((world.vault.lost(), world.vault.phoenix.held), (60_000_000, 12_000_000));
}

/// What a write-off leaves in the account could be lost long after the week of the write-off.
/// So its booking does not age while it is there, and moves to the day the money goes.
#[test]
fn what_a_write_off_left_stays_booked_while_it_is_there_and_is_dated_the_day_it_goes() {
    let mut world = phoenix_vault();
    sixty_in_and_long(&mut world.vault);
    let now = world.now;
    world.vault.phoenix_sync(now, Some(&account(40_000_000, 200, 0)));
    assert_eq!((world.vault.lost(), world.vault.phoenix.held), (60_000_000, 40_000_000));

    // nine days on, the 20 that went has aged out and the 40 still there has not
    assert!(!world.vault.phoenix_sync(now + 9 * DAY, Some(&account(40_000_000, 200, 0))));
    assert_eq!((world.vault.lost(), world.vault.phoenix.held), (40_000_000, 40_000_000));

    // the rest of the position is liquidated and takes the 40 with it: no second booking,
    // and it counts for a week from this day
    assert!(world.vault.phoenix_sync(now + 9 * DAY, Some(&account(0, 0, 0))));
    assert_eq!((world.vault.lost(), world.vault.phoenix.held, world.vault.at_risk), (40_000_000, 0, 0));
    world.vault.refresh(now + 16 * DAY);
    assert_eq!(world.vault.lost(), 40_000_000);
    world.vault.refresh(now + 17 * DAY);
    assert_eq!(world.vault.lost(), 0);
}

#[test]
fn funding_settled_by_a_stranger_is_booked_from_the_position_not_from_the_balance() {
    let mut world = phoenix_vault();
    sixty_in_and_long(&mut world.vault);
    // 7 of funding was paid when a stranger's transfer of 30 settled it
    assert!(!world.vault.phoenix_sync(world.now, Some(&account(82_790_000, 400, -7_000_000))));
    let vault = &world.vault;
    assert_eq!((vault.phoenix.book, vault.lost(), vault.at_risk), (52_790_000, 7_210_000, 52_790_000));
    assert!(!vault.locked(world.now));

    // funding received the same way is the position's own gain
    world.vault.phoenix_sync(world.now, Some(&account(84_790_001, 400, -5_000_000)));
    assert_eq!((world.vault.phoenix.book, world.vault.phoenix.reserved), (54_790_000, 52_790_000));
}

#[test]
fn a_share_accrues_on_what_comes_home_above_the_mark_and_cannot_be_taken_back() {
    let mut world = phoenix_vault();
    world.replace_key(7);
    world.ask_share(2_500);
    world.vault.phoenix_booked(&account(0, 0, 0), &account(100_000_000, 0, 0), 100_000_000, 0, true);
    world.vault.phoenix_booked(&account(100_000_000, 0, 0), &account(140_000_000, 0, 0), 0, 0, true);
    // the gain is still in Phoenix: nothing is owed, and the terms cannot be changed against the key
    assert_eq!(world.vault.funded.owed, 0);
    assert!(world.vault.change_share(2_499).is_err());
    assert!(world.vault.replace_trader(Pubkey::new_from_array([8; 32])).is_err());
    world.vault.change_share(5_000).unwrap();

    // 110 of the 140 comes home: 10 above everything sent, at the share in force now
    world.vault.phoenix_booked(&account(140_000_000, 0, 0), &account(30_000_000, 0, 0), 0, 110_000_000, true);
    assert_eq!((world.vault.funded.banked, world.vault.funded.high, world.vault.funded.owed), (10_000_000, 10_000_000, 5_000_000));
    assert!(world.vault.keeps_owed(4_999_999).is_err() && world.vault.keeps_owed(5_000_000).is_ok());

    // the rest follows, and a top-up withdrawn with it earns nothing
    world.vault.phoenix_booked(&account(80_000_000, 0, 0), &account(0, 0, 0), 0, 80_000_000, true);
    assert_eq!((world.vault.funded.banked, world.vault.funded.owed), (40_000_000, 20_000_000));

    // with nothing left in Phoenix the share can come down; what is owed stays owed, and the
    // key cannot be replaced until it is paid
    world.vault.change_share(0).unwrap();
    assert_eq!(world.vault.funded.owed, 20_000_000);
    assert!(world.vault.replace_trader(Pubkey::new_from_array([8; 32])).is_err());
    world.vault.funded.owed = 0;
    world.vault.replace_trader(Pubkey::new_from_array([8; 32])).unwrap();
    assert_eq!(world.vault.funded, Funded::default());
}

#[test]
fn an_account_that_cannot_be_read_is_written_off_and_not_trusted_when_it_can_be_again() {
    let mut world = phoenix_vault();
    let held = sixty_in_and_long(&mut world.vault);
    let now = world.now;
    assert!(world.vault.phoenix_sync(now, None));
    let vault = &world.vault;
    assert_eq!((vault.lost(), vault.phoenix.book, vault.phoenix.held), (60_000_000, 0, 59_790_000));
    assert!(!vault.phoenix_idle(), "its position is remembered");
    assert!(!world.vault.phoenix_sync(now + 60, None), "nothing more to learn, and no second lock");

    // readable again and looking untouched: what happened in between is unknown, so the vault
    // locks again and what was held is dated afresh. It is all still there, and it was booked
    // when it was written off, so nothing is booked a second time
    assert!(world.vault.phoenix_sync(now + 120, Some(&held)));
    let vault = &world.vault;
    assert_eq!((vault.phoenix.book, vault.phoenix.held, vault.at_risk), (0, 59_790_000, 59_790_000));
    assert_eq!(vault.lost(), 60_000_000);
}

#[test]
fn collateral_of_another_kind_moving_inside_a_call_writes_a_way_out_off() {
    let mut world = phoenix_vault();
    let held = sixty_in_and_long(&mut world.vault);
    // the close shows a gain of 30, in a call in which something that is no position moved too
    world.vault.phoenix_booked(&held, &account(89_790_000, 0, 0), 0, 0, false);
    let vault = &world.vault;
    // no more is held than the vault had counted there: the 30 is not known to be its gain
    assert_eq!((vault.phoenix.book, vault.lost(), vault.phoenix.held), (0, 60_000_000, 59_790_000));
    assert!(!vault.locked(world.now));
}

/// The reviewer's case in small. 60 goes in, somebody else adds 100, three quarters of the long
/// are sold for a loss of 90 and the rest for a gain of 50. The book could hold 59.79 of the
/// 90, so somebody else's collateral bore 30.21, and the 50 makes that good first. What comes
/// home counted is 19.79, and the vault is down by exactly what the trading lost.
#[test]
fn a_loss_the_book_cannot_hold_is_made_good_before_any_gain_is_the_vaults() {
    let mut world = phoenix_vault();
    world.replace_key(7);
    world.ask_share(5_000);
    sixty_in_and_long(&mut world.vault);
    let topped = account(159_790_000, 400, 0);
    assert!(!world.vault.phoenix_sync(world.now, Some(&topped)));

    let cut = account(69_790_000, 100, 0);
    world.vault.phoenix_booked(&topped, &cut, 0, 0, true);
    assert_eq!((world.vault.phoenix.book, world.vault.lost()), (0, 60_000_000));

    let flat = account(119_790_000, 0, 0);
    world.vault.phoenix_booked(&cut, &flat, 0, 0, true);
    assert_eq!(world.vault.phoenix.book, 19_790_000);
    world.vault.phoenix_booked(&flat, &account(0, 0, 0), 0, 119_790_000, true);
    let vault = &world.vault;
    // a fee of 0.21, a loss of 90 and a gain of 50
    assert_eq!((vault.funded.banked, vault.funded.owed, vault.at_risk), (-40_210_000, 0, 0));

    // Again with 50 of somebody else's in the account: 10 goes in and a long loses 25. While
    // the 15 that was borne is outstanding the account is running on somebody else's money,
    // and nothing new may ride on it. A gain of 20 makes it good, and the rest is the vault's.
    world.vault.phoenix_booked(&account(50_000_000, 0, 0), &account(60_000_000, 0, 0), 10_000_000, 0, true);
    world.vault.phoenix_booked(&account(60_000_000, 0, 0), &account(60_000_000, 100, 0), 0, 0, true);
    world.vault.phoenix_booked(&account(60_000_000, 100, 0), &account(35_000_000, 100, 0), 0, 0, true);
    assert_eq!(world.vault.phoenix.book, 0);
    assert!(world.vault.phoenix_cover().is_err());
    world.vault.phoenix_booked(&account(35_000_000, 100, 0), &account(55_000_000, 100, 0), 0, 0, true);
    assert_eq!(world.vault.phoenix.book, 5_000_000);
    world.vault.phoenix_cover().unwrap();
}

/// After a write-off the account may hold money of the vault's that no book counts: what the
/// write-off left beyond what is held, and whatever the rest of a position makes. So it takes
/// no new risk, and nothing it makes is counted, until it has been emptied. Then the book
/// starts afresh.
#[test]
fn a_written_off_account_takes_no_new_risk_and_counts_nothing_until_it_is_emptied() {
    let mut world = phoenix_vault();
    sixty_in_and_long(&mut world.vault);
    assert!(world.vault.phoenix_sync(world.now, Some(&account(20_000_000, 100, 0))));

    // what is left of the long is closed at a gain of 30, which is nobody's on the books
    world.vault.phoenix_booked(&account(20_000_000, 100, 0), &account(50_000_000, 0, 0), 0, 0, true);
    let vault = &world.vault;
    assert_eq!((vault.phoenix.book, vault.phoenix.held, vault.room()), (0, 20_000_000, 20_000_000));
    assert!(world.vault.phoenix_cover().is_err(), "nothing new may ride on a written-off account");

    // all 50 comes home as plain balance, and with the account empty the book starts afresh
    world.vault.phoenix_booked(&account(50_000_000, 0, 0), &account(0, 0, 0), 0, 50_000_000, true);
    let vault = &world.vault;
    assert_eq!((vault.funded.banked, vault.at_risk, vault.phoenix.held, vault.lost()), (-60_000_000, 0, 0, 60_000_000));
    world.vault.phoenix_cover().unwrap();
    world.vault.phoenix_booked(&account(0, 0, 0), &account(10_000_000, 0, 0), 10_000_000, 0, true);
    world.vault.phoenix_booked(&account(10_000_000, 0, 0), &account(15_000_000, 0, 0), 0, 0, true);
    assert_eq!(world.vault.phoenix.book, 15_000_000);
}

/// The reckoning of a share is what has come home less what was sent, so it can only start
/// when nothing is out. Whatever was in Phoenix would otherwise come home as a gain.
#[test]
fn a_share_starts_only_with_nothing_of_the_vaults_in_phoenix() {
    let mut world = phoenix_vault();
    let second = Pubkey::new_from_array([7; 32]);
    world.vault.phoenix_booked(&account(0, 0, 0), &account(60_000_000, 0, 0), 60_000_000, 0, true);

    // naming a key with no share is instant, and giving it a share waits for the 60
    world.vault.replace_trader(second).unwrap();
    assert!(world.vault.change_share(5_000).is_err());
    world.vault.phoenix_booked(&account(60_000_000, 0, 0), &account(0, 0, 0), 0, 60_000_000, true);
    assert_eq!(world.vault.funded.owed, 0);
    world.vault.change_share(5_000).unwrap();
    assert_eq!((world.vault.funded.banked, world.vault.funded.high), (0, 0));

    // what a write-off left counts as something in Phoenix too, for a new share and for a new key
    world.vault.change_share(0).unwrap();
    sixty_in_and_long(&mut world.vault);
    assert!(world.vault.phoenix_sync(world.now, Some(&account(20_000_000, 0, 0))));
    assert!(world.vault.phoenix_idle() && world.vault.phoenix.held == 20_000_000);
    assert!(world.vault.change_share(5_000).is_err());
    world.vault.phoenix_booked(&account(20_000_000, 0, 0), &account(0, 0, 0), 0, 20_000_000, true);
    world.vault.change_share(5_000).unwrap();
    world.vault.change_share(6_000).unwrap();

    sixty_in_and_long(&mut world.vault);
    assert!(world.vault.phoenix_sync(world.now, Some(&account(20_000_000, 0, 0))));
    assert!(world.vault.replace_trader(Pubkey::new_from_array([8; 32])).is_err());
    world.vault.phoenix_booked(&account(20_000_000, 0, 0), &account(0, 0, 0), 0, 20_000_000, true);
    world.vault.replace_trader(Pubkey::new_from_array([8; 32])).unwrap();
    assert_eq!(world.vault.funded, Funded::default());
}

/// Walk seed 77 with strangers at every step, shrunk to its three moves. The vault's own money in
/// the account is gone and a position is still open on a stranger's collateral. The position pays
/// funding, which only the stranger's collateral can bear, and then receives more than it paid,
/// each settled by somebody else's transfer before the program looks. Over the stretch the
/// position made the difference, and that is what is the vault's: the program reads it from the
/// one running figure Phoenix keeps, and the record must not count as the vault's own the part
/// that only made the stranger whole.
#[test]
fn funding_received_makes_good_what_others_collateral_paid_before_any_of_it_is_the_vaults() {
    let mut world = phoenix_vault();
    world.desk.foreign = 600_000_000;
    world.desk.positions[1] = Position { base: 405, cost: 43_554_259, funding: 0, accrued: 0 };
    world.vault.phoenix.positions[0] = PhoenixPosition { asset: 1, base: 405, quote: -43_554_259, funding: 0 };

    world.desk.positions[1].accrued = -487_498;
    world.stranger_transfers(1);
    assert_eq!((world.desk.own, world.desk.foreign, world.desk.borne), (0, 599_512_503, 487_498));

    world.desk.positions[1].accrued = 837_406;
    world.stranger_transfers(1);
    assert_eq!((world.desk.own, world.desk.foreign, world.desk.borne), (349_908, 600_000_002, 0));

    world.phoenix_sync();
    assert_eq!(world.vault.phoenix.book, 349_908);
    world.check_phoenix();
}
