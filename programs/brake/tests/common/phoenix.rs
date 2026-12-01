//! A Phoenix exchange for the tests to trade on. It is not a copy of mainnet: the mainnet program
//! binaries are loaded as they are, and the exchange is then built from nothing by replaying the
//! setup instructions Phoenix publishes for local testing (`fixtures/phoenix/localnet.json`). Every
//! exchange authority, market, oracle and maker in it is one of that file's deterministic test keys.
//!
//! One thing is changed on the way in: where the file creates a mint of its own for Ember to wrap,
//! the test USDC is named instead, so that one vault can trade all three venues in one test.

use {
    super::*,
    base64::Engine,
    brake::{instructions::PhoenixOrderArgs, phoenix, state::PhoenixPosition},
    serde_json::Value,
    sha2::{Digest, Sha256},
    std::collections::HashMap,
};

/// Asset ids of the three markets the setup file creates.
pub const BTC: u64 = 0;
pub const ETH: u64 = 1;
pub const SOL: u64 = 2;

/// Capability flags of an account as registered, and once Phoenix's side has signed.
pub const FROZEN: u32 = 0b000110;
pub const ACTIVE: u32 = 0b111110;

/// The permission Phoenix gives the key that activates accounts.
const ONBOARDING: u64 = 1 << 4;

/// Phoenix's own refusals, by number.
pub const NOT_THE_AUTHORITY: u32 = 4097;
pub const CAPABILITY_DENIED: u32 = 16385;
pub const NOT_LIQUIDATABLE: u32 = 28929;

/// Created once by the file; the test USDC stands in for it.
const ONE_OFF: [&str; 1] = ["createFakeUsdcMint"];

/// The file's oracle stamps its first prices with this and counts up.
const FIRST_STAMP: u64 = 1_900_000_000;

/// Where mainnet's global config keeps its native SOL collateral settings, and how long they are.
const SOL_SETTINGS: usize = 776;
const SOL_SETTINGS_LEN: usize = 320;

pub struct Exchange {
    file: Value,
    signers: HashMap<String, Keypair>,
    by_key: HashMap<Pubkey, String>,
    /// Addresses in the file that depend on the mint it would have created.
    renamed: HashMap<Pubkey, Pubkey>,
    stamp: u64,
    permission: Option<Pubkey>,
}

fn text(value: &Value) -> &str {
    value.as_str().expect("text in the setup file")
}

fn list(value: &Value) -> &Vec<Value> {
    value.as_array().expect("list in the setup file")
}

/// Phoenix tags its instructions as Anchor does.
pub fn tag(name: &str) -> [u8; 8] {
    Sha256::digest(format!("global:{name}").as_bytes())[..8].try_into().unwrap()
}

fn optional(data: &mut Vec<u8>, value: Option<u64>) {
    match value {
        Some(v) => {
            data.push(1);
            data.extend_from_slice(&v.to_le_bytes());
        }
        None => data.push(0),
    }
}

pub fn refused_by_phoenix<T: std::fmt::Debug>(result: Result<T, String>, code: u32) {
    let text = result.expect_err("should have been refused");
    assert!(text.contains(&format!("Custom({code})")), "expected Phoenix error {code}, got {text}");
}

/// A refusal by one of the account checks Anchor runs before the program's own code.
pub fn refused_by_a_constraint<T: std::fmt::Debug>(result: Result<T, String>, (name, code): (&str, u32)) {
    thrown(result, name, code);
}

pub const WRONG_ADDRESS: (&str, u32) = ("ConstraintAddress", 2012);
pub const WRONG_TOKEN_OWNER: (&str, u32) = ("ConstraintTokenOwner", 2015);

