//! The Phoenix perps calls a program-owned account can make, and the one account it reads back.
//! Phoenix publishes no interface file. Tags, argument order and account order are those of its
//! public client, and every offset below is checked against the deployed binary in the tests.

use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::{invoke, invoke_signed},
    },
};

use crate::{
    constants::MAX_PHOENIX,
    state::{PhoenixPosition, PhoenixSeen},
};

pub const ID: Pubkey = pubkey!("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
pub const LOG_AUTHORITY: Pubkey = pubkey!("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS");
pub const GLOBAL_CONFIG: Pubkey = pubkey!("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ");

/// Ember wraps the vault's token one for one into the token Phoenix takes as collateral. It keeps
/// one state and one token account for this exchange, at `[ID, "state"]` and `[ID, "vault"]`.
pub const EMBER: Pubkey = pubkey!("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");
pub const EMBER_STATE: Pubkey = pubkey!("6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz");
pub const EMBER_VAULT: Pubkey = pubkey!("FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq");

const REGISTER_TRADER: [u8; 8] = [75, 243, 224, 167, 1, 5, 51, 32];
const DEPOSIT_FUNDS: [u8; 8] = [202, 39, 52, 211, 53, 20, 250, 88];
const WITHDRAW_FUNDS: [u8; 8] = [241, 36, 29, 111, 208, 31, 104, 217];
const PLACE_MARKET_ORDER: [u8; 8] = [90, 118, 192, 252, 192, 99, 39, 145];
const EMBER_DEPOSIT: [u8; 8] = [242, 35, 198, 137, 82, 225, 242, 182];
const EMBER_WITHDRAW: [u8; 8] = [183, 18, 70, 156, 148, 109, 161, 34];

const TRADER_TAG: [u8; 8] = [41, 97, 73, 105, 110, 214, 112, 9];
const TRADER_AUTHORITY: usize = 56;
const TRADER_COLLATERAL: usize = 88;
const TRADER_FLAGS: usize = 96;
const TRADER_POSITION_AUTHORITY: usize = 120;
const TRADER_PORTFOLIO: usize = 154;
const TRADER_ENTRY_COUNT: usize = 224;
const TRADER_ENTRIES: usize = 240;

const ENTRY_LEN: usize = 40;
const ENTRY_BASE: usize = 8;
const ENTRY_QUOTE: usize = 16;
const ENTRY_FUNDING: usize = 33;

/// Entries keyed below this are perp positions. The rest of the map holds collateral of other
/// kinds, native SOL among them, which anyone can add to.
const POSITION_KEYS: u32 = 0xFF00_0000;

/// Phoenix registers an account without this and three other capabilities, and only a key
/// Phoenix holds can grant them.
pub const CAN_DEPOSIT: u32 = 1 << 4;

/// The fewest positions Phoenix's own onboarding registers an account for.
const MAX_POSITIONS: u32 = 32;

const IMMEDIATE_OR_CANCEL: u8 = 2;
const BID: u8 = 0;
const ASK: u8 = 1;
const ABORT_SELF_TRADE: u8 = 0;
const REDUCE_ONLY: u8 = 128;

/// The cross-margin account of the first portfolio, the only one Phoenix activates.
pub fn trader_address(authority: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"trader", authority.as_ref(), &[0, 0]], &ID).0
}

fn rw(key: &Pubkey) -> AccountMeta {
    AccountMeta::new(*key, false)
}

fn ro(key: &Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(*key, false)
}

fn signs(key: &Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(*key, true)
}

fn i64_at(data: &[u8], at: usize) -> i64 {
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&data[at..at + 8]);
    i64::from_le_bytes(bytes)
}

fn u64_at(data: &[u8], at: usize) -> u64 {
    i64_at(data, at) as u64
}

/// Seven bytes, signed.
fn i56_at(data: &[u8], at: usize) -> i64 {
    let mut bytes = [0u8; 8];
    bytes[..7].copy_from_slice(&data[at..at + 7]);
    i64::from_le_bytes(bytes) << 8 >> 8
}

pub struct Trader {
    pub seen: PhoenixSeen,
    /// Every entry that is not a position, as it stands.
    pub others: Vec<u8>,
}

