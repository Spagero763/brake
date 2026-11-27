use anchor_lang::prelude::*;

use crate::{constants::*, error::BrakeError};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct Rules {
    /// Most the vault may lose in any seven days, in token base units.
    pub weekly_loss: u64,
    /// 10_000 is 1x.
    pub max_leverage_bps: u32,
}

impl Rules {
    pub fn valid(&self) -> bool {
        self.weekly_loss > 0 && self.max_leverage_bps >= LEVERAGE_ONE
    }

    pub fn loosens(&self, current: &Rules) -> bool {
        self.weekly_loss > current.weekly_loss || self.max_leverage_bps > current.max_leverage_bps
    }

    pub fn tighter_of(a: &Rules, b: &Rules) -> Rules {
        Rules {
            weekly_loss: a.weekly_loss.min(b.weekly_loss),
            max_leverage_bps: a.max_leverage_bps.min(b.max_leverage_bps),
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct Perp {
    pub position: Pubkey,
    /// Collateral sent to this position and not yet returned or written off.
    pub cost: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct Bet {
    pub market: Pubkey,
    /// Stake paid into this market and not yet returned or written off.
    pub cost: u64,
    /// Outcome tokens this vault bought itself. Anyone can send more to its
    /// accounts, and only these count when money comes back.
    pub yes: u64,
    pub no: u64,
}

pub const PENDING_NONE: u8 = 0;
pub const PENDING_OPEN: u8 = 1;
pub const PENDING_CLOSE: u8 = 2;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct Pending {
    pub kind: u8,
    pub slot: u8,
    pub request: Pubkey,
    pub amount: u64,
    pub requested_at: i64,
    /// Open: size the position should have once the request has executed.
    pub expected_size: u64,
    /// Close: vault token balance when the request was created, moved since
    /// by whatever the program itself put in or took out. It goes below zero
    /// when more is taken out than was there, which only proceeds not yet
    /// booked can cover.
    pub mark: i64,
    /// Close: the most the position could fairly return. Anyone can send
    /// tokens to the vault, so what arrives is only believed up to this.
    pub cap: u64,
}

/// What the chain shows at the moment an instruction runs.
#[derive(Clone, Copy, Default, Debug)]
pub struct Seen {
    pub balance: u64,
    pub sizes: [u64; MAX_PERPS],
    /// When each position was last changed by Jupiter.
    pub updated: [i64; MAX_PERPS],
    pub request_live: bool,
}

/// What a position is worth at `price` before anything Jupiter takes on the
/// way out: its collateral, with the move since entry applied to its size.
/// Prices and amounts in 6 dp.
pub fn position_value(long: bool, entry: u64, size: u64, collateral: u64, price: u64) -> u64 {
    if entry == 0 {
        return 0;
    }
    let moved = size as u128 * price.abs_diff(entry) as u128;
    let value = if (price > entry) == long {
        collateral as u128 + moved / entry as u128
    } else {
        (collateral as u128).saturating_sub(moved.div_ceil(entry as u128))
    };
    u64::try_from(value).unwrap_or(u64::MAX)
}

/// The most a close could fairly return: the position's value less the close
/// fee and the borrow fee it owes, plus a little slack for the price moving
/// between the close request and its execution.
pub fn proceeds_cap(value: u64, size: u64, close_fee: u64, borrow_fee: u64) -> u64 {
    let slack = size as u128 * CLOSE_SLACK_BPS as u128 / 10_000;
    let net = value.saturating_sub(close_fee).saturating_sub(borrow_fee);
    u64::try_from(net as u128 + slack).unwrap_or(u64::MAX)
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub owner: Pubkey,
    pub trader: Pubkey,
    pub mint: Pubkey,
    pub token: Pubkey,
    pub bump: u8,
    pub authority_bump: u8,

    pub rules: Rules,
    pub queued: Rules,
    pub queued_at: i64,

    pub day: i64,
    pub losses: [u64; WINDOW],
    pub at_risk: u64,
    pub locked_until: i64,

    pub pending: Pending,
    pub perps: [Perp; MAX_PERPS],
    pub bets: [Bet; MAX_BETS],
}

impl Vault {
    pub fn may_trade(&self, signer: &Pubkey) -> bool {
        *signer == self.owner || *signer == self.trader
    }

    pub fn locked(&self, now: i64) -> bool {
        now < self.locked_until
    }

    pub fn lost(&self) -> u64 {
        self.losses.iter().fold(0u64, |sum, day| sum.saturating_add(*day))
    }

    /// How much more may be put at risk right now.
    pub fn room(&self) -> u64 {
        self.rules.weekly_loss.saturating_sub(self.lost().saturating_add(self.at_risk))
    }

    /// What every new position and every stake must pass: no request waiting,
    /// since a liquidation behind one is not seen until it is gone, no lock,
    /// and room under the limit.
    pub fn check_open(&self, now: i64, collateral: u64) -> Result<()> {
        require!(self.pending.kind == PENDING_NONE, BrakeError::RequestPending);
        require!(!self.locked(now), BrakeError::Locked);
        require!(collateral <= self.room(), BrakeError::OverLimit);
        Ok(())
    }

    /// Leverage is judged against what backs the position: the lesser of what
    /// was put in and what that is worth now, plus the new collateral less
    /// what Jupiter takes from it on the way in. A losing position cannot be
    /// levered back up, and a winning one earns no extra size.
    pub fn check_leverage(&self, slot: usize, size_usd: u64, value: u64, collateral: u64, fee: u64) -> Result<()> {
        let haircut = (collateral as u128 * ENTRY_HAIRCUT_BPS as u128).div_ceil(10_000) as u64;
        let added = collateral.saturating_sub(haircut).saturating_sub(fee);
        let backing = self.perps[slot].cost.min(value).checked_add(added).ok_or(BrakeError::Overflow)?;
        require!(
            size_usd as u128 * LEVERAGE_ONE as u128 <= backing as u128 * self.rules.max_leverage_bps as u128,
            BrakeError::OverLeverage
        );
        Ok(())
    }

    /// A pending close measures what came back as the balance less its mark,
    /// so the mark moves with every token the program itself puts in or takes
    /// out. An open is told from a refund without reading the balance.
    pub fn balance_moved(&mut self, before: u64, after: u64) {
        if self.pending.kind == PENDING_CLOSE {
            let mark = self.pending.mark as i128 + after as i128 - before as i128;
            self.pending.mark = mark.clamp(i64::MIN as i128, i64::MAX as i128) as i64;
        }
    }

    pub fn slot_of(&self, position: &Pubkey) -> Option<usize> {
        self.perps.iter().position(|p| p.cost > 0 && p.position == *position)
    }

    pub fn free_slot(&self) -> Option<usize> {
        self.perps.iter().position(|p| p.cost == 0)
    }

    /// Applies queued rules that have waited long enough and drops loss days
    /// that have aged out of the window.
    pub fn refresh(&mut self, now: i64) {
        if self.queued_at != 0 && now >= self.queued_at {
            self.rules = self.queued;
            self.queued = Rules::default();
            self.queued_at = 0;
        }
        let today = now.div_euclid(DAY);
        if today > self.day {
            let gap = (today - self.day).min(WINDOW as i64);
            for step in 1..=gap {
                let index = (self.day + step).rem_euclid(WINDOW as i64) as usize;
                self.losses[index] = 0;
            }
            self.day = today;
        }
    }

    /// Tightening takes effect now and cancels anything queued. Loosening waits.
    pub fn request_rules(&mut self, wanted: Rules, now: i64) {
        if wanted.loosens(&self.rules) {
            self.rules = Rules::tighter_of(&self.rules, &wanted);
            self.queued = wanted;
            self.queued_at = now + LOOSEN_DELAY;
        } else {
            self.rules = wanted;
            self.queued = Rules::default();
            self.queued_at = 0;
        }
    }

    pub fn put_at_risk(&mut self, slot: usize, position: Pubkey, amount: u64) {
        self.perps[slot].position = position;
        self.perps[slot].cost = self.perps[slot].cost.saturating_add(amount);
        self.at_risk = self.at_risk.saturating_add(amount);
    }

    pub fn bet_of(&self, market: &Pubkey) -> Option<usize> {
        self.bets.iter().position(|b| b.market == *market && b.market != Pubkey::default())
    }

    pub fn free_bet(&self) -> Option<usize> {
        self.bets.iter().position(|b| b.market == Pubkey::default())
    }

    pub fn stake(&mut self, slot: usize, market: Pubkey, yes: bool, paid: u64, tokens: u64) {
        let bet = &mut self.bets[slot];
        bet.market = market;
        bet.cost = bet.cost.saturating_add(paid);
        if yes {
            bet.yes = bet.yes.saturating_add(tokens);
        } else {
            bet.no = bet.no.saturating_add(tokens);
        }
        self.at_risk = self.at_risk.saturating_add(paid);
    }

    /// `sold` tokens of one side fetched `returned`. Only the share that came
    /// from tokens this vault bought is counted.
    pub fn bet_sold(&mut self, slot: usize, yes: bool, sold: u64, returned: u64) {
        let bet = &mut self.bets[slot];
        let held = if yes { &mut bet.yes } else { &mut bet.no };
        let ours = sold.min(*held);
        *held -= ours;
        let counted = if sold == 0 { 0 } else { (returned as u128 * ours as u128 / sold as u128) as u64 };
        self.bet_returned(slot, counted);
    }

    /// `pairs` of one YES and one NO were handed in for `returned`. A pair
    /// counts only when both of its tokens were bought by this vault.
    pub fn bet_redeemed(&mut self, slot: usize, pairs: u64, returned: u64) {
        let bet = &mut self.bets[slot];
        let yes = pairs.min(bet.yes);
        let no = pairs.min(bet.no);
        bet.yes -= yes;
        bet.no -= no;
        let ours = yes.min(no);
        let counted = if pairs == 0 { 0 } else { (returned as u128 * ours as u128 / pairs as u128) as u64 };
        self.bet_returned(slot, counted);
    }

    /// A resolved market pays one unit for each winning token.
    pub fn bet_claimed(&mut self, slot: usize, yes_won: bool, returned: u64) {
        let bet = &mut self.bets[slot];
        let winning = if yes_won { bet.yes } else { bet.no };
        bet.yes = 0;
        bet.no = 0;
        self.bet_returned(slot, returned.min(winning));
    }

    pub fn bet_written_off(&mut self, slot: usize) {
        self.bets[slot].yes = 0;
        self.bets[slot].no = 0;
        self.bet_returned(slot, 0);
    }

    /// Money coming back from a bet first pays down its stake. Whatever stake
    /// is left when none of its tokens are held any more is the loss.
    fn bet_returned(&mut self, slot: usize, returned: u64) {
        let recovered = returned.min(self.bets[slot].cost);
        self.bets[slot].cost -= recovered;
        self.at_risk = self.at_risk.saturating_sub(recovered);
        if self.bets[slot].yes == 0 && self.bets[slot].no == 0 {
            let lost = self.bets[slot].cost;
            self.book_loss(lost);
            self.at_risk = self.at_risk.saturating_sub(lost);
            self.bets[slot] = Bet::default();
        }
    }

    fn release(&mut self, slot: usize, amount: u64) {
        let amount = amount.min(self.perps[slot].cost);
        self.perps[slot].cost -= amount;
        self.at_risk = self.at_risk.saturating_sub(amount);
        if self.perps[slot].cost == 0 {
            self.perps[slot].position = Pubkey::default();
        }
    }

    fn book_loss(&mut self, loss: u64) {
        let index = self.day.rem_euclid(WINDOW as i64) as usize;
        self.losses[index] = self.losses[index].saturating_add(loss);
    }

    fn lock(&mut self, now: i64) {
        self.locked_until = self.locked_until.max(now + WIPEOUT_LOCK);
    }

    /// Brings the books in line with what happened outside this program: a
    /// keeper executing or refunding a request, or a liquidation. Returns true
    /// if anything was learned, in which case the caller must stop and let the
    /// new state be saved before any trade is judged against it.
    pub fn reconcile(&mut self, now: i64, seen: &Seen) -> bool {
        self.refresh(now);
        let mut learned = false;
        let mut waiting = None;

        if self.pending.kind != PENDING_NONE {
            let slot = self.pending.slot as usize;
            if seen.request_live {
                waiting = Some(slot);
            } else {
                match self.pending.kind {
                    PENDING_OPEN => {
                        // Execution comes at least a second after the request
                        // and stamps the position; a refund leaves it alone.
                        let touched = seen.updated[slot] > self.pending.requested_at;
                        let size = seen.sizes[slot];
                        if !touched {
                            self.release(slot, self.pending.amount);
                        } else if size != 0 && size < self.pending.expected_size {
                            // The position was liquidated while the request
                            // waited, and the request then opened a fresh one
                            // at the same address. Everything put in before
                            // this request is gone.
                            let gone = self.perps[slot].cost.saturating_sub(self.pending.amount);
                            self.book_loss(gone);
                            self.release(slot, gone);
                            self.lock(now);
                        }
                    }
                    _ => {
                        if seen.sizes[slot] == 0 {
                            let cost = self.perps[slot].cost;
                            let arrived = (seen.balance as i128 - self.pending.mark as i128).max(0);
                            let returned = u64::try_from(arrived).unwrap_or(u64::MAX).min(self.pending.cap);
                            self.book_loss(cost.saturating_sub(returned));
                            self.release(slot, cost);
                            if returned < cost / WIPEOUT_DIVISOR {
                                self.lock(now);
                            }
                        }
                    }
                }
                self.pending = Pending::default();
                learned = true;
            }
        }

        for slot in 0..MAX_PERPS {
            if waiting == Some(slot) || self.perps[slot].cost == 0 {
                continue;
            }
            // Only this program can ask to close a position, so one that is
            // gone without such a request was liquidated and returned nothing.
            if seen.sizes[slot] == 0 {
                let cost = self.perps[slot].cost;
                self.book_loss(cost);
                self.release(slot, cost);
                self.lock(now);
                learned = true;
            }
        }
        learned
    }
}

#[event]
pub struct VaultOpened {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub rules: Rules,
}

#[event]
pub struct RulesChanged {
    pub vault: Pubkey,
    pub rules: Rules,
    pub queued: Rules,
    pub queued_at: i64,
}

#[event]
pub struct Requested {
    pub vault: Pubkey,
    pub position: Pubkey,
    pub request: Pubkey,
    pub opening: bool,
    pub collateral: u64,
    pub at_risk: u64,
}

#[event]
pub struct Staked {
    pub vault: Pubkey,
    pub market: Pubkey,
    pub paid: u64,
    pub at_risk: u64,
}

#[event]
pub struct Returned {
    pub vault: Pubkey,
    pub market: Pubkey,
    pub returned: u64,
    pub lost: u64,
    pub at_risk: u64,
}

#[event]
pub struct Settled {
    pub vault: Pubkey,
    pub lost: u64,
    pub at_risk: u64,
    pub locked_until: i64,
}