impl Exchange {
    fn load(name: &str) -> Vec<u8> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/phoenix").join(name);
        std::fs::read(path).expect("run scripts/fetch-phoenix-fixtures.sh first")
    }

    fn keypair(base: &str, seed: &str) -> Keypair {
        Keypair::new_from_array(Sha256::digest(format!("{base}-{seed}").as_bytes()).into())
    }

    pub fn address(&self, name: &str) -> Pubkey {
        key(text(&self.file["addresses"][name]))
    }

    /// The trader index and the active trader buffer, as every call on a trader account names them.
    pub fn lists(&self) -> Vec<Pubkey> {
        ["globalTraderIndex", "activeTraderBuffer"]
            .iter()
            .flat_map(|name| list(&self.file["addresses"][*name]))
            .map(|a| key(text(a)))
            .collect()
    }

    /// The token Ember wraps USDC into, which Phoenix takes as collateral.
    pub fn collateral_mint(&self) -> Pubkey {
        let mint = list(&self.file["mints"]).iter().find(|m| text(&m["name"]) == "phoenixCollateral").expect("mint");
        key(text(&mint["pubkey"]))
    }

    pub fn signer(&self, seed: &str) -> &Keypair {
        self.signers.get(seed).unwrap_or_else(|| panic!("no signer {seed}"))
    }

    fn market(&self, symbol: &str) -> &Value {
        list(&self.file["markets"]).iter().find(|m| text(&m["symbol"]) == symbol).expect("market")
    }

    /// Order book and spline accounts of a market.
    pub fn book(&self, symbol: &str) -> (Pubkey, Pubkey) {
        let market = self.market(symbol);
        (key(text(&market["orderbook"])), key(text(&market["spline"])))
    }

    /// A dollar price in the market's ticks.
    pub fn ticks(&self, symbol: &str, usd: f64) -> u64 {
        let market = self.market(symbol);
        let per_lot = 10f64.powi(6 - market["baseLotDecimals"].as_i64().unwrap() as i32);
        (usd * per_lot / market["tickSizeInQuoteLotsPerBaseLot"].as_u64().unwrap() as f64).round() as u64
    }

    /// One of the file's funded traders: its key's seed and its trader account.
    pub fn actor(&self, name: &str) -> (String, Pubkey) {
        let actor = list(&self.file["actors"]).iter().find(|a| text(&a["name"]) == name).expect("actor");
        (text(&actor["seed"]).to_string(), key(text(&actor["traderAccount"])))
    }

    fn transaction(&self, name: &str) -> &Value {
        ["setupTransactions", "actionTemplates"]
            .iter()
            .flat_map(|kind| list(&self.file[*kind]))
            .find(|t| text(&t["name"]) == name)
            .unwrap_or_else(|| panic!("no transaction {name} in the setup file"))
    }

    fn decode(&self, ix: &Value) -> Instruction {
        let accounts = list(&ix["accounts"])
            .iter()
            .map(|a| {
                let named = key(text(&a["pubkey"]));
                AccountMeta {
                    pubkey: *self.renamed.get(&named).unwrap_or(&named),
                    is_signer: a["isSigner"].as_bool().unwrap(),
                    is_writable: a["isWritable"].as_bool().unwrap(),
                }
            })
            .collect();
        let data = base64::engine::general_purpose::STANDARD.decode(text(&ix["dataBase64"])).unwrap();
        Instruction { program_id: key(text(&ix["programId"])), accounts, data }
    }

    /// One instruction of the setup file, by the names it gives its transaction and instruction.
    pub fn instruction(&self, transaction: &str, name: &str) -> Instruction {
        let found = list(&self.transaction(transaction)["instructions"])
            .iter()
            .find(|i| text(&i["name"]) == name)
            .unwrap_or_else(|| panic!("no instruction {transaction}:{name}"));
        self.decode(found)
    }

    /// The same with everything after its tag replaced.
    fn instruction_with(&self, transaction: &str, name: &str, body: &[u8]) -> Instruction {
        let mut ix = self.instruction(transaction, name);
        ix.data.truncate(8);
        ix.data.extend_from_slice(body);
        ix
    }

    /// The accounts every call on a trader account starts with.
    fn head(&self, signer: Pubkey) -> Vec<AccountMeta> {
        vec![ro(phoenix::ID), ro(phoenix::LOG_AUTHORITY), rw(phoenix::GLOBAL_CONFIG), AccountMeta::new_readonly(signer, true)]
    }
}

/// What the trader account at `address` holds, read the way the program reads it.
fn decode_trader(data: &[u8]) -> (i64, u32, Vec<[u8; 40]>) {
    let count = u64::from_le_bytes(data[224..232].try_into().unwrap()) as usize;
    let entries = data[240..240 + count * 40].chunks_exact(40).map(|e| e.try_into().unwrap()).collect();
    (
        i64::from_le_bytes(data[88..96].try_into().unwrap()),
        u32::from_le_bytes(data[96..100].try_into().unwrap()),
        entries,
    )
}

