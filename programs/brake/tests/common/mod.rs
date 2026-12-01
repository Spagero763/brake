#![allow(dead_code)]

use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::{
            clock::Clock,
            instruction::{AccountMeta, Instruction},
        },
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    brake::{
        constants::*,
        error::BrakeError,
        instructions::{BetArgs, PerpCloseArgs, PerpOpenArgs},
        jupiter, pmamm,
        state::{Rules, Vault, PENDING_NONE},
    },
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

pub mod phoenix;

pub const SYSTEM: Pubkey = anchor_lang::solana_program::system_program::ID;
pub const TOKEN: Pubkey = anchor_spl::token::ID;
pub const ATA: Pubkey = anchor_spl::associated_token::ID;

const USDC: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const KEEPER: &str = "DFZcDnmEYNUK1khquZzx5dQYiEyjJ3N5STqaDVLZ88ZU";
const PERPETUALS: &str = "H4ND9aYttUVLFmNypZqLjZ52FYiGvdEB45GmwNoKEjTj";
const POOL: &str = "5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq";
const SOL_CUSTODY: &str = "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz";
const SOL_CUSTODY_TOKEN: &str = "BUvduFTd2sWFagCunBPLupG8fBTJqweLw9DuhruNFSCm";
pub const SOL_ORACLE: &str = "FYq2BWQ1V5P1WFBqr3qB2Kb5yHVvSv7upzKodgQE5zXh";
const USDC_CUSTODY: &str = "G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa";
const USDC_CUSTODY_TOKEN: &str = "WzWUoCmtVv7eqAbU3BfKPU3fhLP6CXR8NCJH78UK9VS";
pub const USDC_ORACLE: &str = "6Jp2xZUTWdDD2ZyUPRzeMdc6AFQ5K3pFgZxk2EijfjnM";

const INCREASE: [u8; 8] = [67, 147, 53, 23, 43, 57, 16, 67];
const INCREASE_WITH_SWAP: [u8; 8] = [114, 55, 106, 140, 199, 221, 32, 112];
const DECREASE: [u8; 8] = [185, 161, 114, 175, 96, 148, 3, 170];
const DECREASE_WITH_SWAP: [u8; 8] = [131, 17, 153, 110, 119, 100, 97, 38];
const CLOSE_REQUEST: [u8; 8] = [122, 130, 33, 18, 211, 44, 161, 58];
const LIQUIDATE: [u8; 8] = [64, 176, 88, 51, 168, 188, 156, 175];

const ORACLE_PRICE: usize = 168;
const ORACLE_PUBLISH_TIME: usize = 177;
const POSITION_OWNER: usize = 8;
const POSITION_UPDATE_TIME: usize = 144;
const POSITION_SIZE_USD: usize = 161;

/// Jupiter's keepers give up on a request after this long.
pub const REQUEST_LIFETIME: i64 = 45;

/// Jupiter's own refusals, by name and number.
pub const REQUEST_EXPIRED: (&str, u32) = ("ExceedExecutionPeriod", 6035);
pub const REQUEST_TOO_RECENT: (&str, u32) = ("RequestUpdatedTooRecent", 6042);
pub const POSITION_HEALTHY: (&str, u32) = ("InvalidPositionState", 6009);

const METADATA: &str = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const RENT: &str = "SysvarRent111111111111111111111111111111111";
/// Owner of the account that takes the market program's half of every fee.
const MARKET_TREASURY: &str = "4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph";

const INITIALIZE_MARKET: [u8; 8] = [35, 35, 189, 193, 155, 48, 170, 203];
const DEPOSIT_LIQUIDITY: [u8; 8] = [245, 99, 59, 25, 151, 71, 233, 249];
const SWAP: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];
const RESOLVE_MARKET: [u8; 8] = [155, 23, 80, 173, 46, 74, 23, 239];

/// What the creator puts into the pool of every market.
pub const POOL_DEPTH: u64 = 1_000_000_000;

/// Creating a market, seeding it and trading on it all cost more than the perps calls.
const MARKET_UNITS: u32 = 1_000_000;

/// The market program's own refusals, by name and number.
pub const MARKET_EXPIRED: (&str, u32) = ("MarketExpired", 6002);
pub const MARKET_UNRESOLVED: (&str, u32) = ("MarketNotResolved", 6001);
pub const WRONG_COLLATERAL: (&str, u32) = ("ConstraintHasOne", 2001);

pub fn key(s: &str) -> Pubkey {
    s.parse().unwrap()
}

pub fn usdc(n: u64) -> u64 {
    n * 1_000_000
}

pub fn rules(weekly_loss: u64, leverage: u32) -> Rules {
    Rules { weekly_loss, max_leverage_bps: leverage * LEVERAGE_ONE }
}

// both programs number their errors from 6000, so the name has to match too
fn thrown<T: std::fmt::Debug>(result: Result<T, String>, name: &str, code: u32) {
    let text = result.expect_err("should have been refused");
    assert!(text.contains(&format!("Error Code: {name}. Error Number: {code}.")), "expected {name}, got {text}");
}

pub fn refused<T: std::fmt::Debug>(result: Result<T, String>, error: BrakeError) {
    thrown(result, &error.name(), error.into());
}

pub fn refused_by_jupiter<T: std::fmt::Debug>(result: Result<T, String>, (name, code): (&str, u32)) {
    thrown(result, name, code);
}

pub fn refused_by_market<T: std::fmt::Debug>(result: Result<T, String>, (name, code): (&str, u32)) {
    thrown(result, name, code);
}

fn rw(address: Pubkey) -> AccountMeta {
    AccountMeta::new(address, false)
}

fn ro(address: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(address, false)
}

fn compute_units(limit: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&limit.to_le_bytes());
    Instruction::new_with_bytes(key("ComputeBudget111111111111111111111111111111"), &data, vec![])
}

