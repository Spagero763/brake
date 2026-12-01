import { Keypair, PublicKey, type TransactionInstruction } from '@solana/web3.js'
import {
  BORNE_UNKNOWN,
  LEVERAGE_ONE,
  claimShare,
  deposit,
  fetchTrader,
  fetchVault,
  openVault,
  phoenixDeposit,
  phoenixOrder,
  phoenixRegister,
  phoenixSync,
  phoenixWithdraw,
  priceToTicks,
  setShare,
  setTrader,
  tokenAddress,
  traderAddress,
  vaultAddress,
  viewVault,
  withdraw,
  type PhoenixExchange,
  type PhoenixMarket,
  type Vault,
} from 'brake-sdk'
import { keeper, phoenixAccounts, type PhoenixStatus } from './client'
import { Refused, chainNow, connection, send } from './env'
import { liquidation, topUp } from './phoenix'

const usdc = (n: number) => BigInt(Math.round(n * 1_000_000))

/** To the nearest cent, in whole numbers so that two figures a unit apart never print a cent apart the wrong way. */
function usd(n: bigint): string {
  const cents = ((n < 0n ? -n : n) + 5_000n) / 10_000n
  return `${n < 0n ? '-' : ''}${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`
}

const WEEKLY_LIMIT = usdc(300)
const MAX_LEVERAGE = 10
const SHARE_BPS = 2_000
const ORDER_UNITS = 400_000

let exchange: PhoenixExchange
let market: PhoenixMarket

async function state(address: PublicKey): Promise<Vault> {
  const vault = await fetchVault(connection, address)
  if (!vault) throw new Error('vault missing')
  return vault
}

async function balance(account: PublicKey): Promise<bigint> {
  return BigInt((await connection.getTokenAccountBalance(account)).value.amount)
}

const sol = (lots: bigint) => (Number(lots) / 10 ** market.baseLotDecimals).toFixed(2)

async function show(step: string, address: PublicKey) {
  const vault = await state(address)
  const view = viewVault(vault, await chainNow())
  console.log(`\n${step}`)
  console.log(
    [
      `  vault: balance ${usd(await balance(vault.token))}`,
      `at risk ${usd(vault.atRisk)}`,
      `lost ${usd(view.lost)} of ${usd(view.rules.weeklyLoss)}`,
      `room ${usd(view.room)}`,
      view.locked ? `locked ${(view.lockSeconds / 3_600).toFixed(1)}h` : 'unlocked',
    ].join(' | '),
  )

  const trader = await fetchTrader(connection, traderAddress(vault.authority))
  if (!trader) return
  const position = trader.positions.find((p) => p.asset === market.asset)
  const entry = position ? Number(position.quote < 0n ? -position.quote : position.quote) / 1e6 / (Math.abs(Number(position.base)) / 10 ** market.baseLotDecimals) : 0
  const { borne } = vault.phoenix
  console.log(
    [
      `  phoenix: collateral ${usd(trader.collateral)}`,
      `book ${usd(vault.phoenix.book)}`,
      `counted at risk ${usd(vault.phoenix.reserved + vault.phoenix.held)}`,
      position ? `position ${sol(position.base)} SOL entered at ${entry.toFixed(2)}` : 'no position',
      trader.activated ? 'active' : 'frozen',
      ...(borne === BORNE_UNKNOWN ? ['written off'] : borne > 0n ? [`overdrawn by ${usd(borne)}`] : []),
    ].join(' | '),
  )
  if (vault.funded.shareBps > 0) {
    const { shareBps, banked, high, owed } = vault.funded
    console.log(`  second key: share ${shareBps / 100}% | brought home ${usd(banked)} | most so far ${usd(high)} | owed ${usd(owed)}`)
  }
}

async function refused(what: string, ixs: TransactionInstruction[], payer: Keypair, land = false) {
  try {
    await send(ixs, payer, [], ORDER_UNITS, !land)
  } catch (e) {
    if (e instanceof Refused) return console.log(`\n${what}: refused, ${e.reason}`)
    throw e
  }
  throw new Error(`${what}: should have been refused`)
}

function order(vault: Vault, who: PublicKey, side: 'buy' | 'sell', coins: number, limit: number, reduceOnly = false): TransactionInstruction {
  const baseLots = BigInt(Math.round(coins * 10 ** market.baseLotDecimals))
  const args = { market, sell: side === 'sell', baseLots, minBaseLots: baseLots, priceLimit: priceToTicks(market, limit), reduceOnly }
  return phoenixOrder(vault, who, args, exchange)
}

async function price(usdPrice: number) {
  const status = await keeper<PhoenixStatus>('POST', '/phoenix/price', { set: usdPrice })
  console.log(`\nSOL at Phoenix set to $${status.sol.toFixed(2)}: oracle, spline and the maker's orders`)
}

async function wallet(funds: number): Promise<Keypair> {
  const keypair = Keypair.generate()
  await keeper('POST', '/faucet', { wallet: keypair.publicKey.toBase58(), sol: 2, usdc: funds })
  return keypair
}