impl World {
    /// A world with the exchange built and its prices fresh.
    pub fn with_exchange() -> Self {
        let mut w = World::new();
        for (program, file) in [(phoenix::ID, "eternal.so"), (phoenix::EMBER, "ember.so")] {
            w.svm.add_program(program, &Exchange::load(file)).unwrap();
        }

        let file: Value = serde_json::from_slice(&Exchange::load("localnet.json")).unwrap();
        let base = text(&file["keypairBaseSeed"]).to_string();
        let mut signers = HashMap::new();
        let mut by_key = HashMap::new();
        for signer in list(&file["signers"]) {
            let seed = text(&signer["seed"]);
            let keypair = Exchange::keypair(&base, seed);
            assert_eq!(keypair.pubkey(), key(text(&signer["pubkey"])), "signer {seed}");
            let lamports = signer["initialLamports"].as_u64().unwrap();
            if lamports > 0 {
                w.svm.airdrop(&keypair.pubkey(), lamports).unwrap();
            }
            by_key.insert(keypair.pubkey(), seed.to_string());
            signers.insert(seed.to_string(), keypair);
        }

        let made = list(&file["mints"]).iter().find(|m| text(&m["name"]) == "fakeUsdc").map(|m| key(text(&m["pubkey"])));
        let mut renamed = HashMap::from([(made.expect("the mint the file creates"), key(USDC))]);
        for actor in list(&file["actors"]) {
            let owner = key(text(&actor["pubkey"]));
            renamed.insert(key(text(&actor["fakeUsdcTokenAccount"])), usdc_account(&owner));
        }

        // the file has its payer print the collateral, so the payer becomes the test's mint authority
        let payer = signers.get("payer").unwrap().insecure_clone();
        let mut mint = w.svm.get_account(&key(USDC)).unwrap();
        mint.data[4..36].copy_from_slice(payer.pubkey().as_ref());
        w.svm.set_account(key(USDC), mint).unwrap();
        w.mint_authority = payer;

        w.exchange = Some(Exchange { file, signers, by_key, renamed, stamp: FIRST_STAMP, permission: None });
        let names: Vec<String> = list(&w.exchange().file["setupTransactions"])
            .iter()
            .map(|t| text(&t["name"]).to_string())
            .filter(|name| !ONE_OFF.contains(&name.as_str()))
            .collect();
        for name in names {
            w.replay(&name);
        }

        // the file's deposits start a cooldown counted in slots, and prices go stale by slot
        w.skip_slots(200);
        w.replay("oracleSetPrices");
        w.replay("splineUpdatePrices");
        w.replay("orderbookPlaceLevels");
        // mainnet runs gated, with a withdrawal fee of half a dollar and no cooldown after a deposit
        w.gate();
        w.set_withdraw_fees(Some(0), Some(500_000), Some(500_000));
        w
    }

    /// The exchange, and a vault that holds `deposit`, with its Phoenix account registered through
    /// the program and activated by the stand-in for Phoenix's own key.
    pub fn with_phoenix(rules: Rules, deposit: u64) -> (Self, Keypair) {
        let mut w = World::with_exchange();
        let owner = w.wallet(deposit);
        w.open_vault(&owner, rules).unwrap();
        w.deposit(&owner, deposit).unwrap();
        w.phoenix_register(&owner).unwrap();
        w.activate(&w.trader()).unwrap();
        (w, owner)
    }

    pub fn exchange(&self) -> &Exchange {
        self.exchange.as_ref().expect("no exchange in this world")
    }

    pub fn skip_slots(&mut self, slots: u64) {
        let slot = self.svm.get_sysvar::<Clock>().slot + slots;
        self.svm.warp_to_slot(slot);
        self.set_time(self.now);
    }

    /// Sends instructions signed by whichever of the file's keys they name.
    pub fn send_as(&mut self, ixs: Vec<Instruction>, payer: &str) -> Result<(), String> {
        let exchange = self.exchange();
        let payer = exchange.signer(payer).insecure_clone();
        let mut signers: Vec<Keypair> = Vec::new();
        for meta in ixs.iter().flat_map(|ix| ix.accounts.iter()).filter(|m| m.is_signer) {
            if meta.pubkey != payer.pubkey() && signers.iter().all(|s| s.pubkey() != meta.pubkey) {
                let seed = exchange.by_key.get(&meta.pubkey).unwrap_or_else(|| panic!("no key for {}", meta.pubkey));
                signers.push(exchange.signer(seed).insecure_clone());
            }
        }
        let ixs: Vec<Instruction> = std::iter::once(compute_units(1_400_000)).chain(ixs).collect();
        let signers: Vec<&Keypair> = signers.iter().collect();
        self.send(&ixs, &payer, &signers)
    }

    /// Replays one named transaction of the setup file, an instruction at a time as its authors do.
    pub fn replay(&mut self, name: &str) {
        let exchange = self.exchange();
        let transaction = exchange.transaction(name);
        let seeds: Vec<&str> = list(&transaction["signerSeeds"]).iter().map(text).collect();
        let payer = if seeds.contains(&"payer") { "payer" } else { seeds[0] }.to_string();
        let ixs: Vec<(String, Instruction)> = list(&transaction["instructions"])
            .iter()
            .map(|ix| (text(&ix["name"]).to_string(), exchange.decode(ix)))
            .collect();
        for (label, ix) in ixs {
            self.send_as(vec![ix], &payer).unwrap_or_else(|e| panic!("{name}:{label} failed\n{e}"));
        }
    }

    /// Compute units each call of `program` used in the last transaction that went through.
    pub fn units_of(&self, program: &Pubkey) -> Vec<u64> {
        let start = format!("Program {program} consumed ");
        self.logs.iter().filter_map(|l| l.strip_prefix(&start)?.split(' ').next()?.parse().ok()).collect()
    }