fn compute() -> Instruction {
    compute_units(600_000)
}

pub fn token_account(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    spl_associated_token_account_interface::address::get_associated_token_address_with_program_id(owner, mint, &TOKEN)
}

fn usdc_account(owner: &Pubkey) -> Pubkey {
    token_account(owner, &key(USDC))
}

fn event_authority() -> Pubkey {
    Pubkey::find_program_address(&[b"__event_authority"], &jupiter::ID).0
}

fn transfer_authority() -> Pubkey {
    Pubkey::find_program_address(&[b"transfer_authority"], &jupiter::ID).0
}

/// Keeper instructions take a custody, its price account twice, then its token account if tokens move.
fn custody(address: &str, oracle: &str, token: Option<&str>) -> Vec<AccountMeta> {
    let mut accounts = vec![rw(key(address)), ro(key(oracle)), ro(key(oracle))];
    accounts.extend(token.map(|t| rw(key(t))));
    accounts
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Side {
    Long,
    Short,
}

impl Side {
    fn byte(self) -> u8 {
        match self {
            Side::Long => jupiter::LONG,
            Side::Short => jupiter::SHORT,
        }
    }

    pub fn collateral_custody(self) -> Pubkey {
        match self {
            Side::Long => key(SOL_CUSTODY),
            Side::Short => key(USDC_CUSTODY),
        }
    }

    /// Longs hold SOL, so the keeper swaps the USDC through the pool on the way in and out.
    fn custodies(self) -> Vec<AccountMeta> {
        let mut accounts = custody(SOL_CUSTODY, SOL_ORACLE, None);
        if self == Side::Long {
            accounts.extend(custody(SOL_CUSTODY, SOL_ORACLE, Some(SOL_CUSTODY_TOKEN)));
        }
        accounts.extend(custody(USDC_CUSTODY, USDC_ORACLE, Some(USDC_CUSTODY_TOKEN)));
        accounts
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Market {
    pub address: Pubkey,
    pub mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub pool: Pubkey,
    pub end: i64,
}

pub struct World {
    pub svm: LiteSVM,
    pub now: i64,
    pub vault: Pubkey,
    pub authority: Pubkey,
    pub token: Pubkey,
    /// Compute units used by the last transaction that went through.
    pub units: u64,
    /// And what it logged.
    pub logs: Vec<String>,
    mint_authority: Keypair,
    cranker: Keypair,
    /// Creates, seeds and resolves every market.
    maker: Keypair,
    counter: u64,
    markets: u64,
    pub exchange: Option<phoenix::Exchange>,
}

impl World {
    pub fn new() -> Self {
        // signatures go unchecked so that Jupiter's own keeper key can be named as a signer
        let mut svm = LiteSVM::new().with_sigverify(false);
        let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/brake.so"));
        svm.add_program(brake::id(), bytes).unwrap();

        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jupiter");
        let perps = std::fs::read(dir.join("perps.so")).expect("run scripts/fetch-jupiter-fixtures.sh first");
        svm.add_program(jupiter::ID, &perps).unwrap();

        let mut now = 0;
        for line in std::fs::read_to_string(dir.join("manifest.txt")).unwrap().lines() {
            let part: Vec<&str> = line.split_whitespace().collect();
            match part[0] {
                "clock" => {
                    svm.warp_to_slot(part[1].parse().unwrap());
                    now = part[2].parse().unwrap();
                }
                "account" => {
                    let mut account = svm.get_account(&key(part[1])).unwrap_or_default();
                    account.data = std::fs::read(dir.join(format!("{}.bin", part[1]))).unwrap();
                    account.owner = key(part[2]);
                    account.lamports = part[3].parse().unwrap();
                    svm.set_account(key(part[1]), account).unwrap();
                }
                _ => panic!("fixture not usable: {line}"),
            }
        }

        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/predict");
        for (program, file) in [(pmamm::ID, "pm_amm.so"), (key(METADATA), "token_metadata.so")] {
            let bytes = std::fs::read(dir.join(file)).expect("run scripts/fetch-predict-fixtures.sh first");
            svm.add_program(program, &bytes).unwrap();
        }

        let mint_authority = Keypair::new();
        let cranker = Keypair::new();
        let maker = Keypair::new();
        let mut mint = svm.get_account(&key(USDC)).unwrap();
        mint.data[0..4].copy_from_slice(&1u32.to_le_bytes());
        mint.data[4..36].copy_from_slice(mint_authority.pubkey().as_ref());
        svm.set_account(key(USDC), mint).unwrap();
        for address in [key(KEEPER), mint_authority.pubkey(), cranker.pubkey(), maker.pubkey()] {
            svm.airdrop(&address, 10_000_000_000).unwrap();
        }

        let mut w = World {
            svm,
            now,
            vault: Pubkey::default(),
            authority: Pubkey::default(),
            token: Pubkey::default(),
            units: 0,
            logs: Vec::new(),
            mint_authority,
            cranker,
            maker,
            counter: 0,
            markets: 0,
            exchange: None,
        };
        w.set_time(now);
        w
    }

    /// A world with one funded owner whose vault is open and holds `deposit`.
    pub fn with_vault(rules: Rules, deposit: u64) -> (Self, Keypair) {
        let mut w = World::new();
        let owner = w.wallet(deposit);
        w.open_vault(&owner, rules).unwrap();
        w.deposit(&owner, deposit).unwrap();
        (w, owner)
    }

    fn set_time(&mut self, ts: i64) {
        self.now = ts;
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp = ts;
        self.svm.set_sysvar(&clock);
    }

    pub fn advance(&mut self, seconds: i64) {
        self.set_time(self.now + seconds);
    }

    fn run(&mut self, tx: VersionedTransaction) -> Result<(), String> {
        let meta = self.svm.send_transaction(tx).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))?;
        self.units = meta.compute_units_consumed;
        self.logs = meta.logs;
        Ok(())
    }

    pub fn send(&mut self, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> Result<(), String> {
        self.svm.expire_blockhash();
        let message = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &self.svm.latest_blockhash());
        let mut all: Vec<&Keypair> = vec![payer];
        all.extend(signers.iter().filter(|s| s.pubkey() != payer.pubkey()));
        self.run(VersionedTransaction::try_new(VersionedMessage::Legacy(message), &all).unwrap())
    }

    fn send_as_keeper(&mut self, ixs: Vec<Instruction>) -> Result<(), String> {
        self.publish();
        self.svm.expire_blockhash();
        let ixs: Vec<Instruction> = std::iter::once(compute()).chain(ixs).collect();
        let message = Message::new_with_blockhash(&ixs, Some(&key(KEEPER)), &self.svm.latest_blockhash());
        self.run(VersionedTransaction {
            signatures: vec![Default::default()],
            message: VersionedMessage::Legacy(message),
        })
    }

    pub fn wallet(&mut self, funds: u64) -> Keypair {
        let wallet = Keypair::new();
        self.svm.airdrop(&wallet.pubkey(), 5_000_000_000).unwrap();
        let create = spl_associated_token_account_interface::instruction::create_associated_token_account_idempotent(
            &wallet.pubkey(),
            &wallet.pubkey(),
            &key(USDC),
            &TOKEN,
        );
        let mint_to = spl_token_interface::instruction::mint_to(
            &TOKEN,
            &key(USDC),
            &usdc_account(&wallet.pubkey()),
            &self.mint_authority.pubkey(),
            &[],
            funds,
        )
        .unwrap();
        let authority = self.mint_authority.insecure_clone();
        self.send(&[create, mint_to], &wallet, &[&authority]).unwrap();
        wallet
    }

    /// A plain token transfer into the vault's account, which no instruction of the program sees.
    pub fn top_up(&mut self, from: &Keypair, amount: u64) {
        let source = usdc_account(&from.pubkey());
        let ix = spl_token_interface::instruction::transfer(&TOKEN, &source, &self.token, &from.pubkey(), &[], amount);
        self.send(&[ix.unwrap()], from, &[]).unwrap();
    }

    pub fn balance(&self, account: &Pubkey) -> u64 {
        match self.svm.get_account(account) {
            Some(a) if a.data.len() >= 72 => u64::from_le_bytes(a.data[64..72].try_into().unwrap()),
            _ => 0,
        }
    }

    pub fn wallet_balance(&self, owner: &Pubkey) -> u64 {
        self.balance(&usdc_account(owner))
    }

    pub fn vault_balance(&self) -> u64 {
        self.balance(&self.token)
    }

    pub fn state(&self) -> Vault {
        let account = self.svm.get_account(&self.vault).expect("vault missing");
        Vault::try_deserialize(&mut account.data.as_slice()).unwrap()
    }

    pub fn exists(&self, address: &Pubkey) -> bool {
        self.svm.get_account(address).is_some_and(|a| a.lamports > 0)
    }

    /// Points every later call at the vault of `owner`, open or not.
    pub fn use_vault(&mut self, owner: &Pubkey) {
        self.vault = Pubkey::find_program_address(&[VAULT_SEED, owner.as_ref()], &brake::id()).0;
        self.authority = Pubkey::find_program_address(&[AUTHORITY_SEED, self.vault.as_ref()], &brake::id()).0;
        self.token = usdc_account(&self.authority);
    }

    pub fn open_vault(&mut self, owner: &Keypair, rules: Rules) -> Result<(), String> {
        self.open_vault_in(owner, rules, key(USDC))
    }

    pub fn open_vault_in(&mut self, owner: &Keypair, rules: Rules, mint: Pubkey) -> Result<(), String> {
        self.use_vault(&owner.pubkey());
        self.token = token_account(&self.authority, &mint);
        let ix = Instruction::new_with_bytes(
            brake::id(),
            &brake::instruction::OpenVault { rules }.data(),
            brake::accounts::OpenVault {
                owner: owner.pubkey(),
                vault: self.vault,
                authority: self.authority,
                mint,
                token: self.token,
                token_program: TOKEN,
                associated_token_program: ATA,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], owner, &[])
    }

    pub fn deposit(&mut self, depositor: &Keypair, amount: u64) -> Result<(), String> {
        let ix = Instruction::new_with_bytes(
            brake::id(),
            &brake::instruction::Deposit { amount }.data(),
            brake::accounts::Deposit {
                depositor: depositor.pubkey(),
                vault: self.vault,
                token: self.token,
                mint: key(USDC),
                source: usdc_account(&depositor.pubkey()),
                token_program: TOKEN,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], depositor, &[])
    }

    /// Pays out to the signer's own token account.
    pub fn withdraw(&mut self, signer: &Keypair, amount: u64) -> Result<(), String> {
        let ix = Instruction::new_with_bytes(
            brake::id(),
            &brake::instruction::Withdraw { amount }.data(),
            brake::accounts::Withdraw {
                owner: signer.pubkey(),
                vault: self.vault,
                authority: self.authority,
                token: self.token,
                mint: key(USDC),
                destination: usdc_account(&signer.pubkey()),
                token_program: TOKEN,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], signer, &[])
    }

    fn govern(&mut self, signer: &Keypair, data: Vec<u8>) -> Result<(), String> {
        let accounts = brake::accounts::Govern { owner: signer.pubkey(), vault: self.vault };
        let ix = Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None));
        self.send(&[ix], signer, &[])
    }

    pub fn set_rules(&mut self, signer: &Keypair, rules: Rules) -> Result<(), String> {
        self.govern(signer, brake::instruction::SetRules { rules }.data())
    }

    pub fn set_trader(&mut self, signer: &Keypair, trader: Pubkey) -> Result<(), String> {
        self.govern(signer, brake::instruction::SetTrader { trader }.data())
    }

    pub fn pause(&mut self, signer: &Keypair, until: i64) -> Result<(), String> {
        self.govern(signer, brake::instruction::Pause { until }.data())
    }

    /// The position of each slot in use, in slot order, then the request still waiting.
    fn watched(&self) -> Vec<AccountMeta> {
        let vault = self.state();
        let mut accounts: Vec<AccountMeta> =
            vault.perps.iter().filter(|p| p.cost > 0).map(|p| ro(p.position)).collect();
        if vault.pending.kind != PENDING_NONE {
            accounts.push(ro(vault.pending.request));
        }
        accounts
    }

    /// The same, followed by the vault's Phoenix account once it has one.
    fn observed(&self) -> Vec<AccountMeta> {
        let mut accounts = self.watched();
        let phoenix = self.state().phoenix;
        if phoenix.registered() {
            accounts.push(ro(phoenix.trader));
        }
        accounts
    }

    pub fn settle(&mut self) -> Result<(), String> {
        let accounts = brake::accounts::Settle { vault: self.vault, authority: self.authority, token: self.token };
        let mut accounts = accounts.to_account_metas(None);
        accounts.extend(self.observed());
        let ix = Instruction::new_with_bytes(brake::id(), &brake::instruction::Settle {}.data(), accounts);
        let cranker = self.cranker.insecure_clone();
        self.send(&[ix], &cranker, &[])
    }

    pub fn position(&self, side: Side) -> Pubkey {
        jupiter::position_address(
            &self.authority,
            &key(POOL),
            &key(SOL_CUSTODY),
            &side.collateral_custody(),
            side.byte(),
        )
    }

    pub fn position_owner(&self, side: Side) -> Pubkey {
        let account = self.svm.get_account(&self.position(side)).expect("position missing");
        Pubkey::new_from_array(account.data[POSITION_OWNER..POSITION_OWNER + 32].try_into().unwrap())
    }

    fn position_field(&self, side: Side, at: usize) -> u64 {
        match self.svm.get_account(&self.position(side)) {
            Some(a) if a.owner == jupiter::ID => u64::from_le_bytes(a.data[at..at + 8].try_into().unwrap()),
            _ => 0,
        }
    }

    pub fn position_size(&self, side: Side) -> u64 {
        self.position_field(side, POSITION_SIZE_USD)
    }

    /// When Jupiter last changed the position.
    pub fn position_updated(&self, side: Side) -> i64 {
        self.position_field(side, POSITION_UPDATE_TIME) as i64
    }

    fn request_ix(&self, signer: &Keypair, side: Side, request: Pubkey, oracle: Pubkey, data: Vec<u8>) -> Instruction {
        let mut accounts = brake::accounts::PerpRequest {
            signer: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            perpetuals: key(PERPETUALS),
            pool: key(POOL),
            position: self.position(side),
            request,
            request_token: usdc_account(&request),
            custody: key(SOL_CUSTODY),
            collateral_custody: side.collateral_custody(),
            oracle,
            event_authority: event_authority(),
            jupiter: jupiter::ID,
            token_program: TOKEN,
            associated_token_program: ATA,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        accounts.extend(self.observed());
        Instruction::new_with_bytes(brake::id(), &data, accounts)
    }

    /// Asks for a SOL position funded in USDC and returns the request address.
    pub fn open(&mut self, signer: &Keypair, side: Side, size_usd: u64, collateral: u64) -> Result<Pubkey, String> {
        self.publish();
        self.counter += 1;
        let request = jupiter::request_address(&self.position(side), self.counter, true);
        let price = self.sol_price() / 100;
        let args = PerpOpenArgs {
            side: side.byte(),
            size_usd,
            collateral,
            price_slippage: if side == Side::Long { price * 2 } else { price / 2 },
            min_out: (side == Side::Long).then_some(0),
            counter: self.counter,
        };
        let data = brake::instruction::PerpOpen { args }.data();
        let ix = self.request_ix(signer, side, request, key(SOL_ORACLE), data);
        self.send(&[compute(), ix], signer, &[]).map(|_| request)
    }

    /// Asks to close the whole position and returns the request address.
    pub fn close(&mut self, signer: &Keypair, side: Side) -> Result<Pubkey, String> {
        self.publish();
        self.close_priced_by(signer, side, key(SOL_ORACLE))
    }

    /// The same against a price account of the caller's choosing, left as it stands.
    pub fn close_priced_by(&mut self, signer: &Keypair, side: Side, oracle: Pubkey) -> Result<Pubkey, String> {
        self.counter += 1;
        let request = jupiter::request_address(&self.position(side), self.counter, false);
        let price = self.sol_price() / 100;
        let args = PerpCloseArgs {
            price_slippage: if side == Side::Long { price / 2 } else { price * 2 },
            min_out: None,
            counter: self.counter,
        };
        let data = brake::instruction::PerpClose { args }.data();
        let ix = self.request_ix(signer, side, request, oracle, data);
        self.send(&[compute(), ix], signer, &[]).map(|_| request)
    }

    /// Withdraws the request the vault is waiting on, signed by the vault itself.
    pub fn cancel(&mut self, signer: &Keypair, side: Side) -> Result<(), String> {
        let pending = self.state().pending;
        let dispensing = if pending.kind == brake::state::PENDING_CLOSE { key(USDC_CUSTODY) } else { jupiter::ID };
        let mut accounts = brake::accounts::CancelRequest {
            signer: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            pool: key(POOL),
            request: pending.request,
            request_token: usdc_account(&pending.request),
            position: self.position(side),
            custody: key(SOL_CUSTODY),
            dispensing,
            event_authority: event_authority(),
            jupiter: jupiter::ID,
            token_program: TOKEN,
            associated_token_program: ATA,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        if pending.kind == brake::state::PENDING_CLOSE {
            accounts.iter_mut().filter(|a| a.pubkey == dispensing).for_each(|a| a.is_writable = true);
        }
        accounts.extend(self.observed());
        let ix = Instruction::new_with_bytes(brake::id(), &brake::instruction::CancelRequest {}.data(), accounts);
        self.send(&[compute(), ix], signer, &[])
    }

    pub fn set_oracle(&mut self, oracle: &Pubkey, price: u64, publish_time: i64) {
        let mut account = self.svm.get_account(oracle).unwrap();
        account.data[ORACLE_PRICE..ORACLE_PRICE + 8].copy_from_slice(&price.to_le_bytes());
        account.data[ORACLE_PUBLISH_TIME..ORACLE_PUBLISH_TIME + 8].copy_from_slice(&publish_time.to_le_bytes());
        self.svm.set_account(*oracle, account).unwrap();
    }

    fn oracle_price(&self, oracle: &Pubkey) -> u64 {
        let account = self.svm.get_account(oracle).unwrap();
        u64::from_le_bytes(account.data[ORACLE_PRICE..ORACLE_PRICE + 8].try_into().unwrap())
    }

    /// Eight decimals.
    pub fn sol_price(&self) -> u64 {
        self.oracle_price(&key(SOL_ORACLE))
    }

    pub fn set_sol_price(&mut self, price: u64) {
        self.set_oracle(&key(SOL_ORACLE), price, self.now);
    }

    /// Stamps both prices as published now, as the feeds are every second or two on mainnet.
    fn publish(&mut self) {
        for oracle in [key(SOL_ORACLE), key(USDC_ORACLE)] {
            self.set_oracle(&oracle, self.oracle_price(&oracle), self.now);
        }
    }

    fn execution_accounts(&self, side: Side, request: &Pubkey) -> Vec<AccountMeta> {
        let mut accounts = vec![
            ro(key(PERPETUALS)),
            rw(key(POOL)),
            rw(*request),
            rw(usdc_account(request)),
            rw(self.position(side)),
        ];
        accounts.extend(side.custodies());
        accounts.extend([ro(TOKEN), ro(event_authority()), ro(jupiter::ID)]);
        accounts
    }

    fn increase_ix(&self, side: Side, request: &Pubkey) -> Instruction {
        let mut accounts = vec![AccountMeta::new_readonly(key(KEEPER), true)];
        accounts.extend(self.execution_accounts(side, request));
        let data = if side == Side::Long { INCREASE_WITH_SWAP } else { INCREASE };
        Instruction::new_with_bytes(jupiter::ID, &data, accounts)
    }

    fn decrease_ix(&self, side: Side, request: &Pubkey) -> Instruction {
        let mut accounts =
            vec![AccountMeta::new_readonly(key(KEEPER), true), rw(self.authority), ro(transfer_authority())];
        accounts.extend(self.execution_accounts(side, request));
        let data = if side == Side::Long { DECREASE_WITH_SWAP } else { DECREASE };
        Instruction::new_with_bytes(jupiter::ID, &data, accounts)
    }

    /// Sends the vault whatever the request holds: proceeds, or the collateral of an open never filled.
    fn close_request_ix(&self, side: Side, request: &Pubkey, opening: bool) -> Instruction {
        // the custody that pays out; the program id stands for none
        let dispensing = if opening { ro(jupiter::ID) } else { rw(key(USDC_CUSTODY)) };
        let accounts = vec![
            AccountMeta::new(key(KEEPER), true),
            rw(self.authority),
            rw(self.token),
            rw(key(POOL)),
            rw(*request),
            rw(usdc_account(request)),
            ro(self.position(side)),
            rw(key(SOL_CUSTODY)),
            ro(key(USDC)),
            ro(TOKEN),
            ro(SYSTEM),
            ro(ATA),
            dispensing,
            ro(event_authority()),
            ro(jupiter::ID),
        ];
        Instruction::new_with_bytes(jupiter::ID, &CLOSE_REQUEST, accounts)
    }

    pub fn keeper_increase(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.send_as_keeper(vec![self.increase_ix(side, request)])
    }

    pub fn keeper_decrease(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.send_as_keeper(vec![self.decrease_ix(side, request)])
    }

    pub fn keeper_close_request(&mut self, side: Side, request: &Pubkey, opening: bool) -> Result<(), String> {
        self.send_as_keeper(vec![self.close_request_ix(side, request, opening)])
    }

    /// Fills and closes the request in one transaction, as the keepers do, a moment after it was made.
    pub fn execute_open(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.advance(2);
        self.send_as_keeper(vec![self.increase_ix(side, request), self.close_request_ix(side, request, true)])
    }

    pub fn execute_close(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.advance(2);
        self.send_as_keeper(vec![self.decrease_ix(side, request), self.close_request_ix(side, request, false)])
    }

    /// The keeper turns an open request down and hands the collateral back.
    pub fn refund(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.keeper_close_request(side, request, true)
    }

    /// The request outlives its window, so the keeper can no longer fill it and hands the collateral back.
    pub fn expire_and_refund(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.advance(REQUEST_LIFETIME + 15);
        refused_by_jupiter(self.keeper_increase(side, request), REQUEST_EXPIRED);
        self.refund(side, request)
    }

    pub fn liquidate(&mut self, side: Side) -> Result<(), String> {
        // the price must be published after the position last changed
        self.advance(1);
        let mut accounts = vec![
            AccountMeta::new_readonly(key(KEEPER), true),
            ro(key(PERPETUALS)),
            rw(key(POOL)),
            rw(self.position(side)),
        ];
        accounts.extend(custody(SOL_CUSTODY, SOL_ORACLE, None));
        accounts.extend(match side {
            Side::Long => custody(SOL_CUSTODY, SOL_ORACLE, Some(SOL_CUSTODY_TOKEN)),
            Side::Short => custody(USDC_CUSTODY, USDC_ORACLE, Some(USDC_CUSTODY_TOKEN)),
        });
        accounts.extend([ro(event_authority()), ro(jupiter::ID)]);
        self.send_as_keeper(vec![Instruction::new_with_bytes(jupiter::ID, &LIQUIDATE, accounts)])
    }

    /// A second mint, alike the test USDC in decimals and in who may print it.
    pub fn other_mint(&mut self) -> Pubkey {
        self.mint_with_decimals(6)
    }

    pub fn mint_with_decimals(&mut self, decimals: u8) -> Pubkey {
        let mint = Pubkey::new_unique();
        let mut account = self.svm.get_account(&key(USDC)).unwrap();
        account.data[44] = decimals;
        self.svm.set_account(mint, account).unwrap();
        mint
    }

    /// Opens the owner's account for `mint` if it has none and prints `amount` into it.
    fn fund(&mut self, owner: &Pubkey, mint: &Pubkey, amount: u64) {
        let payer = self.mint_authority.insecure_clone();
        let create = spl_associated_token_account_interface::instruction::create_associated_token_account_idempotent(
            &payer.pubkey(),
            owner,
            mint,
            &TOKEN,
        );
        let mint_to = spl_token_interface::instruction::mint_to(
            &TOKEN,
            mint,
            &token_account(owner, mint),
            &payer.pubkey(),
            &[],
            amount,
        )
        .unwrap();
        self.send(&[create, mint_to], &payer, &[]).unwrap();
    }

    /// A fresh market in the test USDC that trades until `end`, seeded with YES priced at `price_bps`.
    pub fn open_market(&mut self, end: i64, price_bps: u16) -> Market {
        self.open_market_in(key(USDC), end, price_bps)
    }

    pub fn open_market_in(&mut self, mint: Pubkey, end: i64, price_bps: u16) -> Market {
        self.markets += 1;
        let id = self.markets;
        let address = Pubkey::find_program_address(&[b"market", &id.to_le_bytes()], &pmamm::ID).0;
        let derived = |seed: &[u8]| Pubkey::find_program_address(&[seed, address.as_ref()], &pmamm::ID).0;
        let market = Market {
            address,
            mint,
            yes_mint: derived(b"yes_mint"),
            no_mint: derived(b"no_mint"),
            pool: derived(b"vault"),
            end,
        };
        let maker = self.maker.insecure_clone();
        let metadata = |of: &Pubkey| {
            Pubkey::find_program_address(&[b"metadata", key(METADATA).as_ref(), of.as_ref()], &key(METADATA)).0
        };

        let name = format!("market {id}");
        let mut data = INITIALIZE_MARKET.to_vec();
        data.extend_from_slice(&id.to_le_bytes());
        data.extend_from_slice(&end.to_le_bytes());
        data.extend_from_slice(&(name.len() as u32).to_le_bytes());
        data.extend_from_slice(name.as_bytes());
        data.extend_from_slice(&price_bps.to_le_bytes());
        let accounts = vec![
            AccountMeta::new(maker.pubkey(), true),
            rw(address),
            ro(mint),
            rw(market.yes_mint),
            rw(market.no_mint),
            rw(market.pool),
            rw(metadata(&market.yes_mint)),
            rw(metadata(&market.no_mint)),
            ro(key(METADATA)),
            ro(SYSTEM),
            ro(TOKEN),
            ro(key(RENT)),
        ];
        let create = Instruction::new_with_bytes(pmamm::ID, &data, accounts);
        self.send(&[compute_units(MARKET_UNITS), create], &maker, &[]).unwrap();

        // every trade pays into these two, so nobody can trade until both exist
        self.fund(&key(MARKET_TREASURY), &mint, 0);
        self.fund(&maker.pubkey(), &mint, POOL_DEPTH);

        let position =
            Pubkey::find_program_address(&[b"lp", address.as_ref(), maker.pubkey().as_ref()], &pmamm::ID).0;
        let mut data = DEPOSIT_LIQUIDITY.to_vec();
        data.extend_from_slice(&POOL_DEPTH.to_le_bytes());
        let accounts = vec![
            AccountMeta::new(maker.pubkey(), true),
            rw(address),
            ro(mint),
            rw(market.pool),
            rw(token_account(&maker.pubkey(), &mint)),
            rw(position),
            ro(SYSTEM),
            ro(TOKEN),
        ];
        let seed = Instruction::new_with_bytes(pmamm::ID, &data, accounts);
        self.send(&[compute_units(MARKET_UNITS), seed], &maker, &[]).unwrap();
        market
    }

    /// Lets the market run out if it has not, then has its creator name the outcome.
    pub fn resolve(&mut self, market: &Market, yes: bool) {
        if self.now < market.end {
            self.set_time(market.end);
        }
        let maker = self.maker.insecure_clone();
        let mut data = RESOLVE_MARKET.to_vec();
        data.push(if yes { 0 } else { 1 });
        let accounts = vec![AccountMeta::new_readonly(maker.pubkey(), true), rw(market.address)];
        self.send(&[Instruction::new_with_bytes(pmamm::ID, &data, accounts)], &maker, &[]).unwrap();
    }

    /// Someone else buys on the market with their own money, which moves its price.
    pub fn outside_buy(&mut self, buyer: &Keypair, market: &Market, yes: bool, amount: u64) -> Result<(), String> {
        self.advance(1);
        let who = buyer.pubkey();
        let open = |mint: &Pubkey| {
            spl_associated_token_account_interface::instruction::create_associated_token_account_idempotent(
                &who, &who, mint, &TOKEN,
            )
        };
        let mut data = SWAP.to_vec();
        data.push(if yes { pmamm::BUY_YES } else { pmamm::BUY_NO });
        data.extend_from_slice(&amount.to_le_bytes());
        data.extend_from_slice(&0u64.to_le_bytes());
        let accounts = vec![
            AccountMeta::new(who, true),
            rw(market.address),
            ro(market.mint),
            rw(market.yes_mint),
            rw(market.no_mint),
            rw(market.pool),
            rw(token_account(&who, &market.mint)),
            rw(token_account(&who, &market.yes_mint)),
            rw(token_account(&who, &market.no_mint)),
            rw(token_account(&key(MARKET_TREASURY), &market.mint)),
            rw(token_account(&self.maker.pubkey(), &market.mint)),
            ro(TOKEN),
        ];
        let swap = Instruction::new_with_bytes(pmamm::ID, &data, accounts);
        let ixs = [compute_units(MARKET_UNITS), open(&market.yes_mint), open(&market.no_mint), swap];
        self.send(&ixs, buyer, &[])
    }

    /// Where the authority keeps its YES and its NO tokens of the market.
    pub fn outcome_accounts(&self, market: &Market) -> (Pubkey, Pubkey) {
        (token_account(&self.authority, &market.yes_mint), token_account(&self.authority, &market.no_mint))
    }

    /// YES and NO tokens the authority holds.
    pub fn held(&self, market: &Market) -> (u64, u64) {
        let (yes, no) = self.outcome_accounts(market);
        (self.balance(&yes), self.balance(&no))
    }

    fn bet_swap(&mut self, signer: &Keypair, market: &Market, data: Vec<u8>) -> Result<(), String> {
        // a pool does its ageing on the first trade of each second, and that is most of what a trade costs
        self.advance(1);
        let (yes, no) = self.outcome_accounts(market);
        let mut accounts = brake::accounts::BetSwap {
            owner: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            market: market.address,
            yes_mint: market.yes_mint,
            no_mint: market.no_mint,
            pool: market.pool,
            yes,
            no,
            protocol_fee: token_account(&key(MARKET_TREASURY), &market.mint),
            creator_fee: token_account(&self.maker.pubkey(), &market.mint),
            market_program: pmamm::ID,
            token_program: TOKEN,
            associated_token_program: ATA,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        accounts.extend(self.observed());
        let ix = Instruction::new_with_bytes(brake::id(), &data, accounts);
        self.send(&[compute_units(MARKET_UNITS), ix], signer, &[])
    }

    /// Stakes `amount` on one side at whatever the pool gives.
    pub fn bet_buy(&mut self, signer: &Keypair, market: &Market, yes: bool, amount: u64) -> Result<(), String> {
        let args = BetArgs { yes, amount, min_out: 0 };
        self.bet_swap(signer, market, brake::instruction::BetBuy { args }.data())
    }

    /// Sells `amount` outcome tokens of one side at whatever the pool gives.
    pub fn bet_sell(&mut self, signer: &Keypair, market: &Market, yes: bool, amount: u64) -> Result<(), String> {
        let args = BetArgs { yes, amount, min_out: 0 };
        self.bet_swap(signer, market, brake::instruction::BetSell { args }.data())
    }

    pub fn bet_claim(&mut self, signer: &Keypair, market: &Market) -> Result<(), String> {
        let (yes, no) = self.outcome_accounts(market);
        let mut accounts = brake::accounts::BetClaim {
            owner: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            market: market.address,
            yes_mint: market.yes_mint,
            no_mint: market.no_mint,
            pool: market.pool,
            yes,
            no,
            market_program: pmamm::ID,
            token_program: TOKEN,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        accounts.extend(self.observed());
        let ix = Instruction::new_with_bytes(brake::id(), &brake::instruction::BetClaim {}.data(), accounts);
        self.send(&[compute(), ix], signer, &[])
    }

    /// Hands `pairs` YES and as many NO back to the market for a unit each.
    pub fn bet_redeem(&mut self, signer: &Keypair, market: &Market, pairs: u64) -> Result<(), String> {
        let (yes, no) = self.outcome_accounts(market);
        let accounts = brake::accounts::BetRedeem {
            owner: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            market: market.address,
            yes_mint: market.yes_mint,
            no_mint: market.no_mint,
            pool: market.pool,
            yes,
            no,
            market_program: pmamm::ID,
            token_program: TOKEN,
        };
        let data = brake::instruction::BetRedeem { pairs }.data();
        let ix = Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None));
        self.send(&[ix], signer, &[])
    }

    pub fn bet_write_off(&mut self, signer: &Keypair, market: &Market) -> Result<(), String> {
        self.bet_write_off_with(signer, market.address, (market.yes_mint, market.no_mint))
    }

    /// The same naming outcome mints of the caller's choosing, with the authority's accounts of those mints.
    pub fn bet_write_off_with(
        &mut self,
        signer: &Keypair,
        market: Pubkey,
        (yes_mint, no_mint): (Pubkey, Pubkey),
    ) -> Result<(), String> {
        let accounts = brake::accounts::BetWriteOff {
            owner: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            market,
            yes_mint,
            no_mint,
            yes: token_account(&self.authority, &yes_mint),
            no: token_account(&self.authority, &no_mint),
            token_program: TOKEN,
        };
        let data = brake::instruction::BetWriteOff {}.data();
        let ix = Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None));
        self.send(&[ix], signer, &[])
    }

    /// A plain transfer of outcome tokens into the authority's account, which no instruction of the program sees.
    pub fn give_tokens(&mut self, from: &Keypair, mint: &Pubkey, amount: u64) {
        let source = token_account(&from.pubkey(), mint);
        let target = token_account(&self.authority, mint);
        let ix = spl_token_interface::instruction::transfer(&TOKEN, &source, &target, &from.pubkey(), &[], amount);
        self.send(&[ix.unwrap()], from, &[]).unwrap();
    }

    pub fn lamports(&self, address: &Pubkey) -> u64 {
        self.svm.get_account(address).map_or(0, |a| a.lamports)
    }

    pub fn withdraw_sol(&mut self, signer: &Keypair, lamports: u64) -> Result<(), String> {
        let accounts = brake::accounts::WithdrawSol {
            owner: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            system_program: SYSTEM,
        };
        let data = brake::instruction::WithdrawSol { lamports }.data();
        let ix = Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None));
        self.send(&[ix], signer, &[])
    }
}

