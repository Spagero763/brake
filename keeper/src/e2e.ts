import { Keypair, PublicKey, type TransactionInstruction } from '@solana/web3.js'
import {
  LEVERAGE_ONE,
  SOL,
  betBuy,
  betSell,
  deposit,
  fetchMarket,
  fetchPrice,
  fetchVault,
  newCounter,
  openBets,
  openPerps,
  openVault,
  perpClose,
  perpOpen,
  positionAddress,
  readPosition,
  slippagePrice,
  vaultAddress,
  viewVault,
  type Market,
  type Vault,
} from 'brake-sdk'
import { keeper, type MarketSummary, type PriceStatus } from './client'
import { Refused, chainNow, connection, send, sleep } from './env'

const usdc = (n: number) => BigInt(Math.round(n * 1_000_000))
const usd = (n: bigint) => (Number(n) / 1_000_000).toFixed(2)

const WEEKLY_LIMIT = usdc(100)
const MAX_LEVERAGE = 50
const SLIPPAGE_BPS = 200
const BET_UNITS = 1_000_000

const owner = Keypair.generate()
const vaultKey = vaultAddress(owner.publicKey)

async function state(): Promise<Vault> {
  const vault = await fetchVault(connection, vaultKey)
  if (!vault) throw new Error('vault missing')
  return vault
}

async function show(step: string) {
  const vault = await state()
  const view = viewVault(vault, await chainNow())
  const balance = BigInt((await connection.getTokenAccountBalance(vault.token)).value.amount)
  const perps = openPerps(vault).map((p) => usd(p.cost))
  const bets = openBets(vault).map((b) => usd(b.cost))
  console.log(`\n${step}`)
  console.log(
    [
      `  vault: balance ${usd(balance)}`,
      `at risk ${usd(vault.atRisk)}`,
      `lost ${usd(view.lost)} of ${usd(view.rules.weeklyLoss)}`,
      `room ${usd(view.room)}`,
      view.locked ? `locked ${(view.lockSeconds / 3_600).toFixed(1)}h` : 'unlocked',
      `request ${vault.pending.kind}`,
      `perps [${perps.join(', ')}]`,
      `bets [${bets.join(', ')}]`,
    ].join(' | '),
  )
}

async function showPosition() {
  const position = await readPosition(connection, positionAddress((await state()).authority, SOL, 'long'))
  if (!position || position.sizeUsd === 0n) return console.log('  position: none')
  const liquidation = position.liquidationPrice === null ? '-' : usd(position.liquidationPrice)
  console.log(
    `  position: ${position.side} size ${usd(position.sizeUsd)} | collateral ${usd(position.collateralUsd)} | entry ${usd(position.entryPrice)} | liquidation ${liquidation}`,
  )
}

async function until(what: string, done: (vault: Vault) => boolean, seconds = 90): Promise<Vault> {
  for (let waited = 0; waited < seconds; waited++) {
    const vault = await state()
    if (done(vault)) return vault
    await sleep(1_000)
  }
  throw new Error(`gave up waiting for ${what}; is the keeper running?`)
}

async function refused(what: string, ixs: TransactionInstruction[], units?: number) {
  try {
    await send(ixs, owner, [], units)
  } catch (e) {
    if (e instanceof Refused) return console.log(`\n${what}: refused, ${e.reason}`)
    throw e
  }
  throw new Error(`${what}: should have been refused`)
}

async function openLong(sizeUsd: bigint, collateral: bigint): Promise<TransactionInstruction> {
  const { price } = await fetchPrice(connection, SOL.oracle)
  return perpOpen(await state(), owner.publicKey, {
    custody: SOL,
    side: 'long',
    sizeUsd,
    collateral,
    priceSlippage: slippagePrice(price, 'long', true, SLIPPAGE_BPS),
    counter: newCounter(),
  })
}