    // What only the exchange's own authority can do. Here that is the file's payer key.

    /// Switches the exchange to the setting mainnet runs with: new accounts start frozen.
    fn gate(&mut self) {
        let root = self.exchange().signer("payer").pubkey();
        let mut data = tag("change_exchange_status").to_vec();
        // active and gated set, maintenance left as it is
        data.extend_from_slice(&[1, 1, 1, 1, 0]);
        let accounts = vec![
            ro(phoenix::ID),
            ro(phoenix::LOG_AUTHORITY),
            rw(phoenix::GLOBAL_CONFIG),
            AccountMeta::new_readonly(root, true),
            rw(root),
        ];
        self.send_as(vec![Instruction::new_with_bytes(phoenix::ID, &data, accounts)], "payer").unwrap();
    }

    /// On mainnet a key Phoenix holds co-signs the activation of every new account. Here the
    /// exchange's authority grants a throwaway key the same permission, and that key signs the
    /// same instruction with the same accounts.
    pub fn onboarder(&mut self) -> (Keypair, Pubkey) {
        let onboarder = Exchange::keypair("brake-tests", "onboarder");
        if let Some(permission) = self.exchange().permission {
            return (onboarder, permission);
        }
        self.svm.airdrop(&onboarder.pubkey(), 1_000_000_000).unwrap();
        let exchange = self.exchange();
        let root = exchange.signer("payer").pubkey();
        let permission = Pubkey::find_program_address(
            &[b"permission", root.as_ref(), onboarder.pubkey().as_ref()],
            &phoenix::ID,
        )
        .0;
        let mut create = exchange.instruction("oracleSetPrices", "createOraclePermission");
        create.accounts[3].pubkey = permission;
        create.accounts[5].pubkey = onboarder.pubkey();
        let mut body = ONBOARDING.to_le_bytes().to_vec();
        body.extend_from_slice(&[0, 0]);
        let mut set = exchange.instruction_with("oracleSetPrices", "setOraclePermission", &body);
        set.accounts[2].pubkey = permission;
        set.accounts[4].pubkey = onboarder.pubkey();
        self.send_as(vec![create, set], "payer").unwrap();
        self.exchange.as_mut().unwrap().permission = Some(permission);
        (onboarder, permission)
    }

    /// The activation instruction as `signer` would send it with `permission`.
    pub fn activation(&self, trader: &Pubkey, signer: &Pubkey, permission: &Pubkey) -> Instruction {
        let mut ix = self.exchange().instruction("seedTaker0Collateral", "enableTaker0TraderCapabilities");
        ix.accounts[3].pubkey = *signer;
        ix.accounts[4].pubkey = *permission;
        ix.accounts[5].pubkey = *trader;
        ix
    }

    pub fn activate(&mut self, trader: &Pubkey) -> Result<(), String> {
        let (onboarder, permission) = self.onboarder();
        let ix = self.activation(trader, &onboarder.pubkey(), &permission);
        self.send(&[ix], &onboarder, &[])
    }

    /// Cooldown after a deposit in slots, the withdrawal fee and the fee for a queued one.
    pub fn set_withdraw_fees(&mut self, cooldown: Option<u64>, fee: Option<u64>, queued: Option<u64>) {
        let mut body = Vec::new();
        for value in [cooldown, fee, queued] {
            optional(&mut body, value);
        }
        let ix = self.exchange().instruction_with("initializeExchange", "setWithdrawCooldown", &body);
        self.send_as(vec![ix], "payer").unwrap();
    }

    /// The budget every trader's withdrawals share, and what it regains each slot.
    pub fn set_withdraw_budget(&mut self, budget: u64, per_slot: u64) {
        let mut body = Vec::new();
        optional(&mut body, Some(budget));
        optional(&mut body, Some(per_slot));
        let ix = self.exchange().instruction_with("initializeExchange", "updateWithdrawRateLimits", &body);
        self.send_as(vec![ix], "payer").unwrap();
    }

    /// Native SOL collateral is live on mainnet. The setup file's own way of configuring it is
    /// refused by the deployed binary, so the settings are copied out of mainnet's global config
    /// and pointed at the local SOL market. This is the one place account bytes are written.
    pub fn enable_sol_collateral(&mut self) {
        let ix = self.exchange().instruction("sol-collateral-setup", "sol-collateral-availability");
        self.send_as(vec![ix], "payer").unwrap();
        let mainnet = Exchange::load("global_config.bin");
        let mut config = self.svm.get_account(&phoenix::GLOBAL_CONFIG).unwrap();
        let at = SOL_SETTINGS;
        config.data[at..at + SOL_SETTINGS_LEN].copy_from_slice(&mainnet[at..at + SOL_SETTINGS_LEN]);
        config.data[at + 36..at + 40].copy_from_slice(&(SOL as u32).to_le_bytes());
        config.data[at + 56..at + 64].copy_from_slice(&0u64.to_le_bytes());
        self.svm.set_account(phoenix::GLOBAL_CONFIG, config).unwrap();
        self.publish_prices(150.0, 150.0);
    }

