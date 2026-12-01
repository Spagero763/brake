import { TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from '@solana/web3.js'
import {
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_ID,
  PHOENIX_LOG_AUTHORITY,
  USDC_MINT,
  fetchTrader,
  phoenixSync,
  priceToTicks,
  tokenAddress,
  traderAddress,
  type PhoenixExchange,
  type PhoenixMarket,
  type Vault,
} from 'brake-sdk'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Refused, chainNow, connection, localKeypair, send } from './env'
import { priceStatus } from './prices'

// The local exchange is not a copy of mainnet's. The mainnet programs are loaded as they are and
// the exchange is built from nothing with the setup instructions Phoenix publishes for local
// testing, which is also how the program's tests build theirs. Every exchange authority, market,
// oracle and maker here is one of that file's deterministic test keys.

const SETUP_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'programs', 'brake', 'tests', 'fixtures', 'phoenix', 'localnet.json')

interface FileInstruction {
  name: string
  programId: string
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]
  dataBase64: string
}

interface FileTransaction {
  name: string
  instructions: FileInstruction[]
}

interface SetupFile {
  keypairBaseSeed: string
  addresses: {
    perpAssetMap: string
    withdrawQueue: string
    globalVault: string
    globalTraderIndex: string[]
    activeTraderBuffer: string[]
  }
  mints: { name: string; pubkey: string }[]
  signers: { seed: string; pubkey: string; initialLamports: number }[]
  markets: { symbol: string; orderbook: string; spline: string; baseLotDecimals: number; tickSizeInQuoteLotsPerBaseLot: number }[]
  actors: { name: string; seed: string; pubkey: string; traderAccount: string; fakeUsdcTokenAccount: string }[]
  setupTransactions: FileTransaction[]
  actionTemplates: FileTransaction[]
}

const file = JSON.parse(readFileSync(SETUP_FILE, 'utf8')) as SetupFile
const key = (text: string) => new PublicKey(text)
const mint = (name: string) => key(file.mints.find((m) => m.name === name)!.pubkey)

/** The accounts the SDK's Phoenix instructions are given for this exchange in place of mainnet's. */
export const LOCAL_EXCHANGE: PhoenixExchange = {
  collateralMint: mint('phoenixCollateral'),
  globalVault: key(file.addresses.globalVault),
  perpAssetMap: key(file.addresses.perpAssetMap),
  withdrawQueue: key(file.addresses.withdrawQueue),
  lists: [...file.addresses.globalTraderIndex, ...file.addresses.activeTraderBuffer].map(key),
}

// a market's asset number is its place in the file
const SOL_AT = file.markets.findIndex((m) => m.symbol === 'SOL')
const SOL = file.markets[SOL_AT]

export const LOCAL_SOL: PhoenixMarket = {
  asset: BigInt(SOL_AT),
  orderbook: key(SOL.orderbook),
  spline: key(SOL.spline),
  tickSize: BigInt(SOL.tickSizeInQuoteLotsPerBaseLot),
  baseLotDecimals: SOL.baseLotDecimals,
}

/** The file creates a mint of its own for Ember to wrap. The local USDC is named in its place. */
const renamed = new Map<string, PublicKey>([[mint('fakeUsdc').toBase58(), USDC_MINT]])
for (const actor of file.actors) renamed.set(actor.fakeUsdcTokenAccount, tokenAddress(key(actor.pubkey)))
const CREATES_THE_MINT = 'createFakeUsdcMint'
const UPDATES_PRICES = 'updateOraclePrices'

const signers = new Map<string, Keypair>()
const bySeed = new Map<string, Keypair>()
for (const { seed, pubkey } of file.signers) {
  const keypair = Keypair.fromSeed(createHash('sha256').update(`${file.keypairBaseSeed}-${seed}`).digest())
  if (keypair.publicKey.toBase58() !== pubkey) throw new Error(`the setup file's key ${seed} is not derived the way it says`)
  signers.set(pubkey, keypair)
  bySeed.set(seed, keypair)
}