/** A vault with 1000 USDC in it and a Phoenix account, registered and still frozen. */
async function open(owner: Keypair): Promise<PublicKey> {
  const address = vaultAddress(owner.publicKey)
  await send([openVault(owner.publicKey, { weeklyLoss: WEEKLY_LIMIT, maxLeverageBps: MAX_LEVERAGE * LEVERAGE_ONE })], owner)
  await send([deposit(await state(address), owner.publicKey, usdc(1_000))], owner)
  await send([phoenixRegister(await state(address), exchange)], owner)
  return address
}

async function activate(address: PublicKey) {
  await keeper('POST', '/phoenix/activate', { vault: address.toBase58() })
}

async function ownAccount() {
  const owner = await wallet(1_000)
  const address = await open(owner)
  const me = owner.publicKey
  console.log(`owner ${me.toBase58()}`)
  console.log(`vault ${address.toBase58()}`)
  await show(`vault opened with 1000 USDC: may lose ${usd(WEEKLY_LIMIT)} in any seven days, leverage up to ${MAX_LEVERAGE}x; Phoenix account registered`, address)

  await refused('deposit of 100 to Phoenix before activation', [phoenixDeposit(await state(address), me, usdc(100), exchange)], owner)
  await activate(address)
  await show('account activated by the local stand-in for the key Phoenix holds', address)

  await refused('deposit of 301 to Phoenix', [phoenixDeposit(await state(address), me, usdc(301), exchange)], owner)
  await send([phoenixDeposit(await state(address), me, usdc(200), exchange)], owner)
  await show('deposited 200 to Phoenix: it counts against the limit from the moment it moves', address)

  await send([order(await state(address), me, 'buy', 10, 151)], owner, [], ORDER_UNITS)
  await show('bought 10 SOL, filled in the same transaction', address)

  // sent without a dry run, so the refusal is the chain's own and the fill it undoes was real
  const trader = traderAddress((await state(address)).authority)
  const before = (await connection.getAccountInfo(trader))!.data
  await refused('buy of 10 more SOL, which would be 15x, sent without a dry run', [order(await state(address), me, 'buy', 10, 151)], owner, true)
  const same = before.equals((await connection.getAccountInfo(trader))!.data)
  if (!same) throw new Error('the refused order left the Phoenix account changed')
  await show('the Phoenix account is byte for byte what it was', address)

  const held = await state(address)
  const entered = (await fetchTrader(connection, trader))!.positions.reduce((sum, p) => sum + (p.quote < 0n ? -p.quote : p.quote), 0n)
  const over = Number(entered) / Number(held.phoenix.book - usdc(60))
  await refused(`withdrawal of 60 from Phoenix, which would leave the 10 SOL at ${over.toFixed(1)}x`, [phoenixWithdraw(held, me, usdc(60), exchange)], owner)

  await send([order(await state(address), me, 'sell', 10, 149, true)], owner, [], ORDER_UNITS)
  await show('sold the 10 SOL with a reduce-only order', address)

  const back = (await state(address)).phoenix.book
  await send([phoenixWithdraw(await state(address), me, back, exchange)], owner)
  await show(`withdrew ${usd(back)} from Phoenix, which nothing refuses once the position is closed: what the round trip cost is booked as lost`, address)

  await send([phoenixDeposit(await state(address), me, usdc(100), exchange)], owner)
  await send([order(await state(address), me, 'buy', 6.5, 151)], owner, [], ORDER_UNITS)
  const gift = topUp(trader, usdc(100))
  await send([gift.instruction], gift.signer, [], ORDER_UNITS)
  await show('deposited 100 and bought 6.5 SOL; then one of the exchange\'s test traders moved 100 of its own collateral into the account, which anyone with a Phoenix account can do', address)

  await price(130)
  await send([order(await state(address), me, 'sell', 6.5, 129, true)], owner, [], ORDER_UNITS)
  await show('sold the 6.5 SOL: the loss is more than the vault had there. Its own money is booked as lost in full, and the rest, which the other collateral bore, is carried', address)

  await refused('buy of 1 SOL on what is left in the account', [order(await state(address), me, 'buy', 1, 131)], owner)
  await refused('deposit of 50 to Phoenix', [phoenixDeposit(await state(address), me, usdc(50), exchange)], owner)

  const others = (await fetchTrader(connection, trader))!.collateral
  await send([phoenixWithdraw(await state(address), me, others, exchange)], owner)
  await show(`withdrew the ${usd(others)} left: none of it is on the books, so it arrives as plain balance, and the emptied account starts afresh`, address)

  await price(150)
  await send([phoenixDeposit(await state(address), me, usdc(100), exchange)], owner)
  await send([order(await state(address), me, 'buy', 6.5, 151)], owner, [], ORDER_UNITS)
  await show('deposited 100 and bought 6.5 SOL', address)

  const stranger = await wallet(0)
  const all = (await fetchTrader(connection, trader))!.positions[0].base
  const part = (all * 4n) / 5n
  const liquidate = (lots: bigint, limit: number) => liquidation(stranger.publicKey, trader, lots, priceToTicks(market, limit))
  console.log(`\nstranger ${stranger.publicKey.toBase58()}: no account at Phoenix, no permission from it, no part in the vault`)
  await refused('stranger liquidates the position at $150', [liquidate(part, 140)], stranger)

  await price(137)
  await send([liquidate(part, 130)], stranger, [], 1_400_000)
  await show(`stranger liquidated ${sol(part)} of the ${sol(all)} SOL; the program was not called, so its books do not know yet`, address)

  const written = (await state(address)).phoenix.book
  await send([phoenixSync(await state(address))], stranger)
  await show(`stranger called phoenix_sync: the ${usd(written)} on the books is booked as lost, once; what is left stays counted at risk until it leaves, the account is marked written off, and the vault is locked`, address)

  await refused('deposit of 10 to Phoenix while locked', [phoenixDeposit(await state(address), me, usdc(10), exchange)], owner)
  await refused('buy of 1 SOL while locked', [order(await state(address), me, 'buy', 1, 138)], owner)
  console.log('  an order meets the lock first; after the lock, while the account is marked written off, the same buy meets PhoenixOverdrawn, the rule that refused the buy after the top-up')

  await send([order(await state(address), me, 'sell', Number(sol(all - part)), 136, true)], owner, [], ORDER_UNITS)
  await show(`sold the remaining ${sol(all - part)} SOL, which the lock never blocks: nothing more is booked, and less is counted at risk because less is left`, address)

  const left = (await fetchTrader(connection, trader))!.collateral
  await send([phoenixWithdraw(await state(address), me, left, exchange)], owner)
  await show(`withdrew the ${usd(left)} left in the written-off account: it is plain balance, not proceeds, and what was booked stays booked; seen empty, the account loses its written-off mark`, address)
}