    // Prices and liquidity, by the file's oracle, spline and maker keys.

    /// Mark and spot prices for all three markets, with SOL's as given.
    pub fn publish_prices(&mut self, sol_perp: f64, sol_spot: f64) {
        let exchange = self.exchange.as_mut().unwrap();
        exchange.stamp += 1;
        let stamp = exchange.stamp;
        let atoms = |usd: f64| (usd * 1_000.0).round() as u64;
        let mut body = stamp.to_le_bytes().to_vec();
        body.extend_from_slice(&3u32.to_le_bytes());
        for (symbol, perp, spot) in [("BTC", 100_000.0, 100_000.0), ("ETH", 3_500.0, 3_500.0), ("SOL", sol_perp, sol_spot)] {
            let mut name = [0u8; 16];
            name[..symbol.len()].copy_from_slice(symbol.as_bytes());
            body.extend_from_slice(&name);
            // the perp price is optional, and both are in thousandths of a dollar
            body.push(1);
            body.extend_from_slice(&atoms(perp).to_le_bytes());
            body.push(3);
            body.extend_from_slice(&atoms(spot).to_le_bytes());
            body.push(3);
        }
        body.push(0);
        let ix = self.exchange().instruction_with("oracleSetPrices", "updateOraclePrices", &body);
        self.send_as(vec![ix], "price-oracle").unwrap();
    }

    /// The maker's resting SOL orders, replacing whatever it had: (price, base lots) a side.
    pub fn quote_sol(&mut self, bids: &[(f64, u64)], asks: &[(f64, u64)]) {
        let exchange = self.exchange();
        let cancel = exchange.instruction("orderbookCancelLevels", "cancelSOLMakerLevels");
        let mut body = Vec::new();
        for side in [bids, asks] {
            body.extend_from_slice(&(side.len() as u32).to_le_bytes());
            for (price, lots) in side {
                body.extend_from_slice(&exchange.ticks("SOL", *price).to_le_bytes());
                body.extend_from_slice(&lots.to_le_bytes());
                body.push(0);
            }
        }
        body.extend_from_slice(&[0, 0]);
        let place = exchange.instruction_with("orderbookPlaceLevels", "placeSOLMakerLevels", &body);
        self.send_as(vec![cancel], "orderbook-trader").unwrap();
        self.send_as(vec![place], "orderbook-trader").unwrap();
    }

    /// Oracle, spline and the maker's quotes all moved to a new SOL price.
    pub fn move_sol(&mut self, usd: f64) {
        self.publish_prices(usd, usd);
        let mut body = self.exchange().ticks("SOL", usd).to_le_bytes().to_vec();
        // no slot named, regions refreshed
        body.extend_from_slice(&[0, 1]);
        let ix = self.exchange().instruction_with("splineUpdatePrices", "updateSOLSplinePrice", &body);
        self.send_as(vec![ix], "spline-trader").unwrap();
        self.quote_sol(&[(usd - 0.1, 4_000), (usd - 0.5, 5_000)], &[(usd + 0.1, 4_000), (usd + 0.5, 5_000)]);
    }

    /// Hours pass with the perp price held away from spot, which is what funding is charged on.
    pub fn hours_pass(&mut self, hours: u64, sol_perp: f64, sol_spot: f64) {
        for _ in 0..hours {
            self.now += 3_600;
            self.exchange.as_mut().unwrap().stamp += 3_599;
            self.skip_slots(9_000);
            self.publish_prices(sol_perp, sol_spot);
        }
    }

    // What anyone can do to somebody else's trader account.

    /// One of the file's traders moves collateral from its own account into `to`.
    pub fn transfer_collateral(&mut self, from: &str, to: &Pubkey, amount: u64) -> Result<(), String> {
        let exchange = self.exchange();
        let (seed, source) = exchange.actor(from);
        let signer = exchange.signer(&seed).pubkey();
        let mut data = tag("transfer_collateral").to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        let mut accounts = vec![
            ro(phoenix::ID),
            ro(phoenix::LOG_AUTHORITY),
            ro(phoenix::GLOBAL_CONFIG),
            AccountMeta::new_readonly(signer, true),
            rw(source),
            rw(*to),
            ro(exchange.address("perpAssetMap")),
        ];
        accounts.extend(exchange.lists().into_iter().map(rw));
        self.send_as(vec![Instruction::new_with_bytes(phoenix::ID, &data, accounts)], &seed)
    }

