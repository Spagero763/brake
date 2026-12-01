import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction } from '@solana/spl-token'
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram } from '@solana/web3.js'
import { JUPITER_ID, REQUEST_LIFETIME, USDC_MINT, decodePosition, fetchMarkets, fetchVault, fetchVaults, locatePosition, openPerps, settle, tokenAddress, type Market, type Vault } from 'brake-sdk'
import type { MarketSummary } from './client'
import { KEEPER_PORT, RPC_URL, Refused, chainNow, connection, exclusive, localKeypair, send, sleep } from './env'
import { createMarket, resolveMarket, seedMarkets } from './markets'
import { PRICE_TOO_EARLY, REQUEST_TOO_RECENT, closeRequest, decrease, increase, liquidate } from './perps'
import * as phoenix from './phoenix'
import { followLive, holdPrice, priceStatus, publish, shockPrice, startPrices } from './prices'
import { serve, type Body } from './server'

const INTERVAL = Number(process.env.INTERVAL_MS ?? 2_000)

/** Jupiter fills a request no sooner than a second after it was made. */
const FILL_DELAY = 2

const keeper = localKeypair('keeper')
const maker = localKeypair('maker')

const tag = (vault: Vault) => `vault ${vault.address.toBase58().slice(0, 6)}`

/** Fills the request the vault is waiting on, or hands it back. True once the request is gone. */
async function serveRequest(vault: Vault, now: number): Promise<boolean> {
  const { pending } = vault
  const position = vault.perps[pending.slot].position
  const located = locatePosition(vault.authority, position)
  if (!located) throw new Error(`position ${position.toBase58()} is in a market this keeper does not serve`)

  const opening = pending.kind === 'open'
  const close = closeRequest(keeper.publicKey, vault, located, position, pending.request, opening)
  if (now - pending.requestedAt > REQUEST_LIFETIME) {
    await send([close], keeper)
    console.log(`${tag(vault)}: ${pending.kind} request expired, handed back`)
    return true
  }

  const execute = (opening ? increase : decrease)(keeper.publicKey, vault, located, position, pending.request)
  try {
    await send([...publish(now), execute, close], keeper)
    console.log(`${tag(vault)}: ${located.side} ${opening ? 'opened' : 'closed'}`)
    return true
  } catch (e) {
    if (!(e instanceof Refused) || e.program !== JUPITER_ID.toBase58()) throw e
    if (e.code === REQUEST_TOO_RECENT || e.code === PRICE_TOO_EARLY) return false
    await send([close], keeper)
    console.log(`${tag(vault)}: Jupiter refused the ${pending.kind} request (${e.reason}), handed back`)
    return true
  }
}

/** Jupiter decides whether the position can be liquidated; a healthy one is refused. */
async function tryLiquidate(vault: Vault, position: PublicKey, now: number): Promise<boolean> {
  const located = locatePosition(vault.authority, position)
  if (!located) return false
  try {
    await send([...publish(now), liquidate(keeper.publicKey, located, position)], keeper)
    console.log(`${tag(vault)}: ${located.side} liquidated`)
    return true
  } catch (e) {
    if (e instanceof Refused && e.program === JUPITER_ID.toBase58()) return false
    throw e
  }
}

async function look(vault: Vault, now: number) {
  const { pending } = vault
  const perps = openPerps(vault)
  const waiting = pending.kind !== 'none'
  const accounts = await connection.getMultipleAccountsInfo([...perps.map((p) => p.position), ...(waiting ? [pending.request] : [])])
  const request = waiting ? accounts[perps.length] : null
  const requestLive = Boolean(request?.owner.equals(JUPITER_ID) && request.data.length > 0)

  let changed = waiting && !requestLive
  let served = false
  if (requestLive && now - pending.requestedAt >= FILL_DELAY) {
    served = await serveRequest(vault, now)
    changed ||= served
  }

  for (const [i, perp] of perps.entries()) {
    const requested = waiting && perp.slot === pending.slot
    if (requested && served) continue
    const account = accounts[i]
    const size = account?.owner.equals(JUPITER_ID) ? decodePosition(perp.position, account.data).sizeUsd : 0n
    if (size > 0n) changed = (await tryLiquidate(vault, perp.position, now)) || changed
    // gone with no request of the vault's behind it: liquidated, and not yet on the books
    else if (!requested) changed = true
  }

  if (changed) {
    await send([settle(vault)], keeper)
    console.log(`${tag(vault)}: settled`)
  }
}

async function tick() {
  const now = await chainNow()
  await send(publish(now), keeper)
  await phoenix.refresh().catch((e) => console.log(`phoenix prices: ${(e as Error).message}`))
  for (const vault of await fetchVaults(connection)) {
    try {
      await look(vault, now)
    } catch (e) {
      console.log(`${tag(vault)}: ${(e as Error).message}`)
    }
  }
}

async function fund(wallet: PublicKey, sol: number, usdc: number) {
  const account = tokenAddress(wallet)
  const ixs = [
    SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: wallet, lamports: Math.round(sol * LAMPORTS_PER_SOL) }),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, account, wallet, USDC_MINT),
    createMintToInstruction(USDC_MINT, account, keeper.publicKey, BigInt(Math.round(usdc * 1_000_000))),
  ]
  await send(ixs, keeper)
  return { wallet: wallet.toBase58(), sol, usdc }
}