impl World {
    pub fn units(limit: u32) -> Instruction {
        compute_units(limit)
    }

    pub fn next_counter(&mut self) -> u64 {
        self.counter += 1;
        self.counter
    }

    /// Stamps both prices with a publish time of the caller's choosing, whatever the chain clock says.
    pub fn stamp_prices(&mut self, publish_time: i64) {
        for oracle in [key(SOL_ORACLE), key(USDC_ORACLE)] {
            self.set_oracle(&oracle, self.oracle_price(&oracle), publish_time);
        }
    }

    /// Keeper instructions against the clock and the prices exactly as they stand.
    pub fn keeper_as_is(&mut self, ixs: Vec<Instruction>) -> Result<(), String> {
        self.svm.expire_blockhash();
        let ixs: Vec<Instruction> = std::iter::once(compute()).chain(ixs).collect();
        let message = Message::new_with_blockhash(&ixs, Some(&key(KEEPER)), &self.svm.latest_blockhash());
        self.run(VersionedTransaction {
            signatures: vec![Default::default()],
            message: VersionedMessage::Legacy(message),
        })
    }

    /// Fills and closes an open request without moving the clock or the prices.
    pub fn fill_as_is(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.keeper_as_is(vec![self.increase_ix(side, request), self.close_request_ix(side, request, true)])
    }