    /// One of the file's traders withdraws from its own account, which uses up the shared budget.
    pub fn actor_withdraws(&mut self, name: &str, amount: u64) -> Result<(), String> {
        let exchange = self.exchange();
        let (seed, trader) = exchange.actor(name);
        let signer = exchange.signer(&seed).pubkey();
        let mut data = tag("withdraw_funds").to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        let mut accounts = exchange.head(signer);
        accounts.extend([
            rw(trader),
            rw(exchange.address("perpAssetMap")),
            rw(exchange.address("globalVault")),
            rw(token_account(&signer, &exchange.collateral_mint())),
            ro(TOKEN),
        ]);
        accounts.extend(exchange.lists().into_iter().map(rw));
        accounts.push(rw(exchange.address("withdrawQueue")));
        self.send_as(vec![Instruction::new_with_bytes(phoenix::ID, &data, accounts)], &seed)
    }

    /// `liquidate_via_market_order` on the vault's account, laid out as in a mainnet liquidation
    /// and signed by a key that holds nothing at Phoenix.
    pub fn liquidate_at_phoenix(&mut self, liquidator: &Keypair, base_lots: u64, price: f64) -> Result<(), String> {
        let exchange = self.exchange();
        let (book, spline) = exchange.book("SOL");
        let trader = self.trader();
        let mut data = tag("liquidate_via_market_order").to_vec();
        data.extend_from_slice(exchange.collateral_mint().as_ref());
        data.extend_from_slice(&base_lots.to_le_bytes());
        data.extend_from_slice(&exchange.ticks("SOL", price).to_le_bytes());
        data.push(0);
        data.extend_from_slice(&50u64.to_le_bytes());
        let mut accounts = vec![
            ro(phoenix::ID),
            ro(phoenix::LOG_AUTHORITY),
            rw(phoenix::GLOBAL_CONFIG),
            AccountMeta::new(liquidator.pubkey(), true),
            rw(trader),
            rw(trader),
            rw(exchange.address("perpAssetMap")),
        ];
        accounts.extend(exchange.lists().into_iter().map(rw));
        accounts.extend([rw(book), rw(spline)]);
        let ixs = [compute_units(1_400_000), Instruction::new_with_bytes(phoenix::ID, &data, accounts)];
        self.send(&ixs, liquidator, &[])
    }

    /// Anyone can pay to make room in a trader account, send it SOL and have Phoenix count it.
    pub fn sync_sol_in(&mut self, from: &Keypair, lamports: u64) -> Result<(), String> {
        let trader = self.trader();
        let fixed = [ro(phoenix::ID), ro(phoenix::LOG_AUTHORITY)];
        let mut room = fixed.to_vec();
        room.extend([ro(phoenix::GLOBAL_CONFIG), AccountMeta::new(from.pubkey(), true), ro(self.authority), rw(trader), ro(SYSTEM)]);
        let mut transfer = 2u32.to_le_bytes().to_vec();
        transfer.extend_from_slice(&lamports.to_le_bytes());
        let mut sync = fixed.to_vec();
        sync.extend([rw(phoenix::GLOBAL_CONFIG), rw(trader)]);
        sync.extend(self.exchange().lists().into_iter().map(rw));
        let ixs = [
            compute_units(1_400_000),
            Instruction::new_with_bytes(phoenix::ID, &tag("realloc_trader"), room),
            Instruction::new_with_bytes(SYSTEM, &transfer, vec![AccountMeta::new(from.pubkey(), true), rw(trader)]),
            Instruction::new_with_bytes(phoenix::ID, &tag("sync_native"), sync),
        ];
        self.send(&ixs, from, &[])
    }

    /// Phoenix lets anyone register the account of anyone's authority and pick its settings.
    pub fn register_from_outside(&mut self, payer: &Keypair, max_positions: u32) -> Result<(), String> {
        let mut body = max_positions.to_le_bytes().to_vec();
        body.extend_from_slice(&[0; 6]);
        let mut ix = self.exchange().instruction_with("seedTaker0Collateral", "registerTaker0Trader", &body);
        ix.accounts[3].pubkey = payer.pubkey();
        ix.accounts[4].pubkey = self.authority;
        ix.accounts[5].pubkey = self.trader();
        self.send(&[ix], payer, &[])
    }

    /// Writes over an account's bytes. Only for what nobody could bring about through Phoenix.
    pub fn overwrite(&mut self, address: &Pubkey, at: usize, bytes: &[u8]) {
        let mut account = self.svm.get_account(address).expect("account missing");
        account.data[at..at + bytes.len()].copy_from_slice(bytes);
        self.svm.set_account(*address, account).unwrap();
    }

