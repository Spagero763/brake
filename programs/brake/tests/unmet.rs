//! One thing the books are asked to guarantee and do not.
//!
//! Phoenix settles funding whenever anyone touches a trader account, and keeps a single running
//! total of it on the position. So when a position pays funding and then receives as much or more,
//! both settled by other people's transactions between two of this program's calls, the loss was
//! real and nothing is left on chain to book it from. The account ends no poorer than it started,
//! but a loss followed by a gain is still a loss everywhere else in these books.
//!
//! These tests pin that gap with every figure written out. What goes unbooked is at most the
//! funding received in the same stretch, and anyone can end a stretch by calling `phoenix_sync`.
//! The walks in `accounting.rs` measure it as `unseen` and hold it to that bound.
//!
//! The one way found to book it gross is to write the whole account off whenever funding was
//! settled outside a call. That would let any stranger force a write-off with a one-unit
//! collateral transfer, so it is not done.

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
fn funding_paid_and_made_good_before_the_next_look_is_not_booked() {
    let mut vault = vault();
    a_loss_made_good_unseen(&mut vault);
    assert_eq!(vault.lost(), 0, "30 of funding was paid and made good, and nothing on chain says so");
}

#[test]
fn so_the_whole_limit_is_free_again_once_the_money_is_home() {
    let mut vault = vault();
    a_loss_made_good_unseen(&mut vault);
    // the long is closed at its entry price and all 110 comes home
    vault.phoenix_booked(&long(110_000_002, 10_000_000), &flat(110_000_002), 0, 0, true);
    vault.phoenix_booked(&flat(110_000_002), &flat(2), 0, 110_000_000, true);

    // Read gross, 30 was lost this week and 100 more may be staked: 130 under a limit of 100.
    // In cash the vault has 10 more than it sent.
    assert_eq!(vault.room(), LIMIT);
    assert_eq!(vault.lost(), 0);
}