    /// Executes and closes a close request without moving the clock or the prices.
    pub fn exit_as_is(&mut self, side: Side, request: &Pubkey) -> Result<(), String> {
        self.keeper_as_is(vec![self.decrease_ix(side, request), self.close_request_ix(side, request, false)])
    }

    /// The open instruction for arguments the caller picks, and the request it names.
    pub fn open_ix(&self, signer: &Keypair, side: Side, args: PerpOpenArgs) -> (Instruction, Pubkey) {
        self.open_ix_priced_by(signer, side, args, key(SOL_ORACLE))
    }

    /// The same against a price account of the caller's choosing.
    pub fn open_ix_priced_by(
        &self,
        signer: &Keypair,
        side: Side,
        args: PerpOpenArgs,
        oracle: Pubkey,
    ) -> (Instruction, Pubkey) {
        let request = jupiter::request_address(&self.position(side), args.counter, true);
        let data = brake::instruction::PerpOpen { args }.data();
        (self.request_ix(signer, side, request, oracle, data), request)
    }

    /// Sixteen bytes of any account, as the number Jupiter keeps there.
    pub fn u128_at(&self, address: &Pubkey, at: usize) -> u128 {
        let account = self.svm.get_account(address).expect("account missing");
        u128::from_le_bytes(account.data[at..at + 16].try_into().unwrap())
    }