    /// A key with SOL and nothing else.
    pub fn stranger(&mut self) -> Keypair {
        let stranger = Keypair::new();
        self.svm.airdrop(&stranger.pubkey(), 10_000_000_000).unwrap();
        stranger
    }

    // The vault's account as Phoenix holds it.

    pub fn trader(&self) -> Pubkey {
        phoenix::trader_address(&self.authority)
    }

    pub fn account_data(&self, address: &Pubkey) -> Vec<u8> {
        self.svm.get_account(address).map(|a| a.data).unwrap_or_default()
    }

    pub fn collateral_of(&self, trader: &Pubkey) -> i64 {
        decode_trader(&self.account_data(trader)).0
    }

    pub fn collateral(&self) -> i64 {
        self.collateral_of(&self.trader())
    }

    pub fn trader_flags(&self) -> u32 {
        decode_trader(&self.account_data(&self.trader())).1
    }

    /// Every entry of the vault's position map, positions and other collateral alike.
    pub fn entries(&self) -> Vec<[u8; 40]> {
        decode_trader(&self.account_data(&self.trader())).2
    }

    /// The position in one market of the trader account at `trader`.
    pub fn position_of(&self, trader: &Pubkey, asset: u64) -> Option<PhoenixPosition> {
        decode_trader(&self.account_data(trader)).2.iter().find_map(|e| {
            let word = |at: usize| i64::from_le_bytes(e[at..at + 8].try_into().unwrap());
            (word(0) as u64 == asset).then(|| PhoenixPosition {
                asset,
                base: word(8),
                quote: word(16),
                funding: word(32) >> 8,
            })
        })
    }

    pub fn position_at_phoenix(&self, asset: u64) -> Option<PhoenixPosition> {
        self.position_of(&self.trader(), asset)
    }

    /// Where the authority holds the wrapped token on its way in and out.
    pub fn phoenix_token(&self) -> Pubkey {
        token_account(&self.authority, &self.exchange().collateral_mint())
    }

    // The program's Phoenix instructions.

