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

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct PhoenixPosition {
    pub asset: u64,
    pub base: i64,
    /// What the position cost to enter, signed against `base`.
    pub quote: i64,
    /// Funding Phoenix has settled on the position since it was opened.
    pub funding: i64,
}

impl PhoenixPosition {
    pub fn open(&self) -> bool {
        self.base != 0 || self.quote != 0
    }

    fn same(&self, other: &Self) -> bool {
        self.asset == other.asset && self.base == other.base && self.quote == other.quote
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct Phoenix {
    /// The vault's trader account at Phoenix. None until one is registered.
    pub trader: Pubkey,
    /// Where the authority holds the token Phoenix takes as collateral, on its way in and out.
    pub token: Pubkey,
    /// Moved in and not yet returned or written off. Counted in `at_risk`.
    pub reserved: u64,
    /// What this program can account for of the collateral in the trader account: what it moved
    /// in, less what it took out, plus what its own calls and the positions' funding changed.
    /// Anyone can add collateral to the account, and nothing above this is ever counted.
    pub book: u64,
    /// What a write-off found still in the account, up to what the vault had counted there, and
    /// has not left it since. Whether it is the vault's can no longer be told, so it stays in
    /// `at_risk` until it is out. Its loss is booked already, in the losses of `held_day`.
    pub held: u64,
    /// The positions as this program last left them.
    pub positions: [PhoenixPosition; MAX_PHOENIX],
    /// The account could not be read the last time this program looked. Calls may have gone
    /// out unread since, so nothing it shows when it can be read again is taken on trust.
    pub blind: bool,
    /// The day whose losses carry what is `held`.
    pub held_day: i64,
    /// Losses the book could not hold, so that something else in the account bore them. What
    /// the account makes afterwards goes to making this good before any of it is the vault's.
    /// `BORNE_UNKNOWN` after a write-off, which cannot measure it.
    pub borne: u64,
}

impl Phoenix {
    pub fn registered(&self) -> bool {
        self.trader != Pubkey::default()
    }
}

/// The trader account at the moment an instruction reads it.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct PhoenixSeen {
    pub collateral: i64,
    pub flags: u32,
    /// Open positions in order of asset.
    pub positions: [PhoenixPosition; MAX_PHOENIX],
    /// More positions are open than the vault keeps track of.
    pub crowded: bool,
}

impl PhoenixSeen {
    /// Whether every position in `after` is one of these, on the same side and no larger.
    pub fn reduced_to(&self, after: &PhoenixSeen) -> bool {
        !after.crowded
            && after.positions.iter().filter(|p| p.open()).all(|p| {
                self.positions.iter().any(|was| {
                    was.asset == p.asset
                        && was.open()
                        && (was.base > 0) == (p.base > 0)
                        && p.base.unsigned_abs() <= was.base.unsigned_abs()
                })
            })
    }
}

/// A second key can be given a share of what its trading on Phoenix brings home.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug, InitSpace)]
pub struct Funded {
    pub share_bps: u16,
    /// Share accrued and not yet paid. No instruction takes the token balance below it.
    pub owed: u64,
    /// What Phoenix has returned, as counted, less what was sent. Money still there counts as
    /// nothing, so a gain is only a gain once the stake that made it is home too.
    pub banked: i64,
    /// The most `banked` has been. A share accrues on a rise above it.
    pub high: i64,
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

    pub phoenix: Phoenix,
    pub funded: Funded,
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

    /// How many Jupiter accounts an instruction that reconciles must be shown.
    pub fn watched(&self) -> usize {
        let open = self.perps.iter().filter(|p| p.cost > 0).count();
        open + usize::from(self.pending.kind != PENDING_NONE)
    }

