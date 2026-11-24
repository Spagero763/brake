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
    /// Close: vault token balance when the request was created.
    pub mark: u64,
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

/// Value of a position at `price` after the close fee, plus a little slack
/// for the price moving between the close request and its execution. Prices
/// and amounts in 6 dp.
pub fn proceeds_cap(long: bool, entry: u64, size: u64, collateral: u64, price: u64, fee_bps: u64) -> u64 {
    if entry == 0 {
        return 0;
    }
    let size = size as u128;
    let moved = size * price.abs_diff(entry) as u128 / entry as u128;
    let in_profit = (price > entry) == long;
    let value = if in_profit {
        collateral as u128 + moved
    } else {
        (collateral as u128).saturating_sub(moved)
    };
    let fee = size * fee_bps as u128 / 10_000;
    let slack = size * CLOSE_SLACK_BPS as u128 / 10_000;
    u64::try_from(value.saturating_sub(fee) + slack).unwrap_or(u64::MAX)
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

    pub fn check_open(&self, now: i64, collateral: u64) -> Result<()> {
        require!(self.pending.kind == PENDING_NONE, BrakeError::RequestPending);
        require!(!self.locked(now), BrakeError::Locked);
        require!(collateral <= self.room(), BrakeError::OverLimit);
        Ok(())
    }

    /// Leverage is judged against what was put in, not against what the
    /// position is worth now, so a losing position cannot be levered back up.
    pub fn check_leverage(&self, slot: usize, size_usd: u64, collateral: u64) -> Result<()> {
        let backing = self.perps[slot].cost.checked_add(collateral).ok_or(BrakeError::Overflow)?;
        require!(
            size_usd as u128 * LEVERAGE_ONE as u128 <= backing as u128 * self.rules.max_leverage_bps as u128,
            BrakeError::OverLeverage
        );
        Ok(())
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
                            let returned = seen.balance.saturating_sub(self.pending.mark).min(self.pending.cap);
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