    pub fn phoenix_register_ix(&self, owner: &Pubkey) -> Instruction {
        let accounts = brake::accounts::PhoenixRegister {
            owner: *owner,
            vault: self.vault,
            authority: self.authority,
            trader: self.trader(),
            phoenix_mint: self.exchange().collateral_mint(),
            phoenix_token: self.phoenix_token(),
            global_config: phoenix::GLOBAL_CONFIG,
            log_authority: phoenix::LOG_AUTHORITY,
            phoenix: phoenix::ID,
            token_program: TOKEN,
            associated_token_program: ATA,
            system_program: SYSTEM,
        };
        let data = brake::instruction::PhoenixRegister {}.data();
        Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None))
    }

    pub fn phoenix_register(&mut self, owner: &Keypair) -> Result<(), String> {
        let ix = self.phoenix_register_ix(&owner.pubkey());
        self.send(&[compute(), ix], owner, &[])
    }

    /// Jupiter's accounts for an instruction that adds risk, then the exchange's two lists.
    fn phoenix_tail(&self, adds_risk: bool) -> Vec<AccountMeta> {
        let mut accounts = if adds_risk { self.watched() } else { Vec::new() };
        accounts.extend(self.exchange().lists().into_iter().map(rw));
        accounts
    }

    pub fn phoenix_deposit_ix(&self, signer: &Pubkey, amount: u64) -> Instruction {
        let exchange = self.exchange();
        let mut accounts = brake::accounts::PhoenixDeposit {
            signer: *signer,
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            phoenix_token: self.phoenix_token(),
            phoenix_mint: exchange.collateral_mint(),
            trader: self.trader(),
            global_config: phoenix::GLOBAL_CONFIG,
            log_authority: phoenix::LOG_AUTHORITY,
            global_vault: exchange.address("globalVault"),
            ember_state: phoenix::EMBER_STATE,
            ember_vault: phoenix::EMBER_VAULT,
            ember: phoenix::EMBER,
            phoenix: phoenix::ID,
            token_program: TOKEN,
        }
        .to_account_metas(None);
        accounts.extend(self.phoenix_tail(true));
        Instruction::new_with_bytes(brake::id(), &brake::instruction::PhoenixDeposit { amount }.data(), accounts)
    }

    pub fn phoenix_deposit(&mut self, signer: &Keypair, amount: u64) -> Result<(), String> {
        let ix = self.phoenix_deposit_ix(&signer.pubkey(), amount);
        self.send(&[compute(), ix], signer, &[])
    }

    pub fn phoenix_order_ix(&self, signer: &Pubkey, symbol: &str, args: PhoenixOrderArgs) -> Instruction {
        let exchange = self.exchange();
        let (orderbook, spline) = exchange.book(symbol);
        let mut accounts = brake::accounts::PhoenixOrder {
            signer: *signer,
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            trader: self.trader(),
            global_config: phoenix::GLOBAL_CONFIG,
            log_authority: phoenix::LOG_AUTHORITY,
            perp_asset_map: exchange.address("perpAssetMap"),
            orderbook,
            spline,
            phoenix: phoenix::ID,
        }
        .to_account_metas(None);
        accounts.extend(self.phoenix_tail(!args.reduce_only));
        Instruction::new_with_bytes(brake::id(), &brake::instruction::PhoenixOrder { args }.data(), accounts)
    }

    /// A SOL market order for `lots` hundredths of a SOL at `limit` dollars or better.
    pub fn phoenix_order(&mut self, signer: &Keypair, sell: bool, lots: u64, limit: f64, reduce_only: bool) -> Result<(), String> {
        let args = PhoenixOrderArgs {
            sell,
            base_lots: lots,
            min_base_lots: lots,
            price_limit: self.exchange().ticks("SOL", limit),
            reduce_only,
        };
        let ix = self.phoenix_order_ix(&signer.pubkey(), "SOL", args);
        self.send(&[compute(), ix], signer, &[])
    }

    pub fn phoenix_buy(&mut self, signer: &Keypair, lots: u64, limit: f64) -> Result<(), String> {
        self.phoenix_order(signer, false, lots, limit, false)
    }

    pub fn phoenix_sell(&mut self, signer: &Keypair, lots: u64, limit: f64) -> Result<(), String> {
        self.phoenix_order(signer, true, lots, limit, false)
    }

    /// Sells to shrink a long, or buys to shrink a short.
    pub fn phoenix_reduce(&mut self, signer: &Keypair, sell: bool, lots: u64, limit: f64) -> Result<(), String> {
        self.phoenix_order(signer, sell, lots, limit, true)
    }

    pub fn phoenix_withdraw_ix(&self, signer: &Pubkey, amount: u64) -> Instruction {
        let exchange = self.exchange();
        let mut accounts = brake::accounts::PhoenixWithdraw {
            signer: *signer,
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            phoenix_token: self.phoenix_token(),
            phoenix_mint: exchange.collateral_mint(),
            trader: self.trader(),
            global_config: phoenix::GLOBAL_CONFIG,
            log_authority: phoenix::LOG_AUTHORITY,
            perp_asset_map: exchange.address("perpAssetMap"),
            global_vault: exchange.address("globalVault"),
            withdraw_queue: exchange.address("withdrawQueue"),
            ember_state: phoenix::EMBER_STATE,
            ember_vault: phoenix::EMBER_VAULT,
            ember: phoenix::EMBER,
            phoenix: phoenix::ID,
            token_program: TOKEN,
        }
        .to_account_metas(None);
        accounts.extend(self.phoenix_tail(false));
        Instruction::new_with_bytes(brake::id(), &brake::instruction::PhoenixWithdraw { amount }.data(), accounts)
    }

    pub fn phoenix_withdraw(&mut self, signer: &Keypair, amount: u64) -> Result<(), String> {
        let ix = self.phoenix_withdraw_ix(&signer.pubkey(), amount);
        self.send(&[compute(), ix], signer, &[])
    }

    /// Sent by a key that has nothing to do with the vault.
    pub fn phoenix_sync(&mut self) -> Result<(), String> {
        let accounts =
            brake::accounts::PhoenixSync { vault: self.vault, authority: self.authority, trader: self.trader() };
        let data = brake::instruction::PhoenixSync {}.data();
        let ix = Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None));
        let cranker = self.cranker.insecure_clone();
        self.send(&[ix], &cranker, &[])
    }

    pub fn set_share(&mut self, signer: &Keypair, share_bps: u16) -> Result<(), String> {
        self.govern(signer, brake::instruction::SetShare { share_bps }.data())
    }

    /// Pays what is owed into `destination`.
    pub fn claim_share_to(&mut self, signer: &Keypair, destination: Pubkey) -> Result<(), String> {
        let accounts = brake::accounts::ClaimShare {
            signer: signer.pubkey(),
            vault: self.vault,
            authority: self.authority,
            token: self.token,
            mint: key(USDC),
            destination,
            token_program: TOKEN,
        };
        let data = brake::instruction::ClaimShare {}.data();
        let ix = Instruction::new_with_bytes(brake::id(), &data, accounts.to_account_metas(None));
        self.send(&[ix], signer, &[])
    }

    pub fn claim_share(&mut self, signer: &Keypair) -> Result<(), String> {
        let trader = self.state().trader;
        self.claim_share_to(signer, usdc_account(&trader))
    }

    /// What is owed to the second key, and the books the Phoenix leg keeps.
    pub fn phoenix_books(&self) -> (u64, u64, u64) {
        let vault = self.state();
        (vault.phoenix.book, vault.phoenix.reserved, vault.funded.owed)
    }
}
