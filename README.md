# Brake

Brake is a Solana program that holds a trader's USDC, places their trades on Jupiter Perps, on Phoenix perps and on the pm-AMM prediction market through accounts only the program can sign for, and refuses any trade that breaks three rules the owner set beforehand.

It runs today against the real Jupiter Perps, Phoenix and pm-AMM binaries in tests, and against the same three on a local chain. It is not on mainnet and it is not audited. What that leaves unproven is set out under [What is proven and what is not](#what-is-proven-and-what-is-not).

## The three rules

As `programs/brake/src/state.rs` implements them.

**1. A weekly loss limit.** An open, a bet or a move of money into Phoenix is accepted only if its collateral, stake or amount is no more than `weekly_loss - (lost + at_risk)`.

- `at_risk` is collateral and stakes sent out and not yet returned or written off. A request no keeper has filled yet counts. So does everything moved into the Phoenix account, from the moment it moves: Phoenix never holds more of the vault's money than the limit had room for.
- `lost` is the sum of eight daily buckets keyed by UTC day. A loss goes into the bucket of the day it is booked, and that bucket is cleared at the start of the eighth UTC day after. So a loss counts for at least seven days and at most eight. Eight calendar buckets is the smallest number that covers every 168 hour span.
- Money coming back first pays down what was put in. Anything beyond that is ignored. No instruction adds winnings to the limit or takes them off `lost`.

**2. A 24 hour lock after a wipeout.** `locked_until` is set to 24 hours after the moment the program records any of these:

- a position that is gone with no close request of the vault's behind it. Only the program can ask to close, so this is a liquidation, and the whole collateral is booked as lost;
- a close that returned less than a tenth of what was put in, which includes a position liquidated while its close was waiting;
- an add that filled after the position under it had been liquidated;
- a Phoenix position that is gone or different from how the program last left it. Only the program can trade the account, so somebody else closed it: a liquidator, Phoenix's backstop, or Phoenix itself.

While locked, `perp_open`, `bet_buy`, `phoenix_deposit` and a `phoenix_order` that adds risk fail with `Locked`. `perp_close`, `bet_sell`, `bet_redeem`, `bet_claim`, `bet_write_off`, `cancel_request`, `withdraw`, `phoenix_withdraw` and a reduce-only `phoenix_order` never read the lock or the weekly limit. `phoenix_withdraw` reads one rule, the leverage cap, and only while a Phoenix position is open and the book holds something: it may not take counted collateral from under a position past the cap. With nothing open, or nothing in the book, it reads nothing, and closing is never refused, so nothing is trapped. The owner can make the lock longer with `pause` and cannot make it shorter. A lost bet does not lock, and neither does a loss on Phoenix that the vault's own order realised.

**3. Tightening is instant, loosening takes 72 hours.** When `set_rules` asks for a higher limit or a higher leverage cap, the rules in force become the lower of old and new in each field at once, and the requested rules are queued. They take effect at the first instruction that touches the vault 72 hours or more later. Rules that loosen nothing apply in the same transaction and cancel anything queued. A second loosening request replaces the first and restarts the wait.

The rules struct has one more field, a leverage cap. Position size after a trade may not exceed the cap times what backs the position. For a new position that is the collateral, less Jupiter's open fee on the size and less 20 bps of the collateral for what the way in costs besides (the swap into SOL on a long, USDC priced under a dollar). For an add it is that, plus the lesser of what was already put in and what the position is worth at Jupiter's price now. So a losing position cannot be levered back up, a winning one earns no extra size, and a position opened at the cap is not recorded by Jupiter above it.

On Phoenix the same cap is judged after the fill, in the same instruction: what the open positions cost to enter may not exceed the cap times the program's own book of the account. Collateral anyone else put in the account backs nothing.

**An optional second key.** The owner can name a `trader` key. On Jupiter it may call `perp_open`, `perp_close` and `cancel_request`. On Phoenix it may move money between the vault and the Phoenix account and place orders. All of it is inside the same rules. It cannot withdraw from the vault, change a rule or change itself.

The owner can also give that key a share of what its trading on Phoenix brings home, which makes the vault a funded account: see [A funded account](#a-funded-account). A key with a share may not open on Jupiter.

| Instruction | Owner | Second key | Anyone |
|---|---|---|---|
| `perp_open` | yes | yes, while it has no share | no |
| `perp_close`, `cancel_request` | yes | yes | no |
| `phoenix_deposit`, `phoenix_order`, `phoenix_withdraw` | yes | yes | no |
| `claim_share` (pays the second key only) | yes | yes | no |
| `bet_buy`, `bet_sell`, `bet_redeem`, `bet_claim`, `bet_write_off` | yes | no | no |
| `withdraw`, `withdraw_sol`, `phoenix_register` | yes | no | no |
| `set_rules`, `set_trader`, `set_share`, `pause` | yes | no | no |
| `deposit`, `settle`, `phoenix_sync` | yes | yes | yes |

None of the parts is new. Centralised exchanges ship cool-off locks, and a closed-source vault program on mainnet (`8fVxzfLyPrATjNCcVpR2jPJAeSiJCKxwo6BLq2KrNUis`) already wraps Jupiter Perps behind a cooldown. What is different here: the limit is on money lost and at risk, not on time; two perps venues and a prediction market count against the same number; loosening is delayed by the program that holds the money; and the source is open.

## How it works

### The vault and its authority

Each owner key has one vault, at `["vault", owner]`. It holds the books: rules, queued rules, the eight loss buckets, `at_risk`, `locked_until`, one pending request, six perps slots and four bet slots.

A second address, `["authority", vault]`, holds no data. It is a plain system account that owns the vault's token account, is the `owner` of every Jupiter position, and holds the outcome tokens of every bet. Only the program can sign for it. It also keeps 0.02 SOL to pay the rent Jupiter charges for position and request accounts, and the signer of an open makes that up if it has been drawn down.

### Why every perps action is a request

Jupiter Perps has two ways in. The one-transaction instructions need the position owner's signature at the top level, next to two Jupiter keys. A program-derived address can only sign inside a cross-program call, so that path is closed to it.

The other path is open: the owner creates a request (`createIncreasePositionMarketRequest` or `createDecreasePositionMarketRequest`), the collateral moves into the request's own token account, and one of Jupiter's keepers executes the request in a separate transaction a second or more later. Keepers also hand back requests they cannot fill, and they liquidate.

Brake is in none of those keeper transactions. It is never called when a request is filled, refunded or expires, or when a position is liquidated. It learns afterwards, by reading Jupiter's accounts, and books it then.

### Learning afterwards

Every trade instruction (`perp_open`, `perp_close`, `bet_buy`, `bet_sell`, `bet_claim`) must be passed the position account of every open slot, in slot order, followed by the pending request if there is one. The program checks each against the addresses it stored, reads them, and reconciles the books before it looks at the trade.

If reconciling learned anything, the instruction emits `Settled`, saves the new state and returns `Ok` without trading. The caller asks again and is judged against the new books. The reason is that a failed transaction saves nothing: an instruction that found a liquidation and then failed the trade with `Locked` would throw the lock away with it.

Once the vault has a Phoenix account, `perp_open` and `bet_buy` are passed it as well, after Jupiter's accounts, and the instructions that add risk on Phoenix are passed Jupiter's. An instruction that adds risk on one venue looks at all of them first, so a liquidation on one cannot be slipped past by trading on another before anyone has recorded it.

`bet_redeem` and `bet_write_off` are passed no positions and reconcile nothing. They are ways out that touch only the bet, and they must keep working if Jupiter's position layout ever stops being readable.

`settle` does the same reconciliation with no trade attached, and anyone may call it. It can only record what already happened. `cancel_request` withdraws a request no keeper picked up, once Jupiter allows it (45 seconds after the request).

One request can be pending at a time. While one is, new risk waits: `perp_open`, `perp_close`, `bet_buy` and `withdraw_sol` are refused with `RequestPending`. A stake waits because a liquidation of the position a request is waiting on is not seen until the request is gone, so a stake taken in between would be judged without the lock. Ways out do not wait. `deposit`, `withdraw`, `bet_sell`, `bet_redeem`, `bet_claim` and `bet_write_off` go through.

That needs one piece of bookkeeping. A pending close is measured by the vault's token balance: what came back is the balance at settlement less a mark taken when the close was requested. So every instruction that moves the balance itself moves the mark by exactly what it moved, up for a deposit and for money a bet returns, down for a withdrawal. The mark is signed, because an owner can withdraw the proceeds of a close before anyone has settled it. A pending open needs none of this. It is told from a refund without reading the balance.

### A request has to be fillable

`perp_open` and `perp_close` pass the caller's worst acceptable price to Jupiter. A bound the market has not reached would leave a request no keeper can execute, standing for 45 seconds at a time, and a close parked like that over a liquidation was the worst finding of the review. So the program reads Jupiter's price for the market and refuses a bound with less than 50 bps to spare on the side that fills, with `SlippageTooTight`: a buy (opening a long, closing a short) must accept the price plus 50 bps or more, a sell the price less 50 bps or lower.

The price is read from the feed the custody account names, and for a close the custody must be the one the position itself names. Any other feed account is refused with `InvalidOracle`. A price more than 10 seconds old is refused with `StaleOracle`, on an open and on a close alike: Jupiter's keepers fill on nothing older than five seconds, so a close priced on an older one could not fill either, and the caller asks again a moment later.

There is one exception, for a close only. If the custody or the feed no longer has Jupiter's layout at all (another owner, another discriminator or a shorter account, which only a change on Jupiter's side brings about), the close still goes out, because a way out must not depend on this program reading Jupiter's accounts. It goes out with no check on its bound and a cap of zero: nothing it returns is counted, the whole cost is booked as lost and the lock applies. No caller can choose this mode, and it only ever counts more loss. An open in the same case is refused.

### How a bet is counted

A buy is checked against the room like an open. The swap on the pm-AMM runs inside the same instruction, so the program sees the result at once: what left the token account is the stake, and the outcome tokens that arrived are recorded as bought by this vault.

A sale pays the stake down. A claim on a resolved market pays one unit per winning token. `bet_redeem` hands pairs of one YES and one NO back to the market, which pays one unit per pair in any state: trading, ended, resolved or never resolved. When none of the vault's own tokens in a market are left, whatever stake has not come back is booked as lost. The stake is the most a bet can lose, so no price is needed at any point.

`bet_write_off` books what is left of a stake as lost at any time, whether or not the market has ended. It is for a stake that cannot be got out: a market its creator never resolves, or one whose liquidity was withdrawn with years left to run. The loss is dated the day it is written off and ages out like any other.

Until the market is resolved, the tokens the vault bought are burned in the same instruction, and both outcome accounts are closed, their rent to the owner, if that empties them. Otherwise a stake could be written off, wait out the window and still be riding when the next one went on, and stake on outcomes not yet named could build up past the limit. The outcome mints passed must be the ones the market account names, so another market's tokens cannot be burned in their place. Once the market is resolved nothing is at stake, so the tokens stay: a later claim still pays, and nothing it pays is counted.

Bets are for the owner only. A market's creator sets its odds and names its outcome, so a second key that could bet could move the vault's money to itself through a market of its own making.

### The Phoenix leg

Phoenix perps is an order book with cross margin. A trader has one account there, which holds USDC collateral and every position, and realised profit and loss, fees and funding all land in that one collateral figure. An order is matched in the transaction that sends it. There is no request and no keeper.

**The account.** `phoenix_register` gives the vault a Phoenix trader account whose authority and whose trading key are both the vault's authority address. Nobody else can place an order or withdraw: not the owner's wallet and not the second key. Phoenix lets anyone register the account of anyone's authority and choose its settings, so an account that already exists is taken only after both of those fields are checked and it is seen to hold no position. A new account is frozen. Unfreezing it takes the signature of a key Phoenix holds, which Phoenix gives through its own onboarding service. The program cannot do that step and says so: a deposit into a frozen account is refused with `PhoenixFrozen`.

**Money in, money out.** `phoenix_deposit` wraps the vault's USDC into Phoenix's collateral token through Ember, Phoenix's own wrapper, and deposits it. `phoenix_withdraw` does the reverse, into the vault's own token account and nowhere else: the accounts on the way are fixed by address or checked afterwards. A deposit is a new risk like any other: it reconciles the other venues first, waits for a pending request, and is refused inside a lock or over the limit. A withdrawal is a way out and reads none of that. While a position is open and the book holds something it reads the leverage cap, so counted collateral cannot be taken from under the position past it; otherwise it reads nothing. Asked for `WITHDRAW_ALL` it takes everything in the account as it reads it in the same call.

**An order.** `phoenix_order` sends one market order that fills at once, at the caller's price bound or better, or does nothing. Nothing rests on the book and there are no stops. After the fill, in the same instruction, the program reads the account back. An order that adds risk is refused, which undoes the fill, if what the positions cost to enter is more than the leverage cap times the book, if winnings sitting in the account do not fit under the limit, or if more than four positions are open. A reduce-only order is passed to Phoenix as one, is checked afterwards to have grown or turned no position, needs none of Jupiter's accounts and reads no lock and no limit.

**The book.** Anyone at Phoenix can move collateral into anyone's account, and anyone can send SOL to it and have Phoenix count it as margin. So the account's balance is never read as the vault's money. The program keeps a book instead: what it moved in, less what it took out, plus the change in collateral across each of its own calls, which is exactly that call's realised result, fees and funding. Collateral above the book is somebody else's. It is never counted as coming back, it never lowers a booked loss, and it backs no extra size. When the book falls below what was reserved against the limit, the difference is booked as lost that day. The vault's own money takes a loss first. A loss larger than the book was borne by somebody else's collateral: the book goes to zero, the rest is carried (`borne`), and later gains make it good before any of them enter the book. While anything is carried the account takes no new risk: `phoenix_deposit` and orders that add risk are refused with `PhoenixOverdrawn` until the carry is made good or the account has been emptied.

**What happens between calls.** Three things can change the account with no call into the program, and each is learned at the next call or by `phoenix_sync`, which anyone may send.

- Funding is settled by whoever touches the account next, a stranger included. Phoenix keeps the running total on the position itself, where nobody can add to it, so the program books the change in that figure, whatever was added to the balance alongside.
- A position can be closed by somebody else. Nothing in the account says so: a liquidated account and one its owner closed look the same. But only the program can trade it, so a position that is gone or different was not closed by the vault. The account does not say at what price, and the balance can be topped up to look whole, so the whole stake counted there is booked as lost, once, and the vault locks for 24 hours. The account is then marked written off: nothing it makes is counted, and it takes no new risk (`PhoenixOverdrawn`) until it has been seen empty.
- What is left in a written-off account, up to what the vault had counted there, is held at risk until it leaves. Otherwise it could wait out the window as margin and be lost unbooked. It is not booked again: its booking stays in the week while the money is in the account, and is dated the day it leaves, whether it comes home or is lost.

**Winnings.** A gain raises the book and nothing else. No more is at risk and no less is lost. While it sits in Phoenix it is margin, so before any order adds risk there, the whole book has to fit under the limit, and is then counted in full. If it does not fit the order is refused with `PhoenixExcess` until the excess is back in the vault. There is no automatic sweep: it would add a withdrawal to every winning close, and a withdrawal can fail for reasons that are Phoenix's.

**A withdrawal Phoenix queues.** When Phoenix's shared withdrawal budget is short it does not refuse a withdrawal. It queues it, and pays it later through the authority's token account, which anyone can send to, with no call into the program. The program refuses that with `WithdrawQueued`, which undoes the request, so the state never exists.

**Compute.** Measured in the tests, on an exchange that is nearly empty, and moving by a few hundred units from run to run with the keys: 74,000 units for an order that adds risk with two Jupiter positions to reconcile, of which 31,624 are the program's own; 76,208 for a reduce-only order; 49,469 for a deposit; 70,970 for a withdrawal, measured before it stopped reading the leverage cap over an empty book, which now costs a little less and was not measured again; 11,828 for a sync; between 53,860 and 71,860 to register, which derives two addresses. Phoenix's own share is far higher on mainnet for an order, about 166,000 by cross-program call against 41,000 here, so an order is about 200,000 there and the client should ask for 400,000. A mainnet withdrawal costs Phoenix about what it costs here: 21,531 and 21,683 units in two mainnet transactions read back, against about 24,000.

### A funded account

The owner can give the second key a share, in basis points, of what its trading on Phoenix brings home. The owner is then a funder: the second key trades the account inside the limit, cannot take anything out, and is owed its share of the gains.

The share is reckoned on cash. `banked` is what Phoenix has returned to the vault, as counted by the book, less what was sent. Money still in Phoenix counts as nothing, so a gain is a gain only once the stake that made it is home too, and a claim cannot be timed around an open position. A share accrues when `banked` rises above the most it has ever been, at the rate in force at that moment, and only inside `phoenix_withdraw`: out of money that has just come back, never out of a deposit and never out of a balance somebody added to.

What has accrued is `owed`. No instruction can take the vault's token balance below it: not `withdraw`, not a perps open, not a stake, not a deposit into Phoenix. `claim_share` pays it to a token account the second key owns, and either key may send it.

Giving a share to a key that has none starts the reckoning from nothing, and nothing else starts it. So it is refused with `ShareLocked` while anything of the vault's is at risk anywhere or a request waits: in Phoenix a book, a reserve, a position, or what a write-off left there; on Jupiter a position; or a bet. Whatever was there would otherwise come home as a gain. Raising a share already in force is instant. Lowering it, or replacing a key that has one, takes from the second key. Lowering is refused while the vault has a book, a reserve or a position in Phoenix; replacing, while it has any of those or anything a write-off left there. By the time nothing is there every gain has been counted at the old rate. Replacing the key also needs it paid. A key with no share and nothing owed to it can be named or replaced at any time. A funder in a hurry can stop new risk at once with `pause`, close the positions and bring the money home himself, which is what accrues the share, and then replace the key. A wait of 72 hours would protect less: the funder could keep margin tied up for the length of it.

Faking a gain does not pay. Collateral sent to the Phoenix account is never in the book, and a loss it bears is carried and made good before any gain is the vault's, so winning it back banks nothing. Tokens sent to the vault are not `banked`. A trade against one's own second account on an empty book does move money into the vault, and the other account pays all of it and Phoenix's fees on both sides: measured, moving 198.88 across cost the other account 200.16 and earned a 50% share of 99.44. At a share of 100% it costs the fees.

## The decision that shaped the accounting

A token account accepts transfers from anyone. So does an outcome token account. If the program read "the balance went up" as "money came back", the owner could hide a loss from his own limit by sending tokens in from another wallet at the right moment.

So no balance a stranger can add to is ever read, on its own, as proceeds. What replaces it in each place:

- **Fill or refund of an open.** Both make the request account disappear. A refund returns the collateral, which a top-up could imitate. The program reads the position's `update_time` instead: Jupiter stamps the position when it fills a request and leaves it alone when it refunds one. Stamped after the request means filled, and the collateral stays at risk. Both behaviours are tested against Jupiter's binary.
- **Proceeds of a close.** These do arrive as a balance change, so they are believed only up to a cap. The cap is fixed when the close is requested: the position's value at Jupiter's own price for that market (the feed the custody account names, at most 10 seconds old), less the close fee, less the borrow fee the position owes by the custody's own counter, plus 10 bps of size for price movement before the keeper executes. Whatever arrives above the cap is not counted. When Jupiter's custody or feed account cannot be read at all the cap is zero.
- **Bets.** The vault tracks how many YES and NO tokens it bought itself. When a sale includes tokens someone else sent in, only the vault's share of the proceeds is counted. A claim counts at most one unit per tracked winning token. A redeemed pair counts only when both of its tokens are tracked.
- **Anything the program moves itself.** A deposit, a withdrawal or a bet's return inside a pending close moves the close's mark by the same amount, so none of it can pass for proceeds or hide them. A deposit made through the program is not a top-up.
- **Phoenix.** The collateral in the trader account is such a balance, and so is every figure Phoenix derives from it. The program keeps its own book of the account, moved only by what it sent, what it took out, the change across its own calls and the funding figure Phoenix keeps on each position. A withdrawal counts as coming back only up to that book.

On Jupiter the cap bounds this problem. It does not remove it. On Phoenix the book removes it for everything but one case. Both are under the known limits.

## What is proven and what is not

### Proven

**186 Rust tests in eight files, and 83 checks on the replay engine.** All pass on the current build. Two of them, `tests/unmet.rs`, pin the one thing the books are asked to guarantee and do not in its strictest reading, which is set out under [Known limits](#known-limits) as funding counted net between two looks, and one random walk in `tests/accounting.rs` measures it.

`tests/jupiter.rs` (35), `tests/predict.rs` (31) and `tests/review.rs` (18) run in LiteSVM 0.15.0. They load the built `brake.so` beside the Jupiter Perps and pm-AMM program binaries dumped from mainnet and not modified, with nine mainnet accounts as they stood when fetched: Jupiter's perpetuals, pool, SOL and USDC custodies, their token accounts, the two price accounts, and the USDC mint. The stand-ins in these tests are:

- signature checks are off, so that Jupiter's own keeper key (`DFZcDnmEYNUK1khquZzx5dQYiEyjJ3N5STqaDVLZ88ZU`) can be named as the signer of keeper instructions;
- the USDC mint authority is a test key;
- the price and publish time of the two price accounts are written directly, and the clock is set by the test;
- prediction markets are created, seeded and resolved by a test key.

Among the things these show: a position owned by the authority and booked at risk; opens over the limit and over the leverage cap refused; a liquidation booked in full with a lock, and a close still accepted; a trade that finds a liquidation saving the lock and not trading; requests that are turned down or expire leaving nothing at risk, lost or locked; Jupiter refusing to fill in the same second as the request, stamping the position on a fill and on a liquidation, and leaving the stamp alone on a refund; a top-up after a fill not passing for a refund; a top-up after a losing close hiding no more than its bound; a liquidation while a close waits; loosening refused at 72 hours less one second and accepted at 72 hours; a bet and a position sharing one limit; tokens sent in before a losing sale or claim not shrinking the loss.

And since the review: a price bound one unit inside the 50 bps margin refused on open and on close for both sides, and one at the margin filled by Jupiter; an open and a close refused against a stale price or another market's, so that no caller can send a close unpriced; a close against a feed with another owner, discriminator or length going through with a cap of zero and booking the whole cost; a stake refused while a request waits, and a liquidation behind a waiting close locking before the next stake; a deposit, a withdrawal, a sale, a claim and a redemption inside a pending close each leaving the booked loss exact, to the unit; proceeds withdrawn before they were settled still counted; the cap matching Jupiter's own two counters for the borrow fee after 14 days, for a long and a short; a vault opening over a token account a stranger created first, and refused for a token of five or nine decimals; pairs redeemed in a market past its end that nobody resolved; pairs made with tokens sent in paying nothing down; a stake written off while its market still trades taking its tokens with it, so stake in one market cannot build past the limit, and one written off after the end leaving them; a write-off naming another market's tokens refused; an add to a position 15% down refused at a size the old check allowed; a position opened at the cap recorded by Jupiter under it.

`tests/phoenix.rs` (31) runs in the same harness, with the Phoenix perps engine and Ember loaded as dumped from mainnet and not modified. The exchange they run is not a copy of mainnet. It is built from nothing under those binaries, at Phoenix's real addresses, by replaying the setup instructions Phoenix publishes for local testing (`tests/fixtures/phoenix/localnet.json`). The stand-ins are:

- every exchange authority, the oracle, the makers and the three markets (BTC, ETH and SOL, with that file's risk settings and fees) are that file's test keys and values, and all liquidity is one test maker's resting orders;
- where the file makes a mint of its own for Ember to wrap, the test USDC is named instead, so one vault can trade all three venues in a test;
- the exchange is switched to gated, mainnet's setting, and activation is signed by a throwaway key that the local exchange authority gave the onboarding permission, with the same instruction and accounts Phoenix's own key signs on mainnet;
- the withdrawal fee and the deposit cooldown are set to mainnet's, through Phoenix's own instruction;
- for the one test of SOL as collateral, 320 bytes of settings are copied from mainnet's global config into the local one, because the deployed binary refuses the file's own way of setting them;
- two tests write over the vault's trader account, to make what only Phoenix could bring about: a trading key that is not the authority, and a layout the program cannot read;
- signature checks are off, as in the other tests. Phoenix decides who may act from the signer flags, which are set as they would be.

Among the things these show: an account registered through the program owned by the authority alone, frozen, refused a deposit by name, and activated by nobody but the permitted key; an account a stranger registered first taken, and one with another trading key refused; money moved in at risk at once and refused one unit over the limit; an order filled and booked to the unit in one transaction; an order over the leverage cap refused with the trader account, the order book, the market map, the exchange config and the vault byte for byte as before, and accepted one lot under the cap; a close at a loss booked exactly and the rest counted home; a win leaving the limit where it was, a new order refused until the excess is home, and the refused fill undone; a liquidation by a key that holds nothing at Phoenix found by the next order, which saves the lock and trades nothing, and by a Jupiter open and by a bet likewise; what is left after it held at risk and withdrawn as plain balance; a Jupiter liquidation locking Phoenix; one limit across a bet, a Jupiter position and Phoenix; Phoenix waiting for a Jupiter request, and money coming home inside a pending close not passing for its proceeds; a stranger's collateral transfer of exactly the loss hiding none of it; a stranger's 10,000 of collateral and a stranger's SOL backing no extra size; a withdrawal Phoenix would queue refused with the queue byte for byte as before; funding settled by a stranger booked to the unit whatever he added, for funding paid and received; a reduce-only order closing through a lock and never turning a position; the second key refused every instruction it does not have, and both wallets refused by Phoenix itself; money leaving Phoenix arriving nowhere but the vault; a share accruing as winnings come home, kept from the owner by every door, paid only to the second key, earned only above the mark, and not lowered over money still in Phoenix; and the two trades against one's own other account, measured.

`tests/review_phoenix.rs` (12) runs in the same harness on the same exchange. It holds the tests of the review of the Phoenix leg, set out under [Review](#review): seven for its findings, now asserting the fixed behaviour, one measuring the true bound of the limit it accepted, and four for attacks it tried that did not work.

`tests/review_phoenix_second.rs` (10) runs in the same harness and holds the fifth pass: three findings now asserting the fixed behaviour, two limits pinned with their figures, and five tests of what was tried and held, the re-dating walk among them.

`tests/accounting.rs` (47) uses no chain. It drives the program's own `Vault` methods inside a small model that plays the parts the program cannot see (keepers filling, refunding and liquidating, strangers sending tokens in, time passing) and keeps its own record of what was really lost. Nine of the tests are random walks, 26,000 walks and 12.0 million steps in all:

| Walk | Walks x steps | What is checked |
|---|---|---|
| Honest | 4,000 x 400 | after every step, real losses in the last seven days are within the limit |
| With top-ups | 4,000 x 400 | after every step, real losses are within the limit plus the bounded amount a top-up inside a close can hide |
| With rule changes | 2,000 x 400 | no open is accepted under a limit looser than the loosest one asked for at least 72 hours earlier |
| Every span | 1,000 x 600 | for each loss, the seven days ending at that loss are within the limit |
| Phoenix, alone | 2,000 x 400 | with nobody else in the account, the book is the vault's own money to the unit, and booked loss is real loss to the unit |
| Phoenix, watched | 4,000 x 500 | with strangers, liquidators and a funder acting at any step and a sync after every transfer in: real losses within the limit, and everything below |
| Phoenix, every span | 1,000 x 600 | the same, for the seven days ending at each loss |
| Phoenix, unwatched | 4,000 x 500 | the same with no sync but the walk's own: real losses within the limit plus what funding hid, and what a stretch hides within its bound |
| Phoenix, keys | 4,000 x 500 | nobody puts money in but the vault while keys and shares change at any step and a key with no share opens on Jupiter: the purse's two checks |

Every walk also deposits, withdraws (a quarter of the time everything, proceeds not yet settled included), sells and tries to stake while a close is pending, moving the mark through the same method the instructions call. In every walk, no trade is accepted over the limit or inside a lock. The honest walk fails itself unless it saw more than 10,000 accepted trades, 10,000 refusals and 10,000 losses. These walks test the bookkeeping against a model of Jupiter, not against Jupiter. The LiteSVM tests are what tie the model to the venue.

The Phoenix walks trade all three venues under one limit. Their model holds the account as the exchange would: the vault's own collateral, which takes every loss first, and other people's. Around the program's own deposits, orders and withdrawals it has strangers transfer collateral in, sync collateral of another kind, settle funding either way, liquidate all or part of a position at a loss or close it at a gain; it has the exchange queue a withdrawal, charge a fee, and stop being readable and start again; it starts some accounts with a stranger's collateral already in them; it has the funder give, raise and lower the share, replace the key and withdraw at any step; and now and then, in the walks with others in the account, it brings everything home: it closes a position, empties the account once nothing is open, and replaces a key that is down or, after closing a Jupiter position and selling a bet, gives a key with no share one. Without that a written-off or overdrawn account would take no new risk for the rest of the walk. After every step it checks that:

- what is counted at risk is the slots, the Phoenix reserve and what is held, and no more is reserved than the book holds;
- the book is never more than the vault's own money really in the account;
- what is really still staked at Phoenix is never more than what is counted at risk there, and real loss plus what is staked is never more than booked loss plus what is counted at risk;
- booked loss is never less than real loss, each time the program has looked, but for funding lost and made good since it last looked;
- what one such stretch leaves unbooked is no more than the loss in it, no more than the funding received after it, and nothing if none was;
- real losses in the last seven days are within the limit, plus what funding hid in them. With a sync after every transfer in, nothing is hidden and both hold to the unit;
- the share accrued is exactly the share in force times each rise of the program's mark, the mark is never above what really came home, a share never accrues on more than came home in that instruction, and the vault never holds less than it owes;
- the share is never lowered and a key with a share never replaced over a position or a book that is not empty, a share never starts over anything of the vault's in Phoenix, and a key is never replaced while it is owed;
- a second ledger, kept in cash alone, agrees with the model on whose the collateral is; the share accrued and claimed is never more than the share in force of what the vault's own money brought home over what it sent; and the loss booked at Phoenix plus what came back counted is never more than what was staked there;
- a purse kept from token movements alone: while nobody has put money into the account directly, the second key's pay and what it is owed are never more than its share of every rise in the vault's net cash; and the vault's net cash out to Phoenix in any seven days is within the limit plus what funding hid;
- no risk is added on Phoenix inside a lock, over a pending request or past the room the limit had.

The watched walk fails itself unless it saw more than 10,000 accepted trades, refusals, losses, liquidations and top-ups, and 500 walks in which a share accrued. Fourteen more tests in the file take the Phoenix book through single cases with every figure written out.

The record these walks keep is the vault's own money, and two things about it are decided by what the chain can show. Inside one call the account's result is one figure. And between two looks a position's funding is one figure too: funding it receives first makes good what its funding took from other people's collateral in that stretch, and only the rest is the vault's.

**An end-to-end run on a local chain.** `pnpm e2e` drives fresh vaults through the SDK against a local validator and the local keeper, in two walks: Jupiter Perps and the pm-AMM, then Phoenix and a funded account. The chain runs `target/deploy/brake.so`, the file the tests load. Recorded on the build with SHA-256 `ff74b942e2f943b9c6805735fe8cb66acbdc4a3e3c7c154f742a6280d76ed8ca`, trimmed. The first walk:

```
vault opened: may lose 100.00 USDC in any seven days, leverage up to 50x
long with 150 USDC of collateral: refused, OverLimit (6003): this would put more at risk than the weekly limit allows
keeper filled the long
  vault: balance 280.00 | at risk 20.00 | lost 0.00 of 100.00 | room 80.00 | unlocked | request none | perps [20.00] | bets []
long closed; what the round trip cost is booked as lost
  vault: balance 299.82 | at risk 0.00 | lost 0.18 of 100.00 | room 99.82 | unlocked | request none | perps [] | bets []
second long filled: $500 of SOL on 15 USDC
SOL price moved down 5% to $68.59
long liquidated: its collateral is lost and the vault is locked
  vault: balance 274.82 | at risk 10.00 | lost 15.18 of 100.00 | room 74.82 | locked 24.0h | request none | perps [] | bets [10.00]
new long while locked: refused, Locked (6005): the account is locked; closing is still allowed
new bet while locked: refused, Locked (6005): the account is locked; closing is still allowed
bet sold; getting out is never blocked by the lock
```

The second, with SOL pinned at 150 dollars on the local Phoenix exchange:

```
vault opened with 1000 USDC: may lose 300.00 in any seven days, leverage up to 10x; Phoenix account registered
deposit of 100 to Phoenix before activation: refused, PhoenixFrozen (6024): Phoenix has not activated the account, and only Phoenix can
account activated by the local stand-in for the key Phoenix holds
deposit of 301 to Phoenix: refused, OverLimit (6003): this would put more at risk than the weekly limit allows
deposited 200 to Phoenix: it counts against the limit from the moment it moves
bought 10 SOL, filled in the same transaction
  vault: balance 800.00 | at risk 199.47 | lost 0.53 of 300.00 | room 100.00 | unlocked
  phoenix: collateral 199.47 | book 199.47 | counted at risk 199.47 | position 10.00 SOL entered at 150.10 | active
buy of 10 more SOL, which would be 15x, sent without a dry run: refused, OverLeverage (6004): leverage is above the cap
the Phoenix account is byte for byte what it was
withdrawal of 60 from Phoenix, which would leave the 10 SOL at 10.8x: refused, OverLeverage (6004): leverage is above the cap
sold the 10 SOL with a reduce-only order
withdrew 196.95 from Phoenix, which nothing refuses once the position is closed: what the round trip cost is booked as lost
  vault: balance 996.95 | at risk 0.00 | lost 3.05 of 300.00 | room 296.95 | unlocked
deposited 100 and bought 6.5 SOL; then one of the exchange's test traders moved 100 of its own collateral into the account, which anyone with a Phoenix account can do
  vault: balance 896.95 | at risk 99.66 | lost 3.39 of 300.00 | room 196.95 | unlocked
  phoenix: collateral 199.66 | book 99.66 | counted at risk 99.66 | position 6.50 SOL entered at 150.10 | active
SOL at Phoenix set to $130.00: oracle, spline and the maker's orders
sold the 6.5 SOL: the loss is more than the vault had there. Its own money is booked as lost in full, and the rest, which the other collateral bore, is carried
  vault: balance 896.95 | at risk 0.00 | lost 103.05 of 300.00 | room 196.95 | unlocked
  phoenix: collateral 68.06 | book 0.00 | counted at risk 0.00 | no position | active | overdrawn by 31.94
buy of 1 SOL on what is left in the account: refused, PhoenixOverdrawn (6033): the Phoenix account lost more than the vault had in it, or was written off; bring everything in it home before more is put at risk there
deposit of 50 to Phoenix: refused, PhoenixOverdrawn (6033): the Phoenix account lost more than the vault had in it, or was written off; bring everything in it home before more is put at risk there
withdrew the 68.06 left: none of it is on the books, so it arrives as plain balance, and the emptied account starts afresh
  vault: balance 965.01 | at risk 0.00 | lost 103.05 of 300.00 | room 196.95 | unlocked
SOL at Phoenix set to $150.00: oracle, spline and the maker's orders
deposited 100 and bought 6.5 SOL
stranger liquidates the position at $150: refused, Phoenix liquidate_via_market_order (28929): position not liquidatable
SOL at Phoenix set to $137.00: oracle, spline and the maker's orders
stranger liquidated 5.20 of the 6.50 SOL; the program was not called, so its books do not know yet
  vault: balance 865.01 | at risk 99.66 | lost 103.39 of 300.00 | room 96.95 | unlocked
  phoenix: collateral 30.77 | book 99.66 | counted at risk 99.66 | position 1.30 SOL entered at 150.10 | active
stranger called phoenix_sync: the 99.66 on the books is booked as lost, once; what is left stays counted at risk until it leaves, the account is marked written off, and the vault is locked
  vault: balance 865.01 | at risk 30.77 | lost 203.05 of 300.00 | room 66.18 | locked 24.0h
  phoenix: collateral 30.77 | book 0.00 | counted at risk 30.77 | position 1.30 SOL entered at 150.10 | active | written off
deposit of 10 to Phoenix while locked: refused, Locked (6005): the account is locked; closing is still allowed
buy of 1 SOL while locked: refused, Locked (6005): the account is locked; closing is still allowed
  an order meets the lock first; after the lock, while the account is marked written off, the same buy meets PhoenixOverdrawn, the rule that refused the buy after the top-up
sold the remaining 1.30 SOL, which the lock never blocks: nothing more is booked, and less is counted at risk because less is left
  vault: balance 865.01 | at risk 13.55 | lost 203.05 of 300.00 | room 83.40 | locked 24.0h
withdrew the 13.55 left in the written-off account: it is plain balance, not proceeds, and what was booked stays booked; seen empty, the account loses its written-off mark
  vault: balance 878.56 | at risk 0.00 | lost 203.05 of 300.00 | room 96.95 | locked 24.0h
  phoenix: collateral 0.00 | book 0.00 | counted at risk 0.00 | no position | active

vault opened with 1000 USDC and the same rules; the owner named a second key and moved 200 of the vault's to Phoenix
a 20% share for the second key while the vault has money in Phoenix: refused, ShareLocked (6030): a share cannot be started while the vault has anything at risk, nor lowered, nor a key with a share replaced, while it has anything in Phoenix
owner brought the 200 home, and the share is accepted: the second key trades Phoenix for 20% of what it brings home, reckoned from nothing
second key deposited 200 to Phoenix and bought 10 SOL
SOL at Phoenix set to $160.00: oracle, spline and the maker's orders
second key sold the 10 SOL: the gain is in Phoenix, and nothing is owed on it yet
second key withdrew 296.92 to the vault: its share of the gain is now owed
  second key: share 20% | brought home 96.92 | most so far 96.92 | owed 19.38
second key withdraws 100 from the vault to itself: refused, NotAuthorised (6000): only the owner or the trader may do this
owner withdraws the whole balance: refused, ShareReserved (6032): this would take the vault below what it owes the second key
second key claimed its share: 19.38 USDC paid to its own account
```

The stranger in it is a fresh key with SOL for fees and nothing else: no account at Phoenix, no permission from it, no part in the vault. The test trader's 100 shows the carry: the sale lost 131.60 in the account, the vault's own 99.66 took it first and was booked, and the 31.94 the other collateral bore was carried, so the buy and the deposit after it were refused `PhoenixOverdrawn` until the account was emptied. The 68.06 left was the other trader's, and came home as plain balance that lowers no booked loss. At the write-off the program booked the whole 99.66 at once, though 13.55 came home in the end: of the 100 deposited it booked all 100 (0.34 of fees at the buy, 99.66 at the write-off), where 86.45 was really lost. It cannot do better at that moment. A top-up cannot be told from the vault's own money, so booking only what had gone would let one hide a loss. What it no longer does is book anything twice: the sale of what was left and its withdrawal booked nothing, and the 13.55 stayed counted at risk only while it was in the account. That errs against the trader and never the other way. The run cannot show the written-off account refusing an order as overdrawn, because the 24 hour lock is checked first and a validator's clock cannot be moved; `everything_comes_home_in_one_call_whatever_a_stranger_sends_in_first` in `tests/review_phoenix_second.rs` shows the same rule on the binaries with a deposit, `Locked` inside the day and `PhoenixOverdrawn` after it.

### Not proven

- **Nothing runs on mainnet.** At the time of writing no account exists at the program id on mainnet or devnet. No Brake transaction has touched real money.
- **The local chain is a copy with stand-ins.** Jupiter Perps is the mainnet binary with 32 bytes changed: the first of its hardcoded keeper keys, at offset 2,417,152, is replaced by a local key. Prices are written by hand through a 26 line stub loaded at the oracle program's address; the local keeper either mirrors the mainnet feeds every two seconds or holds a price it was told to. USDC is the mainnet mint account with the local key as its mint authority. The pool and custodies are a snapshot, frozen when fetched. Prediction markets are created, seeded and resolved by a local key. The pm-AMM and token metadata programs are unmodified dumps. So are Phoenix and Ember, and the exchange on them is the one the tests build, with the same stand-ins: the keeper sends the 61 setup instructions of Phoenix's published test file as transactions, signed by that file's test keys, with the local USDC named where the file makes its own mint. Its exchange authority, oracle, one maker and three markets are that file's keys and values. The keeper stamps the oracle's prices with the chain's time, keeps SOL there at the local SOL price or at one it was told, and requotes the maker around it. Activation is signed by a local key the exchange authority gave the onboarding permission. Nothing liquidates a Phoenix account or calls `phoenix_sync` unless asked. Funding was not seen on it: Phoenix charges funding on the chain's clock, 80 seconds with the perp price 2% over spot accrued none, and a validator's clock cannot be moved as the tests move theirs.
- **Jupiter's keepers have never served this program.** That they serve program-owned accounts at all rests on other programs' transactions on mainnet. One example: in `4mEbeSWUe9rGNvbeJSs3WtEb8s6Ka8NRPiaAosgAR7ZkriuZBm97tSY8SZWC89UR8DdKDMZnpDhPrMcsZE76rfax` the vault program named above creates an increase request by cross-program call, and in `39aPcnvgTQD8TvGjuM2m62V3QjMVBcJT6QsYZKbt2brj5iKEY7DGYQX691ZadkPDYb9N4ZiPw8eRTcPT24kFzxsL`, three seconds later, Jupiter's keeper fills it. The keepers are off chain and closed. Nothing obliges them to serve a new program.
- **The program depends on layouts Jupiter can change.** It reads Jupiter's position, custody and price accounts and the pm-AMM market account at fixed byte offsets, and builds its calls by hand from fixed discriminators (`jupiter.rs`, `pmamm.rs`). Jupiter Perps is closed source and upgradeable. If a layout moves, Brake reads the wrong bytes. It checks owners, discriminators and lengths, not meaning.
- **Nothing is audited.** An adversarial review was run and its findings were fixed or accepted, as set out under [Review](#review). A review is not an audit, and the fix made after the third pass has not been reviewed. The Phoenix leg and the funded account, written after it, have had one pass of their own, and the fixes made after that pass have not been reviewed.
- **Phoenix's activation was not exercised.** A new account is frozen until a key Phoenix holds signs for it, through Phoenix's own service. No transaction was sent to mainnet, so that a program-owned authority gets that signature rests on Phoenix's documentation and on other programs' accounts there. In the tests a stand-in key signs, as described above. Phoenix has no devnet.
- **The Phoenix exchange in the tests is not mainnet's.** It is a fresh exchange under the mainnet binaries with test authorities, three test markets, a test oracle, one maker's liquidity and a test collateral mint. Mainnet's markets, leverage tiers, depth, liquidators and compute are not reproduced. Phoenix's own cost for an order is taken from mainnet transactions, not measured.
- **Several things Phoenix can do to an account were not run.** A partial liquidation of the size mainnet caps, the backstop taking a position over, a position closed against another trader's, a market closed and settled, and the crank that pays a queued withdrawal: no builder is published for them. The program treats all but the last alike, as a position changed by somebody else, and never lets a withdrawal queue.
- **Only the SOL market, with one position open at a time, was traded.** Four positions and the other markets are by reading and by the model, not by the binary.
- **The program depends on layouts Phoenix can change.** It reads the trader account at fixed offsets and builds its calls by hand (`phoenix.rs`). Phoenix perps is closed source, upgradeable, and was last upgraded weeks before this was written. An account the program can no longer read is written off, locked, and takes no new risk; reducing and withdrawing a named amount still go out, as far as Phoenix itself pays, because once the book is empty no rule of the program's is read on the way out. Withdrawing everything at once needs the account readable, since "everything" is read from it.

### Known limits

- **Another wallet goes around everything.** Brake binds an account, not a person. The owner can also withdraw at any time. The limit is on what the account can lose, not on what can be taken out and lost elsewhere.
- **A top-up timed inside a close can hide part of a loss.** Tokens sent straight to the vault's token account between a close request and its settlement count as proceeds up to the cap. A `deposit` does not: it moves the mark. In the ordinary case a top-up hides at most the gap between the cap and what the close really paid: the 10 bps of size, plus what Jupiter takes that the cap does not model, which is the swap back to USDC on a long and whatever borrow fee has accrued since the custody's counter last moved. Measured on a long and a short of 500 on 20 of collateral, held 14 days and closed at an unchanged price, the cap was above the proceeds by 0.52 and 0.50 USDC, which is 10.4 and 10.0 bps of size and the same as for a close made at once. With the borrow fee left out, as it was before the review, the long's gap was 3.15.
- **The borrow fee in the cap is as old as the custody's last trade.** Jupiter moves a custody's counter only when someone trades on it. On the live SOL and USDC custodies that is every few seconds. On a custody nobody trades on, the fee accrued since its last trade is missing from the cap. In the test snapshot, where nothing else trades unless a test makes it, that left the cap of the 14 day long above its proceeds by more than 3 USDC.
- **If a liquidation lands in the seconds a close waits, the gap is the whole cap.** A close can no longer be parked: its bound has to be one a keeper fills, so it stands for the second or two a keeper takes and not for as long as its owner likes. Inside that window the old case remains. The close returns nothing, and a top-up can pass for everything the position was worth when the close was requested. If it brings the counted return to a tenth of the cost or more, the lock is avoided too. Without a top-up this case books the whole cost and locks. If Jupiter's keepers were slow, the window is as long as they take, up to the 45 seconds after which the request can be cancelled.
- **If Jupiter changes its account layout, every close is booked as a total loss.** A close that cannot read the custody or the feed is sent with no check on its bound and a cap of zero. The whole cost is booked as lost and the vault locks, even if the close then pays in full. That overstates the loss, which is the direction the books are allowed to be wrong in. A close sent this way may also be one no keeper fills. It then stands until `cancel_request` is allowed, and holds back other requests and stakes meanwhile.
- **A price outage holds closes back.** A close needs a price no more than 10 seconds old. If Jupiter's feed stops moving, closes are refused with `StaleOracle` until it moves again. Jupiter cannot fill a close in that state either.
- **One case overstates a loss.** If a position is being closed for less than was put in, and the price moves in its favour by more than the 10 bps between the close request and its execution, proceeds above the cap are not counted. The booked loss is then larger than the real one.
- **The second key is perps only.** The reason is given above: whoever creates a market controls its outcome. The second key can still lose up to the limit in any seven days. It can hold a request pending, which makes the owner's own open, close and stake wait, and nothing else. Its requests must name the market's own feed at a bound a keeper fills, so each stands for seconds. `set_trader` never waits while the key has no share, so the owner can remove such a key at any moment. A key with a share is replaced only once nothing of the vault's is in Phoenix, what a write-off left there included, and it has been paid, which the owner can bring about himself.
- **Funding is counted net per position between two looks.** Phoenix settles a position's funding whenever anyone touches the account and keeps one running total on the position. Between two of the program's looks at the account, the net of that total is all that exists on chain. So funding a position paid and then received back, each settled by somebody else's transaction before the program looked again, is never booked. In cash nothing is hidden: 30 paid and 30 received leaves the vault's own money where it was, and if 100 is then staked and lost, 100 is what is gone. What cannot be kept is the gross reading used everywhere else in these books, where a loss followed by a gain is still a loss: by that reading the week lost 130 under a limit of 100. What goes unbooked in one stretch is at most the funding received in it and at most the loss before it, and anyone can end a stretch by sending `phoenix_sync`. The one way found to book it gross, writing the account off whenever funding was settled outside a call, would let any stranger force a write-off with a one-unit transfer. Two tests pin the case with its figures, and a walk measures it at every step and holds it to that bound.
- **On a thin book, either key can trade against an account of its own.** The second key can buy high from itself and sell low to itself, and the vault's loss is its other account's gain: measured, a loss of 201.12 put 199.84 in the other account. The program cannot tell that from a loss to the market, and books it like one. The most that can be taken this way is everything in the account: what was staked, which the weekly limit bounds, every winning still in Phoenix while a position is open to take it through, and any collateral put into the account directly, a funder's top-up included, because a loss past the book is carried, not refused. Measured: 300 in, 10 SOL long, 1,000 added from the funder's own Phoenix account, and a key with no share sold the 10 to its own bid at 60; 904.97 crossed on a book of 299.47, 300 was booked and 605.74 carried. Neither a lock nor `pause` stops it, because a reduce-only order reads neither and takes any price. Measured: with 146 of winnings left in Phoenix and five SOL still long, a second key sold the five to its own bid at 70 while the vault was paused; 402.48 crossed under a limit of 300, and 256.46 was booked. Winnings brought home are out of reach, so the bound is the limit for a funder who brings them home. While a share is in force the funder cannot remove the key with anything in Phoenix, so "pause, close, bring home, replace" is a race the key can win with one order. The owner can do the mirror image to a second key with a share: close its winning position into his own low bid before the gain is home. A share is safe once the money is back in the vault, and either key can bring it back.
- **Collateral put straight into the Phoenix account is outside the limit.** Anyone can add collateral there, a funder topping up to save a position included. It is never in the book, so a loss it bears is not booked and no rule bounds it: a position can lose it, and a key trading against itself can take it. Once it has borne a loss, the account is one that has lost more than the vault had in it, with the consequence below. Money meant to count under the limit goes in through `phoenix_deposit`. Fund only through the vault: money put into the exchange account directly is not the vault's, and its losses do not reduce the second key's share.
- **An account that has lost more than the vault had in it, or was written off, takes no new risk until it is emptied.** A loss the book could not hold was borne by something else in the account. It is carried, and what the account makes next goes to making it good before any of it is the vault's. While anything is carried, `phoenix_deposit` and orders that add risk are refused with `PhoenixOverdrawn`. After a write-off the amount cannot be known, so nothing the account makes is counted at all. A carry ends when it is made good or when the program sees the account empty, with no collateral and no position; a write-off ends only the second way: close, withdraw everything, and the book starts afresh. Gains made meanwhile still come home, as plain balance, and earn a second key no share. A withdrawal that names an amount can be kept from emptying the account by anyone who moves a unit of collateral in first, so `phoenix_withdraw` also takes `WITHDRAW_ALL` (`u64::MAX`; `phoenixWithdrawAll` in the SDK): everything the account holds as the call reads it, which leaves it empty when the call ends, with nothing anyone can put in between. After a write-off the 24 hour lock is read first, so a deposit is refused `Locked` for a day and `PhoenixOverdrawn` after it until the account is empty.
- **A position changed by anyone else is booked as a total loss of what was there.** That includes a liquidation of part of a position, and a position Phoenix closes against another trader at a profit. Nothing on chain says "liquidated" or gives the price, and the balance can be topped up to look whole. So the whole stake is booked at once, not only the part that went: a top-up cannot be told from the vault's own money, and booking less would let one hide a loss. It is booked once. As much of what is left as the vault had counted there is held at risk until it leaves, and while it is there it counts twice against the limit, as lost and as at risk. Its booking does not age out while the money is still in the account, and is dated the day the money leaves, whether it comes home or is lost: which of the two it was cannot be told either. Bringing it home ends the double count at once, and the loss then runs out its week. No more is held than the vault had counted there, however much a stranger adds.
- **Winnings left in Phoenix are margin for what is already open.** They back no new order until they fit under the limit. But a position open when they were made can lose them, and that loss is not booked, because it is not money the vault moved in.
- **The leverage cap on Phoenix is on entry terms.** It compares what the positions cost to enter with the book, and the book moves only when a result is realised. A position under water can be added to up to the cap as if it were not. Phoenix's own margin check still applies, and counts any collateral a stranger added. The same check holds a withdrawal back while the book holds anything: one that would leave what is open over the cap is refused with `OverLeverage`, and once losses have taken the book below what the cap asks, close first, which is never refused. That is the one rule `phoenix_withdraw` reads, and it reads it only then. Once the book is empty, after a write-off or a loss past it, everything of the vault's there is booked as lost already, and taking anything home only lowers what is exposed, so nothing of the program's refuses it; Phoenix's own margin check still decides how much it pays from under an open position. A withdrawal that empties the book can leave a position nearer liquidation, and a liquidation locks the vault for a day; it books nothing more.
- **A withdrawal from Phoenix can be held up by Phoenix's budget.** All of Phoenix's traders share one withdrawal budget that refills by the slot. When it is short Phoenix queues, and the program refuses a queued withdrawal. Money then comes back only in amounts the budget can pay at once. Positions can still be closed.
- **The share is reckoned on Phoenix alone, and on cash.** A second key with a share cannot open on Jupiter, where a gain cannot be measured to the unit. It is paid on a gain only once more has come home than was ever sent, so money left working in Phoenix delays its share. The reckoning starts from nothing when a share comes into force, and only then, so a share can be given only while nothing of the vault's is at risk anywhere and no request waits: nothing in Phoenix (no book, no position, nothing a write-off left), no Jupiter position and no bet. A key with no share may open on Jupiter, and a leg it opened before its share would otherwise be the unpaid half of a hedge whose other half is paid. A funder with money out brings it home first. Bets are the owner's alone and cannot be a key's hedge; they count because the rule is that nothing is at risk. Raising a share already in force is instant. Once a share is in force the owner's own Phoenix trades move the same reckoning, both ways, and so does a write-off: what it books is never counted back.
- **Phoenix decides whether a vault can use Phoenix at all.** Activation is Phoenix's to give, one account at a time.
- **A close that finds a liquidation does not close.** When `perp_close`, `bet_sell` or `bet_claim` finds something to reconcile, it saves it, emits `Settled` and returns without acting, like an open. A caller that sends one close and trusts the result leaves the position open. Read the event and ask again.
- **An unresolved market holds what cannot be paired.** Trading on a pm-AMM market stops at its end time and only its creator can resolve it. Until he does, the market takes neither a sale nor a claim. Pairs still redeem. Tokens on one side only stay at risk until the owner writes the stake off, which burns them. If the market would have resolved in the vault's favour, that payout is given up: a write-off before resolution is final.
- **A stray outcome token pins rent.** One outcome token sent to the authority by anyone keeps both outcome accounts of that market open after the vault's own exit, about 0.004 SOL, unless the market resolves and a claim burns it. Tokens left by a write-off of a resolved market, or sent in after an earlier write-off, do the same.
- **Every perps action is two transactions.** A request, then a keeper's fill a few seconds later. A request can be turned down or expire after 45 seconds, and then has to be refunded by a keeper or withdrawn with `cancel_request`. No other open or close, and no stake, can be made while it waits. An open and a close need Jupiter's price to be at most 10 seconds old.
- **Smaller ones.** Positions close whole; there is no partial close, no collateral top-up and no stop order. Six positions and four markets at most. One vault per owner key, and no instruction to close it, so the rent of the vault and its token account stays there and the token chosen at `open_vault` is the token for good. The token must have six decimals but need not be USDC. Jupiter keeps a position account after a full close, so that rent does not come back either. The 20 bps the leverage check sets aside for the way into a position is an allowance, not a reading: the swap into SOL cost 11.6 bps of collateral in the cases tested, and if it ever cost more than 20, Jupiter would record a position opened at the cap slightly above it. `pause` takes any time, however far off, and cannot be undone. A sale or claim that somehow took money out of the vault would be counted as returning zero, not refused. The SDK and the site trade the SOL market only. On Phoenix: four positions at most; no resting order and no stop; the trader account and the authority's account for Phoenix's token are never closed, so about 0.0135 SOL of rent stays there; Phoenix's token sent to that account by anyone stays there; the site's account page does not trade on Phoenix, which the local chain runs through the SDK and `pnpm e2e`.

## Review

Adversarial reviews were run against the Jupiter Perps and pm-AMM binaries: a full pass, a second on the fixes to the first, and a short third on the fixes to the second, each with a test proving every finding. `tests/review.rs` holds those tests. Each now asserts the fixed behaviour or, where a finding was accepted, the limit as it stands.

First pass, on the program as first written:

- **Critical: none.** No way was found for a stranger or the second key to take money out, change a rule, shorten a lock or book a loss that did not happen.
- **High: two, both fixed.** A close no keeper could fill could be parked over a liquidation, so that a top-up erased the loss and the lock with it. A request's bound must now be one a keeper fills. The close cap left out the borrow fee the position owed, which grows with time held and has no ceiling. The cap now subtracts it.
- **Medium: five, all fixed.** `open_vault` could be blocked for a chosen wallet by creating its token account first. A pending request, the second key's included, held back deposits, withdrawals, bet sales and claims. Pairs held in a market that never resolves could not be redeemed. A stake in a market drained of liquidity could not be written off before an end time that may be decades away. Every close failed when the price could not be read.
- **Low: five, two fixed and three accepted.** Fixed: a losing position could be levered far above the cap with a small add, and a position opened at the cap was recorded by Jupiter above it once fees were taken. Of the smaller items, the mint must now have six decimals. Accepted: a close that finds a liquidation elsewhere saves it and requests nothing; one stray outcome token pins rent; and the rest of the smaller items, the lack of a vault close among them. All are under [Known limits](#known-limits).

Second pass, on those fixes:

- **Critical: none.**
- **High: one, fixed.** A close that named the wrong price account went out with no bound and no cap, so it could be parked again, and stakes no longer waited for a pending request: a stake could be taken while a liquidation behind that close went unbooked and unlocked. A close must now name the custody's own feed, and `bet_buy` waits for a pending request.
- **Medium: three, all fixed.** The same wrong feed let the second key book a healthy position as lost in full and lock the vault, and park a close so that the owner's own close waited. A stake written off before its market ended kept its tokens, so once the loss aged out the same market could hold several limits' worth of stake. A close now goes out unpriced only when Jupiter's accounts cannot be read at all, a stale price is refused, and a write-off before the end burns the vault's tokens.
- **Low: three, one fixed and two accepted.** Fixed: the price could be 60 seconds old, which left room for an honest close to miss its bound by luck; it is now 10. Accepted: a top-up inside a close no longer needs outside money, since tokens withdrawn and sent straight back count as arrived, but it is still bounded by the cap; and a Jupiter layout change books every close as a total loss and locks. The first pass's accepted items stand.

A third, shorter pass on those fixes confirmed that a close can no longer be sent unpriced by choice (the custody must be the position's own, and the feed the custody names) and that stakes wait for a request. It found one more medium: a write-off after the end time but before the market was resolved still kept the tokens, so stake on several unresolved markets could build up past the limit. A write-off now burns the tokens until the market is resolved.

Tried and found not to work: a fill in the same second as its request, which would have been booked as a refund (Jupiter refuses it twice over); another custody and feed passed to a close to inflate the cap; a stranger creating a request's token account first; `min_out` as a second way to park a close; parking an open, by its bound or by `min_out`.

What the review could not check:

- **More than two positions.** The fixtures hold the SOL and USDC custodies only. Six slots, and the compute and size of the largest instruction, are by count and not by measurement.
- **The ETH and BTC markets.**
- **Live keeper behaviour.** How fast Jupiter's keepers hand back a request they cannot fill or one that has expired, and borrow fee accrual on a custody that is being traded.
- **pm-AMM group markets and bet-vault markets**, their cancel and void paths, and Token-2022 mints.

The SDK, the keeper and the site were not reviewed.

A fourth pass was run on the Phoenix leg and the funded account, against the Phoenix and Ember binaries on the local exchange. `tests/review_phoenix.rs` holds its tests. Each now asserts the fixed behaviour or, for the one limit that was accepted, its true bound.

- **Critical: none.** No way was found to make the vault's own money leave past the limit or come back uncounted.
- **High: one, fixed.** A second key was paid a share of the funder's own stake. The share is reckoned on what has come home less what was sent, and that reckoning started from nothing whenever the key changed, with money in Phoenix or not: a funder with 300 there named a key and gave it half, and the key brought the 300 home and claimed 150 of it. A reckoning now starts in one place, when a share comes into force, and only with nothing of the vault's in Phoenix: no book, nothing reserved, nothing held, no position. Replacing a key that has a share needs the same, where it used to overlook what a write-off had left.
- **Medium: two, both fixed.** Every cut of a liquidation booked what was still in the account as lost again, and so did an account that could not be read and then could: four cuts of a 300 stake that really lost 219.42 booked 869.29, and anyone could add to the count with `phoenix_sync`. A write-off now books the stake once, and the booking of what it leaves follows that money: it stays while the money is there and is dated the day it leaves. And a second key was paid a share of collateral somebody else put in: a loss the book could not hold was dropped, and the gain that only made that collateral whole was counted as the vault's, so trading that lost 91.87 banked a gain of 197.30. The part of a loss the book cannot hold is now carried, and a gain makes it good before any of it is the vault's.
- **Low: two, both fixed.** A withdrawal could take collateral from under a position, leaving a vault capped at 2x holding one at 17x; a withdrawal that would leave what is open over the cap is now refused. And `perp_open` and `bet_buy` looked for the Phoenix account at a place that moved when they found something to settle, so they failed where they should have saved it; they now find it by the list the sender could build.
- **Accepted, with its bound corrected.** A key trading against its own other account was said to take at most the weekly limit. It can take everything in the account, winnings left in Phoenix and collateral put in directly included, through a lock or a pause. That is now what [Known limits](#known-limits) says (the next pass corrected "book" to "account").

Three things the fixes decided that the findings did not ask for. A write-off still books the whole stake at once, not only what went: a top-up cannot be told from the vault's own money, so booking less would let one hide a loss. What changed is that nothing is booked twice. An account that has lost more than the vault had in it, or was written off, takes no new risk until it is emptied, because money of the vault's that no book counts could otherwise be staked again unseen. And the carry ends when it is made good or when the account is empty, not before.

The review also named a gap in the walks: their model shared the program's own assumption about whose a gain is, so they could not see the two findings on the share. The model now makes others' collateral whole before a gain is the vault's, and the walks keep a second ledger of the funded account in cash alone, with two checks at every step: the share accrued is never more than the share in force times each rise of what the vault's own money has brought home over what it sent, and the loss booked at Phoenix is never more than what was staked there less what came back counted. Run against the program as reviewed, each fails.

Tried and found not to work: three markets opened and closed out of account order, to make a false write-off; lamports left loose in the account, to move collateral of another kind inside one of the program's calls; a stranger's transfer or SOL restarting the wait after a deposit; blocking registration with lamports sent to the address first, registering the account from outside for too few positions, and closing it as the key that paid its rent.

What this pass could not check: a partial liquidation of the size mainnet caps and an activation on mainnet; a "locked deposit" entry in the account, which would make every order that adds risk unreadable and every way out a write-off, and which a stranger cannot bring about today; and the replay engine in the SDK.

A fifth pass was run on those fixes, the same way. `tests/review_phoenix_second.rs` holds its tests. Each now asserts the fixed behaviour or, for the two limits it set out, the limit as it stands.

- **Critical and high: none.** Nothing found lets a stranger or the key take the vault's money past the limit.
- **Medium: one, fixed.** A key given a share after it opened on Jupiter was paid on one leg of a hedge. The share started with Phoenix clear and asked nothing of Jupiter: long 1,500 of SOL on Jupiter with no share, half a share given, short 10 SOL on Phoenix, SOL down 6%, and the vault paid the key 41.49 out of two legs that together lost 9.35. A share now starts only when nothing of the vault's is at risk anywhere and no request waits.
- **Low: four, two fixed and two set out as limits.** Fixed: after a write-off no withdrawal passed while a position was open, because the cap was checked against a book of nothing; the cap is now read only while the book holds something. And one unit of collateral moved in by anyone before each withdrawal kept a written-off account from ever being seen empty; `WITHDRAW_ALL` now takes everything the account holds as the call reads it. Set out: money put into the exchange account directly is not the vault's, so a funder's top-up that is lost is not charged to the second key, and the funder funds through the vault; and a key trading against its own other account can take everything in the account, not only the book.

The pass also found that the walks' cash ledger was a second copy of the program's rule, which can catch a program that breaks the rule but not a wrong rule. The walks now also keep a purse that knows only what tokens moved: every unit that left the vault's token account for Phoenix, every unit that came back, what the second key's own Jupiter legs sent and got back, what the key was paid, and what anybody put into the account directly. After every step, while nobody has put money in directly, what the second key has been paid and is owed is never more than its share of every rise in the vault's net cash, counting what was out in Phoenix and in the key's Jupiter legs when the share started as sent at that moment; and in every walk the vault's net cash out to Phoenix in any seven days stays within the limit and what funding hid. A new walk, 4,000 x 500, has nobody put money in but the vault while keys and shares change at any step and a key with no share opens on Jupiter. Run against the program with the share-start fix taken out, the purse fails it: the key was paid 3.99 against a share of 2.45 of what the vault's cash really rose by. With direct top-ups the first check cannot be stated from cash alone, which is the limit above.

Lowering a share still waits only for nothing to be counted in Phoenix, not for what a write-off left: that is booked as lost already and comes home as plain balance, so nothing of it accrues at either rate, and a test shows lowering over it strands nothing.

The fixes to this pass have not been reviewed.

## Verify it yourself

Linux or WSL. The scripts are bash and use `python3`, `curl`, `od`, `truncate`, `sha256sum` and GNU `date`.

Pinned by the repo: Rust 1.89.0 (`rust-toolchain.toml`), `anchor-lang` and `anchor-spl` 1.2.2, LiteSVM 0.15.0, `Cargo.lock`, `pnpm-lock.yaml`, Node 20 or newer (20.19 for the site). Not pinned: the Solana and Anchor command line tools. It was built with Solana CLI 3.1.10, Anchor CLI 1.2.2 and pnpm 10. The local chain needs a newer validator than that CLI ships, as set out at `pnpm validator` below; the build and the tests do not.

From a clean clone, in this order:

```sh
pnpm install
```

Installs the three workspaces (`sdk`, `keeper`, `app`). About 15 seconds with a warm store.

```sh
pnpm fixtures
```

Dumps the Jupiter Perps, pm-AMM, token metadata, Phoenix perps and Ember programs from mainnet into `programs/brake/tests/fixtures/`. Reads only, from `https://api.mainnet-beta.solana.com` unless `RPC` is set. It prints a SHA-256 for each binary. The binaries this was built against:

| File | Bytes | SHA-256 |
|---|---|---|
| `jupiter/perps.so` | 2,586,336 | `3f3e98031af3e52cd970b7095d9d705c35029f676e4976bca996ca403bc55bd1` |
| `predict/pm_amm.so` | 1,513,032 | `cd12a8a7ec8a5b4e4654a17464b730086a31c864d5901ae5be43d63bb0b3a457` |
| `predict/token_metadata.so` | 707,448 | `99ee61a5159e15a359b01298b52c9f9f912eb19e47bdfe83987c16de52a4b1ff` |
| `phoenix/eternal.so` | 3,418,784 | `3cc6cb9a75e71389c553397c1c28ac25ce6c9d9458aff6ac218a09a8caa3aa34` |
| `phoenix/ember.so` | 66,624 | `1bafaf00502564a5dd86325e4cfaece61847d2aaea03d58241bcc0dae4f333f6` |

Phoenix upgraded its engine after this was first built (last deployed in slot 476,706,611). The table names the upgraded binary, and all 186 tests pass on it as they did on the one before, `1e4e46af555c83e51cf97a61ce7f62a055e9cf01e6a9f9b023811913d2e0cc31`, 3,398,920 bytes.

If yours differ, the program has been upgraded since, and that is exactly the dependence described above. The binaries are not committed. The nine Jupiter account files and `manifest.txt` are, and the recorded results are against that snapshot, so the command leaves it alone. `ACCOUNTS=1 pnpm fixtures` fetches the accounts as they stand today instead; `git checkout programs/brake/tests/fixtures/jupiter` puts the snapshot back.

Two Phoenix files are committed too and kept unless asked for. `phoenix/localnet.json` is the setup file from Phoenix's public client repository (`Ellipsis-Labs/rise-public`, MIT, at the commit the script names), which the tests replay to build their exchange; the script checks its SHA-256, and `SETUP=1` fetches it again. `phoenix/global_config.bin` is mainnet's Phoenix global config, read for its SOL collateral settings in one test.

```sh
pnpm build:program
```

Runs `anchor build --ignore-keys` and copies the IDL into the SDK. The tests load `target/deploy/brake.so`, so this comes before them. A first build compiles the whole dependency tree and is slow; later ones take seconds.

```sh
pnpm test
```

Runs `cargo test`. Expect `47 passed`, `35 passed`, `31 passed`, `31 passed`, `18 passed`, `12 passed`, `10 passed` and `2 passed` for `accounting`, `jupiter`, `phoenix`, `predict`, `review`, `review_phoenix`, `review_phoenix_second` and `unmet`. Once compiled, the eight took about 45, 62, 70, 45, 26, 36, 16 and under one second in the last recorded run, one file at a time.

```sh
pnpm test:replay
```

Prints 83 lines beginning `ok` and then `83 checks passed`.

```sh
pnpm validator
```

Leave it running. It needs `solana-test-validator` from Agave 4.4.2, the release it was run on. Anchor builds Brake as SBPF v3 and the Phoenix engine on mainnet is SBPF v3 too; the test validator of release 3.1.10 loads such a program and then answers every call to it `Program is not deployed`, and Phoenix is closed source, so it cannot be rebuilt in the older format. The newer validator does not have to replace the installed tools: unpack the Linux release archive of Agave v4.4.2 into `~/agave-4.4.2` and the script finds `~/agave-4.4.2/solana-release/bin/solana-test-validator` by itself. `BRAKE_VALIDATOR` names another path. Failing both it takes the one on the `PATH`, and it stops with one line if what it found is older than release 4.

It runs `anchor build --ignore-keys --no-idl`, which finds nothing to do after `pnpm build:program`, and loads `target/deploy/brake.so`, the file the tests load. It builds the price stub (slow the first time), writes the copy of Jupiter Perps that answers to a local keeper key, and stops with a message if the keeper key is not where it expects in `perps.so`. It prints a notice headed `Brake local chain. This is a copy for development, not mainnet.` that lists every stand-in, then the RPC address, `http://127.0.0.1:8799`, and the validator it is using.

```sh
pnpm keeper
```

In a second terminal, and leave it running. It prints `local keeper <key> on http://127.0.0.1:8799` and a control endpoint at `http://127.0.0.1:8787`. Every two seconds it publishes prices, fills or hands back pending requests, tries to liquidate every open position (Jupiter decides; a healthy one is refused) and calls `settle` when something changed. It reads mainnet prices and sends nothing there. It refuses to start against anything but a local RPC.

On a chain that has no Phoenix exchange yet it builds one first, which takes about half a minute, and only then opens the control endpoint. After that every tick also publishes the Phoenix oracle's prices and moves the maker's orders when SOL has moved. It does nothing to a vault's Phoenix account unless told to.

```sh
pnpm e2e
```

In a third terminal. Prints the two walks excerpted above, the first ending `SOL price follows mainnet again` and the second `SOL at Phoenix follows the local SOL price again`. The first waits on the keeper several times, and any single wait gives up after 90 seconds; the second waits on nobody, since a Phoenix order fills in its own transaction. Allow about a minute for both. They move the local SOL price down 5% and back, and pin SOL at Phoenix at 150, 130, 150, 137, 150 and 160 dollars before letting it follow again. One step moves 100 of collateral into the vault's Phoenix account from one of the local exchange's test traders, with that trader's key from Phoenix's published setup file.

```sh
pnpm dev
```

Serves the site at `http://localhost:5199`. With the validator and keeper running, the account page works against the local chain: make a burner key in the browser, take test SOL and USDC from the keeper's faucet, open a vault and trade. The replay page needs neither.

`pnpm local` talks to the running keeper: `status`, `price`, `price set <usd>`, `price shock <percent>`, `price live`, `faucet <wallet> [sol] [usdc]`, `markets`, `markets seed`, `markets resolve <market> <yes|no>`. For the local Phoenix exchange: `phoenix` (its accounts, price and quotes), `phoenix price set <usd>`, `phoenix price shock <percent>`, `phoenix price mirror`, `phoenix premium <percent>` (the perp price over spot, which is the price Phoenix values positions at, so leave it at 0 unless funding is the point), `phoenix quotes <spread> <lots>` (the maker's orders), and four that take a vault's address: `phoenix activate`, `phoenix liquidate`, `phoenix funding` (a stranger's touch that makes Phoenix settle the account's funding) and `phoenix sync`. The faucet's USDC is the token the local exchange wraps.

## The replay

The replay page takes any wallet address and runs its real Jupiter Perps history through the limit and the lock.

The history comes from Jupiter's public endpoint, `https://perps-api.jup.ag/v1/trades`, which needs no key. The visitor's browser fetches it in one request and runs the engine in a web worker. No server sits in between, and there is nothing to connect or sign. The engine is `sdk/src/replay.ts`. It imports nothing and keeps the same books as the program, in dollars: the eight buckets, at risk, the 24 hour lock and the tenth-of-cost rule. It will not replay a history Jupiter cut short, because a cut history shows closes whose opens are missing.

It differs from the program where real histories force it to. Partial closes pay down what was put in, as bets do in the program. Collateral top-ups count as money put at risk. A leverage cap, if one is set, is judged against collateral put in, without the program's look at what a position is worth before an add or its allowance for the way in. The slot limits, the one-request rule and the 72 hour wait are not modelled. All figures are after Jupiter's fees and exclude swap and network fees.

What it cannot know:

- **A refused trade is assumed never made.** The trader might have waited out the day, traded smaller or gone to another venue. None of that is modelled.
- **After a refused add, the same exit is assumed.** What is left of the position ends when the real one did. With less in it, it could have been liquidated sooner, or not at all.
- **Roughly one wallet in six does worse under a limit.** A limit refuses by size and timing, not by merit, so it turns away winning trades as readily as losing ones. Of 423 complete histories from the sample below, 71 came out behind at $200 a week and 73 at $1,000 (85 at $50).
- **Hindsight.** The visitor picks the limit after seeing the history. In the account it is set before the trades and takes 72 hours to loosen.
- **Early history may be missing.** Jupiter's record may not reach all the way back. The page counts closes that have no open and says so.

One number in the replay is a property of the rules and not of these assumptions: on a complete history, the replayed books never go above the limit. That held for all 423 at $50, $200 and $1,000.

The replay also takes a Phoenix history. `replayPhoenix` in the same engine is fed by `sdk/src/replay-fetch.ts`, which reads Phoenix's public endpoint, `https://perp-api.phoenix.trade`, from the visitor's browser: fills, collateral moved in and out, funding and the trader state. There it keeps the books of the Phoenix leg. Cash inside the account is the money at risk. Winnings left inside cushion the positions already open and never back a new one. A close the venue made writes the book off and locks. A fifth position is refused. With no limit set, the replay comes to the real result to the cent. It declines a history it cannot carry and says why: an address no key holds, a market maker, more fills than were fetched, or too much made or lost on collateral the public record does not show.

## Two measured facts

The site quotes two figures. Both come from 490 wallet histories pulled from the same public endpoint, over 180 days.

- **The median active trader paid $543 in fees and lost $472.** Method: per wallet, fees are summed over closed positions, and the result is cash returned less cash put in, so after every fee Jupiter charged. The two medians are taken separately, over 480 of the 490 wallets; they are not one wallet's figures. Before fees the median wallet was down $31.
- **Half of all liquidations are followed by a new position from the same wallet within the hour.** Method: for each liquidation, the time to that wallet's next open. It was 49.1% within the hour, 30.9% within ten minutes and 84.1% within 24 hours. The window holds 7,819 liquidated positions. This describes what happened. It makes no claim about cause.

What the sample is: wallets found through their trades, so weighted towards frequent traders. What it is not: the whole venue, which had about 429,000 distinct position owners at the time, or the average trader. Histories were capped at each wallet's latest 2,500 rows (6,000 for the first 150), so 114 heavy wallets cover less than the 180 days, and median coverage is 110 days.

## Repository layout

```
programs/brake/src/     the program (Anchor)
  state.rs              the books, the rules and reconcile
  instructions/         vault, rules, perp, bet and phoenix handlers
  jupiter.rs, pmamm.rs, phoenix.rs
                        hand-written calls and account readers for the three venues
programs/brake/tests/   jupiter.rs, phoenix.rs, predict.rs, review.rs, review_phoenix.rs and
                        review_phoenix_second.rs (LiteSVM against the binaries),
                        accounting.rs (random walks), unmet.rs (the funding gap, pinned),
                        common/ (harness), fixtures/
sdk/                    TypeScript client: instruction builders, account decoders,
                        the replay engine and its checks
keeper/                 the local stand-in keeper, the Phoenix exchange it builds, its control
                        endpoint and CLI, the two e2e scripts
local/price-stub/       the program loaded at the oracle address on the local chain
scripts/                fixture fetchers and the local validator
app/                    the site: landing, account, replay (Vite, React)
```

## Program id

`7rEY6Lo5qDEVtcDjCErAMNgRSTBzVSy5j3Bs9Hc7Dz1A`, declared in `programs/brake/src/lib.rs`. Not deployed on mainnet or devnet. The local validator loads the build at this address.

It calls Jupiter Perps at `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu`, the pm-AMM at `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, Phoenix perps at `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` and Phoenix's token wrapper, Ember, at `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`.

## Licence

MIT. See [LICENSE](LICENSE).