/// The trader account as Phoenix holds it. `None` when it is not there, is not laid out as this
/// program knows it, or names anyone but `authority` as the key that may trade or withdraw.
pub fn read_trader(account: &AccountInfo, authority: &Pubkey) -> Result<Option<Trader>> {
    if account.owner != &ID {
        return Ok(None);
    }
    let data = account.try_borrow_data()?;
    if data.len() < TRADER_ENTRIES || data[..8] != TRADER_TAG {
        return Ok(None);
    }
    let named = |at: usize| data[at..at + 32] == authority.to_bytes();
    if !named(TRADER_AUTHORITY) || !named(TRADER_POSITION_AUTHORITY) || data[TRADER_PORTFOLIO..TRADER_PORTFOLIO + 2] != [0, 0] {
        return Ok(None);
    }
    let count = u64_at(&data, TRADER_ENTRY_COUNT) as usize;
    let Some(entries) = count.checked_mul(ENTRY_LEN).and_then(|len| data.get(TRADER_ENTRIES..TRADER_ENTRIES + len)) else {
        return Ok(None);
    };

    let mut seen = PhoenixSeen {
        collateral: i64_at(&data, TRADER_COLLATERAL),
        flags: u64_at(&data, TRADER_FLAGS) as u32,
        ..Default::default()
    };
    let mut others = Vec::new();
    let mut held = 0;
    for entry in entries.chunks_exact(ENTRY_LEN) {
        let asset = u64_at(entry, 0);
        if asset as u32 >= POSITION_KEYS {
            others.extend_from_slice(entry);
            continue;
        }
        let position = PhoenixPosition {
            asset,
            base: i64_at(entry, ENTRY_BASE),
            quote: i64_at(entry, ENTRY_QUOTE),
            funding: i56_at(entry, ENTRY_FUNDING),
        };
        if !position.open() {
            continue;
        }
        if held == MAX_PHOENIX {
            seen.crowded = true;
            continue;
        }
        // kept in order of asset, so that two readings compare whatever order Phoenix keeps them in
        let at = seen.positions[..held].iter().position(|p| p.asset > asset).unwrap_or(held);
        seen.positions.copy_within(at..held, at + 1);
        seen.positions[at] = position;
        held += 1;
    }
    Ok(Some(Trader { seen, others }))
}

/// Phoenix lets anyone pay for anyone's account, so the payer signs and the authority does not.
pub fn register_trader<'info>(
    payer: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    trader: &AccountInfo<'info>,
    fixed: &[AccountInfo<'info>],
) -> Result<()> {
    let mut data = Vec::with_capacity(18);
    data.extend_from_slice(&REGISTER_TRADER);
    data.extend_from_slice(&MAX_POSITIONS.to_le_bytes());
    // no preferences, first portfolio, cross-margin account
    data.extend_from_slice(&[0; 6]);
    let accounts = vec![
        ro(&ID),
        ro(&LOG_AUTHORITY),
        ro(&GLOBAL_CONFIG),
        AccountMeta::new(payer.key(), true),
        ro(authority.key),
        rw(trader.key),
        ro(&anchor_lang::system_program::ID),
    ];
    let mut infos = vec![payer.clone(), authority.clone(), trader.clone()];
    infos.extend_from_slice(fixed);
    invoke(&Instruction { program_id: ID, accounts, data }, &infos)?;
    Ok(())
}

pub struct Wrap<'info> {
    pub authority: AccountInfo<'info>,
    pub state: AccountInfo<'info>,
    pub mint: AccountInfo<'info>,
    pub phoenix_mint: AccountInfo<'info>,
    pub token: AccountInfo<'info>,
    pub phoenix_token: AccountInfo<'info>,
    pub vault: AccountInfo<'info>,
    pub token_program: AccountInfo<'info>,
    pub program: AccountInfo<'info>,
}

impl<'info> Wrap<'info> {
    fn call(&self, data: Vec<u8>, signer: &[&[u8]]) -> Result<()> {
        let accounts = vec![
            signs(self.authority.key),
            ro(self.state.key),
            ro(self.mint.key),
            rw(self.phoenix_mint.key),
            rw(self.token.key),
            rw(self.phoenix_token.key),
            rw(self.vault.key),
            ro(self.token_program.key),
        ];
        let infos = [
            self.authority.clone(),
            self.state.clone(),
            self.mint.clone(),
            self.phoenix_mint.clone(),
            self.token.clone(),
            self.phoenix_token.clone(),
            self.vault.clone(),
            self.token_program.clone(),
            self.program.clone(),
        ];
        invoke_signed(&Instruction { program_id: EMBER, accounts, data }, &infos, &[signer])?;
        Ok(())
    }

    /// The vault's token into Phoenix's, one for one.
    pub fn wrap(&self, amount: u64, signer: &[&[u8]]) -> Result<()> {
        let mut data = EMBER_DEPOSIT.to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        self.call(data, signer)
    }

    pub fn unwrap(&self, amount: u64, signer: &[&[u8]]) -> Result<()> {
        let mut data = EMBER_WITHDRAW.to_vec();
        data.push(1);
        data.extend_from_slice(&amount.to_le_bytes());
        self.call(data, signer)
    }
}