async function fundedAccount() {
  const owner = await wallet(1_000)
  const second = await wallet(0)
  const address = await open(owner)
  const me = second.publicKey
  await activate(address)
  console.log(`\nfunded account: owner ${owner.publicKey.toBase58()}`)
  console.log(`second key ${me.toBase58()}`)

  await send([setTrader(await state(address), me)], owner)
  await send([phoenixDeposit(await state(address), owner.publicKey, usdc(200), exchange)], owner)
  await show('vault opened with 1000 USDC and the same rules; the owner named a second key and moved 200 of the vault\'s to Phoenix', address)
  await refused(`a ${SHARE_BPS / 100}% share for the second key while the vault has money in Phoenix`, [setShare(await state(address), SHARE_BPS)], owner)

  await send([phoenixWithdraw(await state(address), owner.publicKey, usdc(200), exchange)], owner)
  await send([setShare(await state(address), SHARE_BPS)], owner)
  await show(`owner brought the 200 home, and the share is accepted: the second key trades Phoenix for ${SHARE_BPS / 100}% of what it brings home, reckoned from nothing`, address)

  await price(150)
  await send([phoenixDeposit(await state(address), me, usdc(200), exchange)], second)
  await send([order(await state(address), me, 'buy', 10, 151)], second, [], ORDER_UNITS)
  await show('second key deposited 200 to Phoenix and bought 10 SOL', address)

  await price(160)
  await send([order(await state(address), me, 'sell', 10, 159, true)], second, [], ORDER_UNITS)
  await show('second key sold the 10 SOL: the gain is in Phoenix, and nothing is owed on it yet', address)

  const home = (await state(address)).phoenix.book
  await send([phoenixWithdraw(await state(address), me, home, exchange)], second)
  await show(`second key withdrew ${usd(home)} to the vault: its share of the gain is now owed`, address)

  const vault = await state(address)
  const mine = tokenAddress(me)
  await refused('second key withdraws 100 from the vault to itself', [withdraw({ ...vault, owner: me }, usdc(100), mine)], second)
  await refused('owner withdraws the whole balance', [withdraw(vault, await balance(vault.token))], owner)

  await send([claimShare(vault, me)], second)
  await show(`second key claimed its share: ${usd(await balance(mine))} USDC paid to its own account`, address)

  const rest = await balance(vault.token)
  await send([withdraw(await state(address), rest)], owner)
  await show(`owner withdrew the remaining ${usd(rest)}`, address)
}

async function main() {
  const status = await keeper<PhoenixStatus>('GET', '/phoenix')
  ;({ exchange, market } = phoenixAccounts(status))
  console.log('Phoenix on the local chain: the mainnet programs, an exchange built from the published test setup')
  await price(150)

  await ownAccount()
  await fundedAccount()

  await keeper('POST', '/phoenix/price', { mirror: true })
  console.log('\nSOL at Phoenix follows the local SOL price again')
}

main().catch((e) => {
  console.error(e instanceof Refused ? `${e.reason}\n${e.logs.join('\n')}` : e)
  process.exit(1)
})