/** The exchange's own authority, which is the file's payer key. */
const root = bySeed.get('payer')!.publicKey

const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false })
const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true })
const signs = (pubkey: PublicKey, isWritable = false): AccountMeta => ({ pubkey, isSigner: true, isWritable })

function u32(value: number): Buffer {
  const out = Buffer.alloc(4)
  out.writeUInt32LE(value)
  return out
}

function u64(value: bigint | number): Buffer {
  const out = Buffer.alloc(8)
  out.writeBigUInt64LE(BigInt(value))
  return out
}

const some = (value: bigint | number) => Buffer.concat([Buffer.from([1]), u64(value)])

/** Phoenix tags its instructions as Anchor does. */
function tag(name: string): Buffer {
  return createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

let keeper: Keypair
/** Stands in for the key Phoenix holds that co-signs the activation of every new account. */
let onboarder: Keypair

function decode(ix: FileInstruction): TransactionInstruction {
  const keys = ix.accounts.map((a) => ({ pubkey: renamed.get(a.pubkey) ?? key(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable }))
  const programId = key(ix.programId)
  // the file's payer prints the mint the file creates; the local USDC is printed by the keeper
  if (programId.equals(TOKEN_PROGRAM_ID) && keys[0].pubkey.equals(USDC_MINT)) keys[2].pubkey = keeper.publicKey
  return new TransactionInstruction({ programId, keys, data: Buffer.from(ix.dataBase64, 'base64') })
}

function transaction(name: string): FileTransaction {
  const found = [...file.setupTransactions, ...file.actionTemplates].find((t) => t.name === name)
  if (!found) throw new Error(`no transaction ${name} in the setup file`)
  return found
}

/** One instruction of the setup file, by the names it gives its transaction and instruction. */
function template(name: string, instruction: string, body?: Buffer): TransactionInstruction {
  const found = transaction(name).instructions.find((i) => i.name === instruction)
  if (!found) throw new Error(`no instruction ${name}:${instruction} in the setup file`)
  const ix = decode(found)
  if (body) ix.data = Buffer.concat([ix.data.subarray(0, 8), body])
  return ix
}

/**
 * Signed by whichever keys the instructions name. The exchange's authority pays when it signs, as
 * the file expects of it, and otherwise the first key named does.
 */
function sendAs(ixs: TransactionInstruction[]): Promise<string> {
  const named = new Map<string, Keypair>()
  for (const meta of ixs.flatMap((ix) => ix.keys).filter((k) => k.isSigner)) {
    const address = meta.pubkey.toBase58()
    const keypair = [keeper, onboarder].find((k) => k.publicKey.equals(meta.pubkey)) ?? signers.get(address)
    if (!keypair) throw new Error(`no key for ${address}`)
    named.set(address, keypair)
  }
  const all = [...named.values()]
  const payer = all.find((k) => k.publicKey.equals(root)) ?? all[0]
  return send(ixs, payer, all, 1_400_000)
}

function permission(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('permission'), root.toBuffer(), onboarder.publicKey.toBuffer()], PHOENIX_ID)[0]
}

const ONBOARDING = 1n << 4n

/** The exchange's authority gives the stand-in the permission Phoenix gives its own onboarding key. */
function grantOnboarding(): TransactionInstruction[] {
  const create = template('oracleSetPrices', 'createOraclePermission')
  create.keys[3].pubkey = permission()
  create.keys[5].pubkey = onboarder.publicKey
  const set = template('oracleSetPrices', 'setOraclePermission', Buffer.concat([u64(ONBOARDING), Buffer.from([0, 0])]))
  set.keys[2].pubkey = permission()
  set.keys[4].pubkey = onboarder.publicKey
  return [create, set]
}