/// What every call on the trader account names. `lists` are the exchange's trader index and
/// active trader accounts, which grow, so the caller passes however many there are.
pub struct Exchange<'a, 'info> {
    pub authority: AccountInfo<'info>,
    pub trader: AccountInfo<'info>,
    pub global_config: AccountInfo<'info>,
    pub log_authority: AccountInfo<'info>,
    pub program: AccountInfo<'info>,
    pub lists: &'a [AccountInfo<'info>],
}

impl<'a, 'info> Exchange<'a, 'info> {
    fn head(&self) -> Vec<AccountMeta> {
        vec![ro(&ID), ro(&LOG_AUTHORITY), rw(&GLOBAL_CONFIG), signs(self.authority.key)]
    }

    fn call(&self, accounts: Vec<AccountMeta>, data: Vec<u8>, more: &[&AccountInfo<'info>], signer: &[&[u8]]) -> Result<()> {
        let mut infos = vec![
            self.program.clone(),
            self.log_authority.clone(),
            self.global_config.clone(),
            self.authority.clone(),
            self.trader.clone(),
        ];
        infos.extend(more.iter().map(|info| (*info).clone()));
        infos.extend_from_slice(self.lists);
        invoke_signed(&Instruction { program_id: ID, accounts, data }, &infos, &[signer])?;
        Ok(())
    }

    fn listed(&self) -> Vec<AccountMeta> {
        self.lists.iter().map(|info| rw(info.key)).collect()
    }

    pub fn deposit(
        &self,
        phoenix_token: &AccountInfo<'info>,
        global_vault: &AccountInfo<'info>,
        token_program: &AccountInfo<'info>,
        amount: u64,
        signer: &[&[u8]],
    ) -> Result<()> {
        let mut data = DEPOSIT_FUNDS.to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        let mut accounts = self.head();
        accounts.extend([rw(phoenix_token.key), rw(self.trader.key), rw(global_vault.key), ro(token_program.key)]);
        accounts.extend(self.listed());
        self.call(accounts, data, &[phoenix_token, global_vault, token_program], signer)
    }

    /// Pays into `phoenix_token` at once, or joins Phoenix's queue and pays nothing yet.
    pub fn withdraw(
        &self,
        perp_asset_map: &AccountInfo<'info>,
        global_vault: &AccountInfo<'info>,
        phoenix_token: &AccountInfo<'info>,
        token_program: &AccountInfo<'info>,
        withdraw_queue: &AccountInfo<'info>,
        amount: u64,
        signer: &[&[u8]],
    ) -> Result<()> {
        let mut data = WITHDRAW_FUNDS.to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        let mut accounts = self.head();
        accounts.extend([
            rw(self.trader.key),
            rw(perp_asset_map.key),
            rw(global_vault.key),
            rw(phoenix_token.key),
            ro(token_program.key),
        ]);
        accounts.extend(self.listed());
        accounts.push(rw(withdraw_queue.key));
        self.call(
            accounts,
            data,
            &[perp_asset_map, global_vault, phoenix_token, token_program, withdraw_queue],
            signer,
        )
    }

    /// A market order that fills what it can now, at `price_limit` or better, and rests nothing.
    pub fn market_order(
        &self,
        perp_asset_map: &AccountInfo<'info>,
        orderbook: &AccountInfo<'info>,
        spline: &AccountInfo<'info>,
        order: &Order,
        signer: &[&[u8]],
    ) -> Result<()> {
        let mut data = Vec::with_capacity(72);
        data.extend_from_slice(&PLACE_MARKET_ORDER);
        data.push(IMMEDIATE_OR_CANCEL);
        data.push(if order.sell { ASK } else { BID });
        data.push(1);
        data.extend_from_slice(&order.price_limit.to_le_bytes());
        data.extend_from_slice(&order.base_lots.to_le_bytes());
        // no size in quote
        data.push(0);
        data.extend_from_slice(&order.min_base_lots.to_le_bytes());
        data.extend_from_slice(&0u64.to_le_bytes());
        data.push(ABORT_SELF_TRADE);
        // no match limit, no client order id, no last valid slot
        data.push(0);
        data.extend_from_slice(&[0; 16]);
        data.push(0);
        data.push(if order.reduce_only { REDUCE_ONLY } else { 0 });
        // nothing resting to cancel
        data.push(0);

        let mut accounts = self.head();
        accounts.extend([rw(self.trader.key), rw(perp_asset_map.key)]);
        accounts.extend(self.listed());
        accounts.extend([rw(orderbook.key), rw(spline.key)]);
        self.call(accounts, data, &[perp_asset_map, orderbook, spline], signer)
    }
}

pub struct Order {
    pub sell: bool,
    pub base_lots: u64,
    pub min_base_lots: u64,
    /// Worst acceptable price, in the market's ticks.
    pub price_limit: u64,
    pub reduce_only: bool,
}