    /// The close instruction for arguments the caller picks, and the request it names.
    pub fn close_ix(&self, signer: &Keypair, side: Side, args: PerpCloseArgs) -> (Instruction, Pubkey) {
        let request = jupiter::request_address(&self.position(side), args.counter, false);
        let data = brake::instruction::PerpClose { args }.data();
        (self.request_ix(signer, side, request, key(SOL_ORACLE), data), request)
    }

    pub fn position_u64(&self, side: Side, at: usize) -> u64 {
        self.position_field(side, at)
    }

    pub fn usdc_mint() -> Pubkey {
        key(USDC)
    }

    /// Someone else hands the market equal numbers of YES and NO and takes that much collateral out.
    pub fn outside_redeem_pair(&mut self, holder: &Keypair, market: &Market, pairs: u64) -> Result<(), String> {
        let who = holder.pubkey();
        let mut data = vec![157, 102, 125, 192, 31, 48, 165, 114];
        data.extend_from_slice(&pairs.to_le_bytes());
        let accounts = vec![
            AccountMeta::new(who, true),
            ro(market.address),
            ro(market.mint),
            rw(market.yes_mint),
            rw(market.no_mint),
            rw(market.pool),
            rw(token_account(&who, &market.yes_mint)),
            rw(token_account(&who, &market.no_mint)),
            rw(token_account(&who, &market.mint)),
            ro(TOKEN),
        ];
        self.send(&[Instruction::new_with_bytes(pmamm::ID, &data, accounts)], holder, &[])
    }

