# Brake

Brake is a Solana program that holds a trader's USDC, places their trades on Jupiter Perps and on the pm-AMM prediction market through accounts only the program can sign for, and refuses any trade that breaks three rules the owner set beforehand.

It runs today against the real Jupiter Perps and pm-AMM binaries in tests and on a local chain. It is not on mainnet and it is not audited. What that leaves unproven is set out under [What is proven and what is not](#what-is-proven-and-what-is-not).

## The three rules

As `programs/brake/src/state.rs` implements them.

**1. A weekly loss limit.** An open or a bet is accepted only if its collateral or stake is no more than `weekly_loss - (lost + at_risk)`.

- `at_risk` is collateral and stakes sent out and not yet returned or written off. A request no keeper has filled yet counts.
- `lost` is the sum of eight daily buckets keyed by UTC day. A loss goes into the bucket of the day it is booked, and that bucket is cleared at the start of the eighth UTC day after. So a loss counts for at least seven days and at most eight. Eight calendar buckets is the smallest number that covers every 168 hour span.
- Money coming back first pays down what was put in. Anything beyond that is ignored. No instruction adds winnings to the limit or takes them off `lost`.

**2. A 24 hour lock after a wipeout.** `locked_until` is set to 24 hours after the moment the program records any of these:

- a position that is gone with no close request of the vault's behind it. Only the program can ask to close, so this is a liquidation, and the whole collateral is booked as lost;
- a close that returned less than a tenth of what was put in, which includes a position liquidated while its close was waiting;
- an add that filled after the position under it had been liquidated.

While locked, `perp_open` and `bet_buy` fail with `Locked`. `perp_close`, `bet_sell`, `bet_redeem`, `bet_claim`, `bet_write_off`, `cancel_request` and `withdraw` never read the lock or the limit. The owner can make the lock longer with `pause` and cannot make it shorter. A lost bet does not lock.

**3. Tightening is instant, loosening takes 72 hours.** When `set_rules` asks for a higher limit or a higher leverage cap, the rules in force become the lower of old and new in each field at once, and the requested rules are queued. They take effect at the first instruction that touches the vault 72 hours or more later. Rules that loosen nothing apply in the same transaction and cancel anything queued. A second loosening request replaces the first and restarts the wait.

The rules struct has one more field, a leverage cap. Position size after a trade may not exceed the cap times what backs the position. For a new position that is the collateral, less Jupiter's open fee on the size and less 20 bps of the collateral for what the way in costs besides (the swap into SOL on a long, USDC priced under a dollar). For an add it is that, plus the lesser of what was already put in and what the position is worth at Jupiter's price now. So a losing position cannot be levered back up, a winning one earns no extra size, and a position opened at the cap is not recorded by Jupiter above it.

**An optional second key.** The owner can name a `trader` key. It may call `perp_open`, `perp_close` and `cancel_request`, inside the same rules, and nothing else.

| Instruction | Owner | Second key | Anyone |
|---|---|---|---|
| `perp_open`, `perp_close`, `cancel_request` | yes | yes | no |
| `bet_buy`, `bet_sell`, `bet_redeem`, `bet_claim`, `bet_write_off` | yes | no | no |
| `withdraw`, `withdraw_sol` | yes | no | no |
| `set_rules`, `set_trader`, `pause` | yes | no | no |
| `deposit`, `settle` | yes | yes | yes |

None of the parts is new. Centralised exchanges ship cool-off locks, and a closed-source vault program on mainnet (`8fVxzfLyPrATjNCcVpR2jPJAeSiJCKxwo6BLq2KrNUis`) already wraps Jupiter Perps behind a cooldown. What is different here: the limit is on money lost and at risk, not on time; a perps venue and a prediction market count against the same number; loosening is delayed by the program that holds the money; and the source is open.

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

## The decision that shaped the accounting

A token account accepts transfers from anyone. So does an outcome token account. If the program read "the balance went up" as "money came back", the owner could hide a loss from his own limit by sending tokens in from another wallet at the right moment.

So no balance a stranger can add to is ever read, on its own, as proceeds. What replaces it in each place:

- **Fill or refund of an open.** Both make the request account disappear. A refund returns the collateral, which a top-up could imitate. The program reads the position's `update_time` instead: Jupiter stamps the position when it fills a request and leaves it alone when it refunds one. Stamped after the request means filled, and the collateral stays at risk. Both behaviours are tested against Jupiter's binary.
- **Proceeds of a close.** These do arrive as a balance change, so they are believed only up to a cap. The cap is fixed when the close is requested: the position's value at Jupiter's own price for that market (the feed the custody account names, at most 10 seconds old), less the close fee, less the borrow fee the position owes by the custody's own counter, plus 10 bps of size for price movement before the keeper executes. Whatever arrives above the cap is not counted. When Jupiter's custody or feed account cannot be read at all the cap is zero.
- **Bets.** The vault tracks how many YES and NO tokens it bought itself. When a sale includes tokens someone else sent in, only the vault's share of the proceeds is counted. A claim counts at most one unit per tracked winning token. A redeemed pair counts only when both of its tokens are tracked.
- **Anything the program moves itself.** A deposit, a withdrawal or a bet's return inside a pending close moves the close's mark by the same amount, so none of it can pass for proceeds or hide them. A deposit made through the program is not a top-up.

The cap bounds this problem. It does not remove it. See the known limits.

## What is proven and what is not

### Proven

**112 Rust tests in four files, and 17 checks on the replay engine.** All pass on the current build.

`tests/jupiter.rs` (35), `tests/predict.rs` (31) and `tests/review.rs` (18) run in LiteSVM 0.15.0. They load the built `brake.so` beside the Jupiter Perps and pm-AMM program binaries dumped from mainnet and not modified, with nine mainnet accounts as they stood when fetched: Jupiter's perpetuals, pool, SOL and USDC custodies, their token accounts, the two price accounts, and the USDC mint. The stand-ins in these tests are:

- signature checks are off, so that Jupiter's own keeper key (`DFZcDnmEYNUK1khquZzx5dQYiEyjJ3N5STqaDVLZ88ZU`) can be named as the signer of keeper instructions;
- the USDC mint authority is a test key;
- the price and publish time of the two price accounts are written directly, and the clock is set by the test;
- prediction markets are created, seeded and resolved by a test key.

Among the things these show: a position owned by the authority and booked at risk; opens over the limit and over the leverage cap refused; a liquidation booked in full with a lock, and a close still accepted; a trade that finds a liquidation saving the lock and not trading; requests that are turned down or expire leaving nothing at risk, lost or locked; Jupiter refusing to fill in the same second as the request, stamping the position on a fill and on a liquidation, and leaving the stamp alone on a refund; a top-up after a fill not passing for a refund; a top-up after a losing close hiding no more than its bound; a liquidation while a close waits; loosening refused at 72 hours less one second and accepted at 72 hours; a bet and a position sharing one limit; tokens sent in before a losing sale or claim not shrinking the loss.

And since the review: a price bound one unit inside the 50 bps margin refused on open and on close for both sides, and one at the margin filled by Jupiter; an open and a close refused against a stale price or another market's, so that no caller can send a close unpriced; a close against a feed with another owner, discriminator or length going through with a cap of zero and booking the whole cost; a stake refused while a request waits, and a liquidation behind a waiting close locking before the next stake; a deposit, a withdrawal, a sale, a claim and a redemption inside a pending close each leaving the booked loss exact, to the unit; proceeds withdrawn before they were settled still counted; the cap matching Jupiter's own two counters for the borrow fee after 14 days, for a long and a short; a vault opening over a token account a stranger created first, and refused for a token of five or nine decimals; pairs redeemed in a market past its end that nobody resolved; pairs made with tokens sent in paying nothing down; a stake written off while its market still trades taking its tokens with it, so stake in one market cannot build past the limit, and one written off after the end leaving them; a write-off naming another market's tokens refused; an add to a position 15% down refused at a size the old check allowed; a position opened at the cap recorded by Jupiter under it.

`tests/accounting.rs` (28) uses no chain. It drives the program's own `Vault` methods inside a small model that plays the parts the program cannot see (keepers filling, refunding and liquidating, strangers sending tokens in, time passing) and keeps its own record of what was really lost. Four of the tests are random walks, 11,000 walks and 4.6 million steps in all:

| Walk | Walks x steps | What is checked |
|---|---|---|
| Honest | 4,000 x 400 | after every step, real losses in the last seven days are within the limit |
| With top-ups | 4,000 x 400 | after every step, real losses are within the limit plus the bounded amount a top-up inside a close can hide |
| With rule changes | 2,000 x 400 | no open is accepted under a limit looser than the loosest one asked for at least 72 hours earlier |
| Every span | 1,000 x 600 | for each loss, the seven days ending at that loss are within the limit |

Every walk also deposits, withdraws (a quarter of the time everything, proceeds not yet settled included), sells and tries to stake while a close is pending, moving the mark through the same method the instructions call. In every walk, no trade is accepted over the limit or inside a lock. The honest walk fails itself unless it saw more than 10,000 accepted trades, 10,000 refusals and 10,000 losses. These walks test the bookkeeping against a model of Jupiter, not against Jupiter. The LiteSVM tests are what tie the model to the venue.

**An end-to-end run on a local chain.** `pnpm e2e` drives a fresh vault through the SDK against a local validator and the local keeper. Recorded on the current build, trimmed:

```
vault opened: may lose 100.00 USDC in any seven days, leverage up to 50x
long with 150 USDC of collateral: refused, OverLimit (6003): this would put more at risk than the weekly limit allows
keeper filled the long
  vault: balance 280.00 | at risk 20.00 | lost 0.00 of 100.00 | room 80.00 | unlocked | request none | perps [20.00] | bets []
long closed; what the round trip cost is booked as lost
  vault: balance 299.82 | at risk 0.00 | lost 0.18 of 100.00 | room 99.82 | unlocked | request none | perps [] | bets []
second long filled: $500 of SOL on 15 USDC
SOL price moved down 5% to $66.71
long liquidated: its collateral is lost and the vault is locked
  vault: balance 274.82 | at risk 10.00 | lost 15.18 of 100.00 | room 74.82 | locked 24.0h | request none | perps [] | bets [10.00]
new long while locked: refused, Locked (6005): the account is locked; closing is still allowed
new bet while locked: refused, Locked (6005): the account is locked; closing is still allowed
bet sold; getting out is never blocked by the lock
```

### Not proven

- **Nothing runs on mainnet.** At the time of writing no account exists at the program id on mainnet or devnet. No Brake transaction has touched real money.
- **The local chain is a copy with stand-ins.** Jupiter Perps is the mainnet binary with 32 bytes changed: the first of its hardcoded keeper keys, at offset 2,417,152, is replaced by a local key. Prices are written by hand through a 26 line stub loaded at the oracle program's address; the local keeper either mirrors the mainnet feeds every two seconds or holds a price it was told to. USDC is the mainnet mint account with the local key as its mint authority. The pool and custodies are a snapshot, frozen when fetched. Prediction markets are created, seeded and resolved by a local key. The pm-AMM and token metadata programs are unmodified dumps.
- **Jupiter's keepers have never served this program.** That they serve program-owned accounts at all rests on other programs' transactions on mainnet. One example: in `4mEbeSWUe9rGNvbeJSs3WtEb8s6Ka8NRPiaAosgAR7ZkriuZBm97tSY8SZWC89UR8DdKDMZnpDhPrMcsZE76rfax` the vault program named above creates an increase request by cross-program call, and in `39aPcnvgTQD8TvGjuM2m62V3QjMVBcJT6QsYZKbt2brj5iKEY7DGYQX691ZadkPDYb9N4ZiPw8eRTcPT24kFzxsL`, three seconds later, Jupiter's keeper fills it. The keepers are off chain and closed. Nothing obliges them to serve a new program.
- **The program depends on layouts Jupiter can change.** It reads Jupiter's position, custody and price accounts and the pm-AMM market account at fixed byte offsets, and builds its calls by hand from fixed discriminators (`jupiter.rs`, `pmamm.rs`). Jupiter Perps is closed source and upgradeable. If a layout moves, Brake reads the wrong bytes. It checks owners, discriminators and lengths, not meaning.
- **Nothing is audited.** An adversarial review was run and its findings were fixed or accepted, as set out under [Review](#review). A review is not an audit, and the fix made after the third pass has not been reviewed.

### Known limits

- **Another wallet goes around everything.** Brake binds an account, not a person. The owner can also withdraw at any time. The limit is on what the account can lose, not on what can be taken out and lost elsewhere.
- **A top-up timed inside a close can hide part of a loss.** Tokens sent straight to the vault's token account between a close request and its settlement count as proceeds up to the cap. A `deposit` does not: it moves the mark. In the ordinary case a top-up hides at most the gap between the cap and what the close really paid: the 10 bps of size, plus what Jupiter takes that the cap does not model, which is the swap back to USDC on a long and whatever borrow fee has accrued since the custody's counter last moved. Measured on a long and a short of 500 on 20 of collateral, held 14 days and closed at an unchanged price, the cap was above the proceeds by 0.52 and 0.50 USDC, which is 10.4 and 10.0 bps of size and the same as for a close made at once. With the borrow fee left out, as it was before the review, the long's gap was 3.15.
- **The borrow fee in the cap is as old as the custody's last trade.** Jupiter moves a custody's counter only when someone trades on it. On the live SOL and USDC custodies that is every few seconds. On a custody nobody trades on, the fee accrued since its last trade is missing from the cap. In the test snapshot, where nothing else trades unless a test makes it, that left the cap of the 14 day long above its proceeds by more than 3 USDC.
- **If a liquidation lands in the seconds a close waits, the gap is the whole cap.** A close can no longer be parked: its bound has to be one a keeper fills, so it stands for the second or two a keeper takes and not for as long as its owner likes. Inside that window the old case remains. The close returns nothing, and a top-up can pass for everything the position was worth when the close was requested. If it brings the counted return to a tenth of the cost or more, the lock is avoided too. Without a top-up this case books the whole cost and locks. If Jupiter's keepers were slow, the window is as long as they take, up to the 45 seconds after which the request can be cancelled.
- **If Jupiter changes its account layout, every close is booked as a total loss.** A close that cannot read the custody or the feed is sent with no check on its bound and a cap of zero. The whole cost is booked as lost and the vault locks, even if the close then pays in full. That overstates the loss, which is the direction the books are allowed to be wrong in. A close sent this way may also be one no keeper fills. It then stands until `cancel_request` is allowed, and holds back other requests and stakes meanwhile.
- **A price outage holds closes back.** A close needs a price no more than 10 seconds old. If Jupiter's feed stops moving, closes are refused with `StaleOracle` until it moves again. Jupiter cannot fill a close in that state either.
- **One case overstates a loss.** If a position is being closed for less than was put in, and the price moves in its favour by more than the 10 bps between the close request and its execution, proceeds above the cap are not counted. The booked loss is then larger than the real one.
- **The second key is perps only.** The reason is given above: whoever creates a market controls its outcome. The second key can still lose up to the limit in any seven days. It can hold a request pending, which makes the owner's own open, close and stake wait, and nothing else. Its requests must name the market's own feed at a bound a keeper fills, so each stands for seconds. `set_trader` never waits, so the owner can remove the key at any moment.
- **A close that finds a liquidation does not close.** When `perp_close`, `bet_sell` or `bet_claim` finds something to reconcile, it saves it, emits `Settled` and returns without acting, like an open. A caller that sends one close and trusts the result leaves the position open. Read the event and ask again.
- **An unresolved market holds what cannot be paired.** Trading on a pm-AMM market stops at its end time and only its creator can resolve it. Until he does, the market takes neither a sale nor a claim. Pairs still redeem. Tokens on one side only stay at risk until the owner writes the stake off, which burns them. If the market would have resolved in the vault's favour, that payout is given up: a write-off before resolution is final.
- **A stray outcome token pins rent.** One outcome token sent to the authority by anyone keeps both outcome accounts of that market open after the vault's own exit, about 0.004 SOL, unless the market resolves and a claim burns it. Tokens left by a write-off of a resolved market, or sent in after an earlier write-off, do the same.
- **Every perps action is two transactions.** A request, then a keeper's fill a few seconds later. A request can be turned down or expire after 45 seconds, and then has to be refunded by a keeper or withdrawn with `cancel_request`. No other open or close, and no stake, can be made while it waits. An open and a close need Jupiter's price to be at most 10 seconds old.
- **Smaller ones.** Positions close whole; there is no partial close, no collateral top-up and no stop order. Six positions and four markets at most. One vault per owner key, and no instruction to close it, so the rent of the vault and its token account stays there and the token chosen at `open_vault` is the token for good. The token must have six decimals but need not be USDC. Jupiter keeps a position account after a full close, so that rent does not come back either. The 20 bps the leverage check sets aside for the way into a position is an allowance, not a reading: the swap into SOL cost 11.6 bps of collateral in the cases tested, and if it ever cost more than 20, Jupiter would record a position opened at the cap slightly above it. `pause` takes any time, however far off, and cannot be undone. A sale or claim that somehow took money out of the vault would be counted as returning zero, not refused. The SDK and the site trade the SOL market only.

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

## Verify it yourself

Linux or WSL. The scripts are bash and use `python3`, `od`, `truncate`, `sha256sum` and GNU `date`.

Pinned by the repo: Rust 1.89.0 (`rust-toolchain.toml`), `anchor-lang` and `anchor-spl` 1.2.2, LiteSVM 0.15.0, `Cargo.lock`, `pnpm-lock.yaml`, Node 20 or newer (20.19 for the site). Not pinned: the Solana and Anchor command line tools. It was built with Solana CLI 3.1.10, Anchor CLI 1.2.2 and pnpm 10.

From a clean clone, in this order:

```sh
pnpm install
```

Installs the three workspaces (`sdk`, `keeper`, `app`). About 15 seconds with a warm store.

```sh
pnpm fixtures
```

Dumps the Jupiter Perps, pm-AMM and token metadata programs from mainnet into `programs/brake/tests/fixtures/`. Reads only, from `https://api.mainnet-beta.solana.com` unless `RPC` is set. It prints a SHA-256 for each binary. The binaries this was built against:

| File | Bytes | SHA-256 |
|---|---|---|
| `jupiter/perps.so` | 2,586,336 | `3f3e98031af3e52cd970b7095d9d705c35029f676e4976bca996ca403bc55bd1` |
| `predict/pm_amm.so` | 1,513,032 | `cd12a8a7ec8a5b4e4654a17464b730086a31c864d5901ae5be43d63bb0b3a457` |
| `predict/token_metadata.so` | 707,448 | `99ee61a5159e15a359b01298b52c9f9f912eb19e47bdfe83987c16de52a4b1ff` |

If yours differ, the program has been upgraded since, and that is exactly the dependence described above. The binaries are not committed. The nine Jupiter account files and `manifest.txt` are, and the recorded results are against that snapshot, so the command leaves it alone. `ACCOUNTS=1 pnpm fixtures` fetches the accounts as they stand today instead; `git checkout programs/brake/tests/fixtures/jupiter` puts the snapshot back.

```sh
pnpm build:program
```

Runs `anchor build --ignore-keys` and copies the IDL into the SDK. The tests load `target/deploy/brake.so`, so this comes before them. A first build compiles the whole dependency tree and is slow; later ones take seconds.

```sh
pnpm test
```

Runs `cargo test`. Expect `28 passed`, `35 passed`, `31 passed` and `18 passed` for `accounting`, `jupiter`, `predict` and `review`. Once compiled, the four took about 15, 38, 33 and 21 seconds in the last recorded run.

```sh
pnpm test:replay
```

Prints 17 lines beginning `ok` and then `17 checks passed`. About 6 seconds.

```sh
pnpm validator
```

Leave it running. It builds the program and the price stub for the validator (slow the first time), writes the copy of Jupiter Perps that answers to a local keeper key, and stops with a message if the keeper key is not where it expects in `perps.so`. It prints a notice headed `Brake local chain. This is a copy for development, not mainnet.` that lists every stand-in, then the RPC address, `http://127.0.0.1:8799`.

```sh
pnpm keeper
```

In a second terminal, and leave it running. It prints `local keeper <key> on http://127.0.0.1:8799` and a control endpoint at `http://127.0.0.1:8787`. Every two seconds it publishes prices, fills or hands back pending requests, tries to liquidate every open position (Jupiter decides; a healthy one is refused) and calls `settle` when something changed. It reads mainnet prices and sends nothing there. It refuses to start against anything but a local RPC.

```sh
pnpm e2e
```

In a third terminal. Prints the run excerpted above, ending `SOL price follows mainnet again`. It waits on the keeper several times, so allow about a minute; any single wait gives up after 90 seconds. It moves the local SOL price down 5% and back.

```sh
pnpm dev
```

Serves the site at `http://localhost:5199`. With the validator and keeper running, the account page works against the local chain: make a burner key in the browser, take test SOL and USDC from the keeper's faucet, open a vault and trade. The replay page needs neither.

`pnpm local` talks to the running keeper: `status`, `price`, `price set <usd>`, `price shock <percent>`, `price live`, `faucet <wallet> [sol] [usdc]`, `markets`, `markets seed`, `markets resolve <market> <yes|no>`.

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

## Two measured facts

The site quotes two figures. Both come from 490 wallet histories pulled from the same public endpoint, over 180 days.

- **The median active trader paid $543 in fees and lost $472.** Method: per wallet, fees are summed over closed positions, and the result is cash returned less cash put in, so after every fee Jupiter charged. The two medians are taken separately, over 480 of the 490 wallets; they are not one wallet's figures. Before fees the median wallet was down $31.
- **Half of all liquidations are followed by a new position from the same wallet within the hour.** Method: for each liquidation, the time to that wallet's next open. It was 49.1% within the hour, 30.9% within ten minutes and 84.1% within 24 hours. The window holds 7,819 liquidated positions. This describes what happened. It makes no claim about cause.

What the sample is: wallets found through their trades, so weighted towards frequent traders. What it is not: the whole venue, which had about 429,000 distinct position owners at the time, or the average trader. Histories were capped at each wallet's latest 2,500 rows (6,000 for the first 150), so 114 heavy wallets cover less than the 180 days, and median coverage is 110 days.

## Repository layout

```
programs/brake/src/     the program (Anchor)
  state.rs              the books, the rules and reconcile
  instructions/         vault, rules, perp and bet handlers
  jupiter.rs, pmamm.rs  hand-written calls and account readers for the two venues
programs/brake/tests/   jupiter.rs, predict.rs and review.rs (LiteSVM against the binaries),
                        accounting.rs (random walks), common/ (harness), fixtures/
sdk/                    TypeScript client: instruction builders, account decoders,
                        the replay engine and its checks
keeper/                 the local stand-in keeper, its control endpoint and CLI, the e2e script
local/price-stub/       the program loaded at the oracle address on the local chain
scripts/                fixture fetchers and the local validator
app/                    the site: landing, account, replay (Vite, React)
```

## Program id

`7rEY6Lo5qDEVtcDjCErAMNgRSTBzVSy5j3Bs9Hc7Dz1A`, declared in `programs/brake/src/lib.rs`. Not deployed on mainnet or devnet. The local validator loads the build at this address.

It calls Jupiter Perps at `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` and the pm-AMM at `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`.

## Licence

MIT. See [LICENSE](LICENSE).
