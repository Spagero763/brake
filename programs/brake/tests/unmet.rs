//! One thing the books are asked to guarantee and do not.
//!
//! Phoenix settles funding whenever anyone touches a trader account, and keeps a single running
//! total of it on the position. So when a position pays funding and then receives as much or more,
//! both settled by other people's transactions between two of this program's calls, the loss was
//! real and nothing is left on chain to book it from. The account ends no poorer than it started,
//! but a loss followed by a gain is still a loss everywhere else in these books.
//!
//! These tests say what should hold, and they fail as the program stands. They are left failing
//! until it is decided which way to settle it:
//!
//! - accept it and pin it. What goes unbooked is at most the funding received in the same stretch,
//!   and anyone can end a stretch by calling `phoenix_sync`. The walks in `accounting.rs` measure
//!   it as `unseen`.
//! - or write the whole account off whenever funding was settled outside a call. That makes both
//!   tests pass, and lets any stranger force a write-off with a one-unit collateral transfer.

use anchor_lang::prelude::Pubkey;
use brake::{constants::*, state::*};

const NOW: i64 = 1_800_000_000;
const LIMIT: u64 = 100_000_000;

fn vault() -> Vault {
    Vault {
        owner: Pubkey::default(),
        trader: Pubkey::default(),
        mint: Pubkey::default(),
        token: Pubkey::default(),
        bump: 0,
        authority_bump: 0,
        rules: Rules { weekly_loss: LIMIT, max_leverage_bps: 20 * LEVERAGE_ONE },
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

/// The account with `collateral` in it and nothing open.
fn flat(collateral: u64) -> PhoenixSeen {
    PhoenixSeen { collateral: collateral as i64, ..Default::default() }
}

/// The same with one long open, on which Phoenix shows `funding` settled so far.
fn long(collateral: u64, funding: i64) -> PhoenixSeen {
    let mut seen = flat(collateral);
    seen.positions[0] = PhoenixPosition { asset: 2, base: 1_000, quote: -1_500_000_000, funding };
    seen
}

/// 100 is moved in and a long opened. The long then pays 30 of funding and receives 40, each
/// settled by a stranger's one-unit collateral transfer, and only after that does anyone call
/// the program. The account shows 110 and two stray units, and a funding total of plus 10.
fn a_loss_made_good_unseen(vault: &mut Vault) {
    vault.phoenix_booked(&flat(0), &flat(100_000_000), 100_000_000, 0, true);
    vault.phoenix_booked(&flat(100_000_000), &long(100_000_000, 0), 0, 0, true);
    assert!(!vault.phoenix_sync(NOW + 3_600, Some(&long(110_000_002, 10_000_000))));
}

#[test]
fn a_funding_loss_made_good_before_the_next_call_is_booked() {
    let mut vault = vault();
    a_loss_made_good_unseen(&mut vault);
    assert!(vault.lost() >= 30_000_000, "30 of funding was paid and {} is booked", vault.lost() / 1_000_000);
}

#[test]
fn it_does_not_carry_the_account_past_the_weekly_limit() {
    let mut vault = vault();
    a_loss_made_good_unseen(&mut vault);
    // the long is closed at its entry price and all 110 comes home
    vault.phoenix_booked(&long(110_000_002, 10_000_000), &flat(110_000_002), 0, 0, true);
    vault.phoenix_booked(&flat(110_000_002), &flat(2), 0, 110_000_000, true);

    let lost_this_week = 30_000_000;
    assert!(
        lost_this_week + vault.room() <= LIMIT,
        "30 was lost this week and {} more may be staked under a limit of 100",
        vault.room() / 1_000_000
    );
}