function summary(market: Market): MarketSummary {
  return {
    address: market.address.toBase58(),
    name: market.name,
    end: market.end,
    yesPrice: market.yesPrice,
    resolved: market.resolved,
    winner: market.winner,
  }
}

function number(body: Body, field: string, fallback?: number): number {
  const value = body[field] ?? fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${field} must be a number`)
  return value
}

function address(body: Body, field: string): PublicKey {
  if (typeof body[field] !== 'string') throw new Error(`${field} must be an address`)
  return new PublicKey(body[field])
}

async function vaultOf(body: Body): Promise<Vault> {
  const vault = await fetchVault(connection, address(body, 'vault'))
  if (!vault) throw new Error('no such vault')
  if (vault.phoenix.trader.equals(PublicKey.default)) throw new Error('the vault has no Phoenix account')
  return vault
}

const routes = {
  'GET /status': async () => ({
    rpc: RPC_URL,
    keeper: keeper.publicKey.toBase58(),
    maker: maker.publicKey.toBase58(),
    price: priceStatus(),
    vaults: (await fetchVaults(connection)).length,
  }),

  // the new price is on chain before this answers
  'POST /price': (body: Body) =>
    exclusive(async () => {
      if ('set' in body) holdPrice(number(body, 'set'))
      else if ('shock' in body) shockPrice(number(body, 'shock'))
      else if (body.live === true) followLive()
      else throw new Error('expected set, shock or live')
      await send(publish(await chainNow()), keeper)
      return priceStatus()
    }),

  'POST /faucet': (body: Body) => exclusive(() => fund(address(body, 'wallet'), number(body, 'sol', 2), number(body, 'usdc', 1_000))),

  'GET /markets': async () => (await fetchMarkets(connection)).map(summary),

  'POST /markets': (body: Body) =>
    exclusive(async () => {
      if (typeof body.name !== 'string') return (await seedMarkets(keeper, maker, priceStatus().sol)).map(summary)
      const market = await createMarket(keeper, maker, body.name, number(body, 'lifetime'), number(body, 'priceBps', 5_000))
      return [summary(market)]
    }),

  'POST /markets/resolve': (body: Body) =>
    exclusive(async () => {
      if (body.winner !== 'yes' && body.winner !== 'no') throw new Error('winner must be yes or no')
      return summary(await resolveMarket(maker, address(body, 'market'), body.winner === 'yes'))
    }),

  'GET /phoenix': async () => phoenix.phoenixStatus(),

  // oracle, spline and the maker's orders are on chain at the new price before this answers
  'POST /phoenix/price': (body: Body) =>
    exclusive(async () => {
      if ('set' in body) phoenix.holdPhoenixPrice(number(body, 'set'))
      else if ('shock' in body) phoenix.shockPhoenixPrice(number(body, 'shock'))
      else if (body.mirror === true) phoenix.mirrorPhoenixPrice()
      else if (!('premium' in body)) throw new Error('expected set, shock, mirror or premium')
      if ('premium' in body) phoenix.setPremium(number(body, 'premium'))
      await phoenix.refresh(true)
      return phoenix.phoenixStatus()
    }),

  'POST /phoenix/quotes': (body: Body) =>
    exclusive(async () => {
      phoenix.setQuotes(number(body, 'spread', 0.1), number(body, 'lots', 4_000))
      await phoenix.refresh(true)
      return phoenix.phoenixStatus()
    }),

  'POST /phoenix/activate': (body: Body) => exclusive(async () => ({ signature: await phoenix.activate(await vaultOf(body)) })),

  // sent by the keeper's key, which has no account at Phoenix and no permission from it
  'POST /phoenix/liquidate': (body: Body) => exclusive(async () => ({ ...(await phoenix.liquidate(await vaultOf(body))), by: keeper.publicKey.toBase58() })),

  'POST /phoenix/funding': (body: Body) => exclusive(async () => ({ signature: await phoenix.settleFunding(await vaultOf(body)) })),

  'POST /phoenix/sync': (body: Body) => exclusive(async () => ({ signature: await phoenix.sync(await vaultOf(body)) })),
}

async function main() {
  if ((await connection.getBalance(keeper.publicKey)) === 0) {
    throw new Error(`${keeper.publicKey.toBase58()} holds nothing on ${RPC_URL}; start the chain with pnpm validator first`)
  }
  await startPrices()
  await phoenix.startPhoenix(keeper)
  serve(KEEPER_PORT, routes)
  console.log(`local keeper ${keeper.publicKey.toBase58()} on ${RPC_URL}`)
  console.log('stands in for Jupiter keepers on a local copy; prices follow mainnet and are written by hand')
  console.log('stands in for the oracle, the maker and the onboarding key of a Phoenix exchange built from its test setup')
  console.log(`control endpoint http://127.0.0.1:${KEEPER_PORT}`)

  for (;;) {
    await exclusive(tick).catch((e) => console.log(`tick failed: ${(e as Error).message}`))
    await sleep(INTERVAL)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