    /// The creator, the market's only liquidity provider, takes all of it back as outcome tokens.
    pub fn maker_withdraws_liquidity(&mut self, market: &Market) -> Result<(), String> {
        self.advance(1);
        let maker = self.maker.insecure_clone();
        let who = maker.pubkey();
        let position = Pubkey::find_program_address(&[b"lp", market.address.as_ref(), who.as_ref()], &pmamm::ID).0;
        let shares = self.svm.get_account(&position).expect("no liquidity position").data[72..88].to_vec();
        let open = |mint: &Pubkey| {
            spl_associated_token_account_interface::instruction::create_associated_token_account_idempotent(
                &who, &who, mint, &TOKEN,
            )
        };
        let mut data = vec![149, 158, 33, 185, 47, 243, 253, 31];
        data.extend_from_slice(&shares);
        let accounts = vec![
            AccountMeta::new(who, true),
            rw(market.address),
            ro(market.mint),
            rw(market.yes_mint),
            rw(market.no_mint),
            rw(position),
            rw(token_account(&who, &market.yes_mint)),
            rw(token_account(&who, &market.no_mint)),
            ro(TOKEN),
        ];
        let withdraw = Instruction::new_with_bytes(pmamm::ID, &data, accounts);
        let ixs = [compute_units(MARKET_UNITS), open(&market.yes_mint), open(&market.no_mint), withdraw];
        self.send(&ixs, &maker, &[])
    }
}
