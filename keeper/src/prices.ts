import { Connection, TransactionInstruction } from '@solana/web3.js'
import { ORACLE_PROGRAM_ID, SOL, USDC } from 'brake-sdk'
import { connection, sleep } from './env'

const MAINNET_RPC = process.env.MAINNET_RPC ?? 'https://api.mainnet-beta.solana.com'
const POLL_MS = 2_000
const FEED_PRICE = 168
const FEED_DECIMALS = 8
const FEEDS = [SOL.oracle, USDC.oracle]

// read only; nothing is ever sent to this endpoint
const mainnet = new Connection(MAINNET_RPC, {
  commitment: 'confirmed',
  disableRetryOnRateLimit: true,
  fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(4_000) }),
})

interface Quote {
  sol: bigint
  usdc: bigint
}

let live: Quote | null = null
let held: bigint | null = null
let following = true

async function read(from: Connection): Promise<Quote> {
  const [sol, usdc] = (await from.getMultipleAccountsInfo(FEEDS)).map((account) => {
    if (!account || !account.owner.equals(ORACLE_PROGRAM_ID)) throw new Error('price account missing')
    return account.data.readBigUInt64LE(FEED_PRICE)
  })
  return { sol, usdc }
}

/** Starts from whatever the local price accounts hold, then tracks mainnet in the background. */
export async function startPrices() {
  live = await read(connection)
  void follow()
}

async function follow() {
  for (;;) {
    try {
      live = await read(mainnet)
      if (!following) console.log('prices: following mainnet again')
      following = true
    } catch (e) {
      if (following) console.log(`prices: mainnet read failed (${(e as Error).message}); holding the last price`)
      following = false
    }
    await sleep(POLL_MS)
  }
}

function quote(): Quote {
  if (!live) throw new Error('prices not started')
  return { sol: held ?? live.sol, usdc: live.usdc }
}

const toUsd = (raw: bigint) => Number(raw) / 10 ** FEED_DECIMALS

export function priceStatus() {
  const { sol, usdc } = quote()
  return { sol: toUsd(sol), usdc: toUsd(usdc), mode: held === null ? (following ? 'live' : 'last known') : 'held' }
}

/** Pins SOL at a price until `followLive` is called. */
export function holdPrice(usd: number) {
  if (!(usd > 0)) throw new Error('price must be above zero')
  held = BigInt(Math.round(usd * 10 ** FEED_DECIMALS))
}

/** Moves SOL by a percentage of where it is now and pins it there. */
export function shockPrice(percent: number) {
  if (!(percent > -100)) throw new Error('a shock cannot take the price to zero or below')
  held = (quote().sol * BigInt(Math.round((100 + percent) * 1_000))) / 100_000n
}

export function followLive() {
  held = null
}

function write(feed: (typeof FEEDS)[number], price: bigint, publishTime: number): TransactionInstruction {
  const data = Buffer.alloc(16)
  data.writeBigUInt64LE(price, 0)
  data.writeBigInt64LE(BigInt(publishTime), 8)
  return new TransactionInstruction({
    programId: ORACLE_PROGRAM_ID,
    keys: [{ pubkey: feed, isSigner: false, isWritable: true }],
    data,
  })
}

/** Instructions that publish both prices on the local chain as of `now`. */
export function publish(now: number): TransactionInstruction[] {
  const { sol, usdc } = quote()
  return [write(SOL.oracle, sol, now), write(USDC.oracle, usdc, now)]
}