/** Mainnet's setting: new accounts start frozen. Active and gated set, maintenance left as it is. */
function gate(): TransactionInstruction {
  const keys = [ro(PHOENIX_ID), ro(PHOENIX_LOG_AUTHORITY), rw(PHOENIX_GLOBAL_CONFIG), signs(root), rw(root)]
  return new TransactionInstruction({ programId: PHOENIX_ID, keys, data: Buffer.concat([tag('change_exchange_status'), Buffer.from([1, 1, 1, 1, 0])]) })
}

/** Mainnet's withdrawal settings: no cooldown after a deposit, and both of its fees at half a dollar. */
function withdrawTerms(): TransactionInstruction {
  return template('initializeExchange', 'setWithdrawCooldown', Buffer.concat([some(0), some(500_000), some(500_000)]))
}

async function exists(address: PublicKey): Promise<boolean> {
  return (await connection.getAccountInfo(address)) !== null
}

async function build() {
  console.log('phoenix: building the local exchange from the published test setup')
  const funded = file.signers.filter((s) => s.initialLamports > 0)
  await send(
    [
      ...funded.map((s) => SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: key(s.pubkey), lamports: s.initialLamports })),
      SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: onboarder.publicKey, lamports: 1_000_000_000 }),
    ],
    keeper,
  )
  // an instruction at a time, as the file's authors send them
  for (const { name, instructions } of file.setupTransactions) {
    if (name === CREATES_THE_MINT) continue
    for (const ix of instructions) {
      // the file stamps its first prices years ahead; the local oracle keeps the chain's time
      const sent = ix.name === UPDATES_PRICES ? oracle(await nextStamp(), phoenixPrice()) : decode(ix)
      await sendAs([sent]).catch((e) => {
        throw new Error(`phoenix setup ${name}:${ix.name} failed: ${(e as Error).message}`)
      })
    }
  }
  await sendAs([gate(), withdrawTerms()])
  await sendAs(grantOnboarding())
}

/**
 * Builds the exchange on a chain that has none, and starts its prices. A keeper restarted on a
 * running chain finds the exchange as it left it.
 */
export async function startPhoenix(payer: Keypair) {
  keeper = payer
  onboarder = localKeypair('onboarder')
  const program = await connection.getAccountInfo(PHOENIX_ID)
  if (!program?.executable) throw new Error('Phoenix is not on this chain; restart it with pnpm validator')

  // the permission is the last thing built
  if (!(await exists(permission()))) {
    if (await exists(PHOENIX_GLOBAL_CONFIG)) throw new Error('the local exchange is half built; restart the chain with pnpm validator')
    await build()
  }
  await refresh(true)
  console.log(`phoenix: local exchange ready, SOL at $${phoenixPrice().toFixed(3)}`)
}

let held: number | null = null
/** Percent the perp price is published above spot. Funding is charged on the gap. */
let premium = 0
/** The price the spline and the maker's orders were last set around. */
let quotedAt = 0
let spread = 0.1
let lots = 4_000n

/** SOL at Phoenix: pinned, or wherever the local SOL price is. */
export function phoenixPrice(): number {
  return held ?? priceStatus().sol
}

export function phoenixStatus() {
  return {
    sol: phoenixPrice(),
    mode: held === null ? 'mirror' : 'held',
    premium,
    spread,
    lots: Number(lots),
    onboarder: onboarder.publicKey.toBase58(),
    collateralMint: LOCAL_EXCHANGE.collateralMint.toBase58(),
    globalVault: LOCAL_EXCHANGE.globalVault.toBase58(),
    perpAssetMap: LOCAL_EXCHANGE.perpAssetMap.toBase58(),
    withdrawQueue: LOCAL_EXCHANGE.withdrawQueue.toBase58(),
    lists: LOCAL_EXCHANGE.lists.map((l) => l.toBase58()),
    market: {
      symbol: 'SOL',
      asset: Number(LOCAL_SOL.asset),
      orderbook: LOCAL_SOL.orderbook.toBase58(),
      spline: LOCAL_SOL.spline.toBase58(),
      tickSize: Number(LOCAL_SOL.tickSize),
      baseLotDecimals: LOCAL_SOL.baseLotDecimals,
    },
  }
}