async function filled() {
  const vault = await until('the keeper to fill the request', (v) => v.pending.kind === 'none')
  if (openPerps(vault).length === 0) throw new Error('the request was handed back unfilled')
}

async function tradingMarket(): Promise<Market> {
  const horizon = (await chainNow()) + 3_600
  let listed = await keeper<MarketSummary[]>('GET', '/markets')
  if (!listed.some((m) => !m.resolved && m.end > horizon)) listed = await keeper<MarketSummary[]>('POST', '/markets', {})
  const pick = listed.find((m) => !m.resolved && m.end > horizon)!
  return (await fetchMarket(connection, new PublicKey(pick.address)))!
}

async function bet(market: Market, stake: bigint): Promise<TransactionInstruction> {
  const minOut = BigInt(Math.floor((Number(stake) / market.yesPrice) * 0.9))
  return betBuy(await state(), market, { yes: true, amount: stake, minOut })
}

async function main() {
  await keeper('POST', '/price', { live: true })
  await keeper('POST', '/faucet', { wallet: owner.publicKey.toBase58(), sol: 2, usdc: 500 })
  console.log(`owner ${owner.publicKey.toBase58()}`)
  console.log(`vault ${vaultKey.toBase58()}`)

  await send([openVault(owner.publicKey, { weeklyLoss: WEEKLY_LIMIT, maxLeverageBps: MAX_LEVERAGE * LEVERAGE_ONE })], owner)
  await show(`vault opened: may lose ${usd(WEEKLY_LIMIT)} USDC in any seven days, leverage up to ${MAX_LEVERAGE}x`)

  await send([deposit(await state(), owner.publicKey, usdc(300))], owner)
  await show('deposited 300 USDC')

  await refused('long with 150 USDC of collateral', [await openLong(usdc(600), usdc(150))])

  await send([await openLong(usdc(100), usdc(20))], owner)
  await show('long requested: $100 of SOL on 20 USDC')
  await filled()
  await show('keeper filled the long')
  await showPosition()

  const { price } = await fetchPrice(connection, SOL.oracle)
  const position = positionAddress((await state()).authority, SOL, 'long')
  const close = { position, priceSlippage: slippagePrice(price, 'long', false, SLIPPAGE_BPS), counter: newCounter() }
  await send([perpClose(await state(), owner.publicKey, close)], owner)
  await until('the keeper to close the long', (v) => v.pending.kind === 'none')
  await show('long closed; what the round trip cost is booked as lost')

  const market = await tradingMarket()
  await send([await bet(market, usdc(10))], owner, [], BET_UNITS)
  await show(`bet 10 USDC on YES: "${market.name}"`)

  await send([await openLong(usdc(500), usdc(15))], owner)
  await filled()
  await show('second long filled: $500 of SOL on 15 USDC')
  await showPosition()

  const shocked = await keeper<PriceStatus>('POST', '/price', { shock: -5 })
  console.log(`\nSOL price moved down 5% to $${shocked.sol.toFixed(2)}`)
  await until('the liquidation to reach the books', (v) => v.lockedUntil > 0)
  await show('long liquidated: its collateral is lost and the vault is locked')
  await showPosition()

  await refused('new long while locked', [await openLong(usdc(50), usdc(10))])
  await refused('new bet while locked', [await bet(market, usdc(5))], BET_UNITS)

  const held = openBets(await state()).find((b) => b.market.equals(market.address))!
  const current = (await fetchMarket(connection, market.address))!
  const minOut = BigInt(Math.floor(Number(held.yes) * current.yesPrice * 0.9))
  await send([betSell(await state(), current, { yes: true, amount: held.yes, minOut })], owner, [], BET_UNITS)
  await show('bet sold; getting out is never blocked by the lock')

  await keeper('POST', '/price', { live: true })
  console.log('\nSOL price follows mainnet again')
}

main().catch((e) => {
  console.error(e instanceof Refused ? `${e.reason}\n${e.logs.join('\n')}` : e)
  process.exit(1)
})