    /// Whatever the vault owes its second key stays in its token account.
    pub fn keeps_owed(&self, balance: u64) -> Result<()> {
        require!(balance >= self.funded.owed, BrakeError::ShareReserved);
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
            // What a write-off left in Phoenix is booked once, and stays booked while it is there.
            if self.phoenix.held > 0 && today - self.phoenix.held_day >= WINDOW as i64 {
                self.book_loss(self.phoenix.held);
                self.phoenix.held_day = today;
            }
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

    /// Nothing of the vault's is in Phoenix, so nothing there is still to be won, lost or shared.
    pub fn phoenix_idle(&self) -> bool {
        self.phoenix.book == 0 && self.phoenix.reserved == 0 && self.phoenix.positions.iter().all(|p| !p.open())
    }

    /// Whatever the book has fallen below what was reserved is lost.
    fn phoenix_reckon(&mut self) {
        let lost = self.phoenix.reserved.saturating_sub(self.phoenix.book);
        if lost > 0 {
            self.book_loss(lost);
            self.phoenix.reserved -= lost;
            self.at_risk = self.at_risk.saturating_sub(lost);
        }
    }

    /// Idle, and nothing a write-off left is still there either.
    pub fn phoenix_clear(&self) -> bool {
        self.phoenix_idle() && self.phoenix.held == 0
    }

    /// Nothing of the vault's is out on any venue, nor on its way there.
    pub fn nothing_at_risk(&self) -> bool {
        self.phoenix_clear() && self.at_risk == 0 && self.pending.kind == PENDING_NONE
    }

    /// What is held was booked lost when it was written off, and money is booked once. So
    /// this adds nothing: it moves the booking of `amount` of it to today, to count for a
    /// whole window from the day that money left or may have left.
    fn phoenix_redate(&mut self, amount: u64) {
        let from = self.phoenix.held_day.rem_euclid(WINDOW as i64) as usize;
        self.losses[from] = self.losses[from].saturating_sub(amount);
        self.book_loss(amount);
    }

    /// Moves the book by the account's own result. A loss the book cannot hold was borne by
    /// whatever else is in the account. It is carried, and a later gain makes it good before
    /// any of that gain is the vault's.
    fn phoenix_result(&mut self, result: i128) {
        if result >= 0 {
            let gain = u64::try_from(result).unwrap_or(u64::MAX);
            let repaid = gain.min(self.phoenix.borne);
            if self.phoenix.borne != BORNE_UNKNOWN {
                self.phoenix.borne -= repaid;
            }
            self.phoenix.book = self.phoenix.book.saturating_add(gain - repaid);
            return;
        }
        let loss = u64::try_from(-result).unwrap_or(u64::MAX);
        let over = loss.saturating_sub(self.phoenix.book);
        self.phoenix.book -= loss - over;
        self.phoenix.borne = self.phoenix.borne.saturating_add(over);
    }

    /// The book, and then what is held, can be no more than the account has. What is held
    /// gives way last, and only as far as the account can no longer hold it. Whether that part
    /// came home or was lost, and when, cannot be told, so its booking is dated today.
    fn phoenix_fit(&mut self, seen: &PhoenixSeen) {
        let there = seen.collateral.max(0) as u64;
        self.phoenix.book = self.phoenix.book.min(there);
        self.phoenix_reckon();
        let out = self.phoenix.held.saturating_sub(there - self.phoenix.book);
        self.phoenix_redate(out);
        self.phoenix.held -= out;
        self.at_risk = self.at_risk.saturating_sub(out);
        // An empty account has nothing left in it that bore a loss or is owed one.
        if there == 0 && !seen.crowded && seen.positions.iter().all(|p| !p.open()) {
            self.phoenix.borne = 0;
        }
    }

    /// Stops counting anything in the account, when what is left of the vault's in it cannot be
    /// told. What was reserved is booked as lost, once. As much of it, and of what was held
    /// before, as the account still has is held at risk until it leaves. What was held before
    /// may have gone and been replaced since, so its booking moves to today. How much of the
    /// loss somebody else's collateral bore cannot be told either, so nothing the account makes
    /// from here on is counted, and it takes no new risk, until it has been emptied.
    fn phoenix_write_off(&mut self, seen: Option<&PhoenixSeen>) {
        let Phoenix { reserved, held, .. } = self.phoenix;
        self.phoenix.borne = BORNE_UNKNOWN;
        self.phoenix_redate(held);
        self.book_loss(reserved);
        let counted = reserved.saturating_add(held);
        let left = match seen {
            Some(seen) => counted.min(seen.collateral.max(0) as u64),
            None => counted,
        };
        self.at_risk = self.at_risk.saturating_sub(counted).saturating_add(left);
        self.phoenix.held = left;
        self.phoenix.held_day = self.day;
        self.phoenix.reserved = 0;
        self.phoenix.book = 0;
    }

    /// Brings the Phoenix book in line with what happened to the trader account outside this
    /// program's calls. `None` is an account that cannot be read. Returns true if it locked, in
    /// which case an instruction that adds risk must stop and let that be saved.
    pub fn phoenix_sync(&mut self, now: i64, seen: Option<&PhoenixSeen>) -> bool {
        if !self.phoenix.registered() {
            return false;
        }
        self.refresh(now);
        let blind = std::mem::replace(&mut self.phoenix.blind, seen.is_none());
        let kept = self.phoenix.positions;
        let moved = |s: &PhoenixSeen| s.crowded || s.positions.iter().zip(&kept).any(|(shown, was)| !shown.same(was));
        let Some(shown) = seen.filter(|s| !blind && !moved(s)) else {
            // Only this program can trade the account, so a position that is gone or different
            // was liquidated, taken over, closed against another trader or settled with its
            // market. The account does not say at what price and its balance can be topped up,
            // so nothing in it is counted any more. An account that cannot be read keeps the
            // positions it was last seen with, so that the vault does not pass for one with
            // nothing there, and once it can be read again the worst is assumed of the time
            // it could not.
            let news = match seen {
                Some(seen) => blind || self.phoenix.book > 0 || kept.iter().zip(&seen.positions).any(|(was, shown)| !shown.same(was)),
                None => self.phoenix.book > 0,
            };
            if news {
                self.phoenix_write_off(seen);
                self.lock(now);
            }
            if let Some(seen) = seen {
                self.phoenix.positions = seen.positions;
                self.phoenix_fit(seen);
            }
            return news;
        };
        // Funding is settled by whoever touches the account next, a stranger included. Phoenix
        // keeps the running total on the position itself, where nobody can add to it.
        let mut funding = 0;
        for (was, is) in self.phoenix.positions.iter_mut().zip(&shown.positions) {
            funding += is.funding as i128 - was.funding as i128;
            was.funding = is.funding;
        }
        self.phoenix_result(funding);
        self.phoenix_fit(shown);
        false
    }

    /// Books one of this program's own Phoenix calls. `sent` went in and `paid` came out during
    /// it; whatever else the collateral moved by is the account's own result: realised profit
    /// and loss, fees and funding. Money coming out first pays down what was put in, and counts
    /// at most up to the book. If anything but positions changed in the account (`clean` is
    /// false), its result cannot be told from somebody else's collateral, and it is written off.
    pub fn phoenix_booked(&mut self, before: &PhoenixSeen, after: &PhoenixSeen, sent: u64, paid: u64, clean: bool) {
        self.phoenix.reserved = self.phoenix.reserved.saturating_add(sent);
        self.at_risk = self.at_risk.saturating_add(sent);
        let mut counted = 0;
        if clean {
            // what was sent is the vault's own from the start, and is no result of the account's
            self.phoenix.book = self.phoenix.book.saturating_add(sent);
            self.phoenix_result(after.collateral as i128 - before.collateral as i128 + paid as i128 - sent as i128);
            counted = paid.min(self.phoenix.book);
            let recovered = counted.min(self.phoenix.reserved);
            self.phoenix.reserved -= recovered;
            self.at_risk = self.at_risk.saturating_sub(recovered);
            self.phoenix.book -= counted;
        } else {
            self.phoenix_write_off(Some(after));
        }
        self.phoenix_fit(after);
        self.phoenix.positions = after.positions;
        self.bank(counted as i128 - sent as i128);
    }

    /// Raising a share already in force is instant. Lowering it takes from the second key, so
    /// it waits until nothing of the vault's is in Phoenix: by then the share of every gain has
    /// accrued at the old rate, and what has accrued cannot be touched.
    ///
    /// A share coming into force starts the reckoning from nothing, and this is the only place
    /// a reckoning starts. Whatever was in Phoenix at that moment would come home as a gain, so
    /// nothing may be: no book, nothing reserved, nothing held, no position. Nor may anything be
    /// at risk elsewhere: a key with no share may open on Jupiter, and a leg it opened there
    /// before its share would be the unpaid half of a hedge whose other half is paid.
    pub fn change_share(&mut self, share_bps: u16) -> Result<()> {
        require!(share_bps <= SHARE_ONE, BrakeError::InvalidShare);
        require!(share_bps == 0 || self.trader != self.owner, BrakeError::InvalidShare);
        let was = self.funded.share_bps;
        // What a write-off left needs no wait here: it is booked as lost already and comes home
        // as plain balance, so nothing of it can accrue at either rate.
        require!(share_bps >= was || self.phoenix_idle(), BrakeError::ShareLocked);
        if was == 0 && share_bps > 0 {
            require!(self.nothing_at_risk(), BrakeError::ShareLocked);
            self.funded.banked = 0;
            self.funded.high = 0;
        }
        self.funded.share_bps = share_bps;
        Ok(())
    }

    /// Instant while the key has no share: the new key has none either, and can be given one
    /// only through `change_share`. A key with a share has a claim on what its trading brings
    /// home, so it is replaced only once the vault has nothing left in Phoenix, which means
    /// every gain has been counted, and once it has been paid.
    pub fn replace_trader(&mut self, trader: Pubkey) -> Result<()> {
        if trader == self.trader {
            return Ok(());
        }
        require!(self.funded.owed == 0, BrakeError::ShareOwed);
        require!(self.funded.share_bps == 0 || self.phoenix_clear(), BrakeError::ShareLocked);
        self.trader = trader;
        self.funded = Funded::default();
        Ok(())
    }

    /// The share is reckoned on cash: a rise of what has come home above the most it has been.
    fn bank(&mut self, moved: i128) {
        let banked = self.funded.banked as i128 + moved;
        self.funded.banked = banked.clamp(i64::MIN as i128, i64::MAX as i128) as i64;
        let above = self.funded.banked as i128 - self.funded.high as i128;
        if above > 0 {
            let share = above as u128 * self.funded.share_bps as u128 / SHARE_ONE as u128;
            self.funded.owed = self.funded.owed.saturating_add(u64::try_from(share).unwrap_or(u64::MAX));
            self.funded.high = self.funded.banked;
        }
    }

    /// Winnings left in the account back whatever is opened next. So before risk is added there,
    /// everything in the book has to fit under the limit, and is then counted in full.
    pub fn phoenix_cover(&mut self) -> Result<()> {
        // An account that lost more than the vault had in it is running on somebody else's
        // collateral, and one that was written off may hold money of the vault's that no book
        // counts. Nothing new rides on either: the loss is made good first, or the account is
        // emptied, which starts the book afresh.
        require!(self.phoenix.borne == 0, BrakeError::PhoenixOverdrawn);
        let extra = self.phoenix.book.saturating_sub(self.phoenix.reserved);
        require!(extra <= self.room(), BrakeError::PhoenixExcess);
        self.phoenix.reserved += extra;
        self.at_risk = self.at_risk.saturating_add(extra);
        Ok(())
    }

    /// What the open positions cost to enter may not exceed the cap times the book. Collateral
    /// anyone else put in the account backs nothing.
    pub fn check_phoenix_leverage(&self, seen: &PhoenixSeen) -> Result<()> {
        require!(!seen.crowded, BrakeError::NoFreeSlot);
        let entered: u128 = seen.positions.iter().map(|p| p.quote.unsigned_abs() as u128).sum();
        require!(
            entered * LEVERAGE_ONE as u128 <= self.phoenix.book as u128 * self.rules.max_leverage_bps as u128,
            BrakeError::OverLeverage
        );
        Ok(())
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

#[event]
pub struct PhoenixBooked {
    pub vault: Pubkey,
    pub collateral: i64,
    pub book: u64,
    pub reserved: u64,
    pub lost: u64,
    pub at_risk: u64,
    pub owed: u64,
}

#[event]
pub struct SharePaid {
    pub vault: Pubkey,
    pub trader: Pubkey,
    pub amount: u64,
}