export function holdPhoenixPrice(usd: number) {
  if (!(usd > 0)) throw new Error('price must be above zero')
  held = usd
}

export function shockPhoenixPrice(percent: number) {
  if (!(percent > -100)) throw new Error('a shock cannot take the price to zero or below')
  held = (phoenixPrice() * (100 + percent)) / 100
}

export function mirrorPhoenixPrice() {
  held = null
}

export function setPremium(percent: number) {
  if (!(Math.abs(percent) <= 10)) throw new Error('premium must be within ten percent either way')
  premium = percent
}

/** The maker's resting orders: two levels a side, `lots` hundredths of a SOL at the nearer one. */
export function setQuotes(dollars: number, baseLots: number) {
  if (!(dollars > 0)) throw new Error('spread must be above zero')
  if (!(baseLots >= 0)) throw new Error('lots cannot be negative')
  spread = dollars
  lots = BigInt(Math.round(baseLots))
  quotedAt = 0
}

let stamp = 0

/** Prices are stamped with the chain's time. Phoenix refuses one stamped earlier than the last it took. */
async function nextStamp(): Promise<number> {
  stamp = Math.max(stamp + 1, await chainNow())
  return stamp
}

/** Spot and perp prices for the file's three markets. Funding is charged on the gap between SOL's two. */
function oracle(timestamp: number, usd: number, perp = usd): TransactionInstruction {
  const atoms = (price: number) => BigInt(Math.round(price * 1_000))
  const parts = [u64(timestamp), u32(3)]
  for (const [symbol, mark, spot] of [['BTC', 100_000, 100_000], ['ETH', 3_500, 3_500], ['SOL', perp, usd]] as const) {
    const name = Buffer.alloc(16)
    name.write(symbol)
    // the perp price is optional, and both are in thousandths of a dollar
    parts.push(name, Buffer.from([1]), u64(atoms(mark)), Buffer.from([3]), u64(atoms(spot)), Buffer.from([3]))
  }
  parts.push(Buffer.from([0]))
  return template('oracleSetPrices', UPDATES_PRICES, Buffer.concat(parts))
}

function quotes(usd: number): TransactionInstruction[] {
  const level = (price: number, size: bigint) => Buffer.concat([u64(priceToTicks(LOCAL_SOL, price)), u64(size), Buffer.from([0])])
  const side = (sign: number) => (lots === 0n ? [u32(0)] : [u32(2), level(usd + sign * spread, lots), level(usd + sign * spread * 5, (lots * 5n) / 4n)])
  const body = Buffer.concat([...side(-1), ...side(1), Buffer.from([0, 0])])
  // no slot named, regions refreshed
  const spline = template('splineUpdatePrices', 'updateSOLSplinePrice', Buffer.concat([u64(priceToTicks(LOCAL_SOL, usd)), Buffer.from([0, 1])]))
  return [spline, template('orderbookCancelLevels', 'cancelSOLMakerLevels'), template('orderbookPlaceLevels', 'placeSOLMakerLevels', body)]
}

/** A move smaller than this leaves the maker's orders where they are. */
const REQUOTE = 0.0005

/** Publishes the oracle price, and moves the spline and the maker's orders when the price has. */
export async function refresh(force = false) {
  const usd = phoenixPrice()
  const ixs = [oracle(await nextStamp(), usd, usd * (1 + premium / 100))]
  if (force || quotedAt === 0 || Math.abs(usd - quotedAt) / quotedAt > REQUOTE) ixs.push(...quotes(usd))
  await sendAs(ixs)
  if (ixs.length > 1) quotedAt = usd
}

/** The activation instruction mainnet's onboarding key sends, signed here by the stand-in. */
export async function activate(vault: Vault): Promise<string> {
  const ix = template('seedTaker0Collateral', 'enableTaker0TraderCapabilities')
  ix.keys[3].pubkey = onboarder.publicKey
  ix.keys[4].pubkey = permission()
  ix.keys[5].pubkey = traderAddress(vault.authority)
  return sendAs([ix])
}

/**
 * `liquidate_via_market_order` on a trader account, laid out as in a mainnet liquidation. Phoenix
 * takes it from any signer, with no account or permission of its own.
 */
export function liquidation(liquidator: PublicKey, trader: PublicKey, baseLots: bigint, priceLimit: bigint): TransactionInstruction {
  const data = Buffer.concat([
    tag('liquidate_via_market_order'),
    LOCAL_EXCHANGE.collateralMint.toBuffer(),
    u64(baseLots),
    u64(priceLimit),
    Buffer.from([0]),
    u64(50),
  ])
  const keys = [
    ro(PHOENIX_ID),
    ro(PHOENIX_LOG_AUTHORITY),
    rw(PHOENIX_GLOBAL_CONFIG),
    signs(liquidator, true),
    rw(trader),
    rw(trader),
    rw(LOCAL_EXCHANGE.perpAssetMap),
    ...LOCAL_EXCHANGE.lists.map(rw),
    rw(LOCAL_SOL.orderbook),
    rw(LOCAL_SOL.spline),
  ]
  return new TransactionInstruction({ programId: PHOENIX_ID, keys, data })
}

/**
 * The whole SOL position of a vault, at up to a tenth through the price. Phoenix refuses while
 * the account is healthy, and also once it is worth less than nothing: a price that jumps
 * straight past that point leaves nothing this instruction can do.
 */
export async function liquidate(vault: Vault): Promise<{ liquidated: boolean; reason?: string }> {
  const trader = traderAddress(vault.authority)
  const position = (await fetchTrader(connection, trader))?.positions.find((p) => p.asset === LOCAL_SOL.asset)
  if (!position) return { liquidated: false, reason: 'no SOL position' }
  const long = position.base > 0n
  const limit = priceToTicks(LOCAL_SOL, phoenixPrice() * (long ? 0.9 : 1.1))
  try {
    await send([liquidation(keeper.publicKey, trader, long ? position.base : -position.base, limit)], keeper, [], 1_400_000)
    return { liquidated: true }
  } catch (e) {
    if (e instanceof Refused && e.program === PHOENIX_ID.toBase58()) return { liquidated: false, reason: e.reason }
    throw e
  }
}

/**
 * One of the file's traders moving collateral of its own into another trader account, and the
 * key that signs for it. Phoenix lets any account holder do this to any account.
 */
export function topUp(trader: PublicKey, amount: bigint): { instruction: TransactionInstruction; signer: Keypair } {
  const actor = file.actors.find((a) => a.name === 'taker0')!
  const keys = [
    ro(PHOENIX_ID),
    ro(PHOENIX_LOG_AUTHORITY),
    ro(PHOENIX_GLOBAL_CONFIG),
    signs(key(actor.pubkey)),
    rw(key(actor.traderAccount)),
    rw(trader),
    ro(LOCAL_EXCHANGE.perpAssetMap),
    ...LOCAL_EXCHANGE.lists.map(rw),
  ]
  const instruction = new TransactionInstruction({ programId: PHOENIX_ID, keys, data: Buffer.concat([tag('transfer_collateral'), u64(amount)]) })
  return { instruction, signer: signers.get(actor.pubkey)! }
}

/**
 * Phoenix settles an account's funding whenever the account is touched. A top-up of a millionth
 * of a dollar is a touch anyone can make.
 */
export function settleFunding(vault: Vault): Promise<string> {
  return sendAs([topUp(traderAddress(vault.authority), 1n).instruction])
}

export function sync(vault: Vault): Promise<string> {
  return send([phoenixSync(vault)], keeper)
}
