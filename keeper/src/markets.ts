import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction } from '@solana/spl-token'
import { LAMPORTS_PER_SOL, PublicKey, SYSVAR_RENT_PUBKEY, SystemProgram, TransactionInstruction, type AccountMeta, type Keypair } from '@solana/web3.js'
import { DAY, MARKET_TREASURY, PMAMM_ID, USDC_MINT, fetchMarket, fetchMarkets, liquidityAddress, marketAddress, marketPoolAddress, noMintAddress, tokenAddress, yesMintAddress, type Market } from 'brake-sdk'
import { chainNow, connection, send } from './env'

const METADATA_ID = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')

const INITIALIZE_MARKET = [35, 35, 189, 193, 155, 48, 170, 203]
const DEPOSIT_LIQUIDITY = [245, 99, 59, 25, 151, 71, 233, 249]
const RESOLVE_MARKET = [155, 23, 80, 173, 46, 74, 23, 239]

/** What the maker puts into the pool of every market. */
const POOL_DEPTH = 1_000_000_000n

/** Creating and seeding a market cost far more than the default budget. */
const MARKET_UNITS = 1_000_000

/** The market program refuses anything shorter. */
const MIN_LIFETIME = 300

const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false })
const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true })

function u64(value: bigint): Buffer {
  const out = Buffer.alloc(8)
  out.writeBigUInt64LE(value)
  return out
}

function metadataAddress(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('metadata'), METADATA_ID.toBuffer(), mint.toBuffer()], METADATA_ID)[0]
}

async function nextId(): Promise<bigint> {
  const ids = (await fetchMarkets(connection)).map((m) => m.id)
  return ids.reduce((max, id) => (id > max ? id : max), 0n) + 1n
}

/** A fresh USDC market made and seeded by `maker`, with YES starting at `priceBps`. */
export async function createMarket(keeper: Keypair, maker: Keypair, name: string, lifetime: number, priceBps: number): Promise<Market> {
  if (lifetime <= MIN_LIFETIME) throw new Error(`a market must run for more than ${MIN_LIFETIME} seconds`)
  if (Buffer.byteLength(name) > 64) throw new Error('market name is longer than 64 bytes')

  if ((await connection.getBalance(maker.publicKey)) < LAMPORTS_PER_SOL) {
    const top = SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: maker.publicKey, lamports: 5 * LAMPORTS_PER_SOL })
    await send([top], keeper)
  }

  const id = await nextId()
  const end = (await chainNow()) + lifetime
  const address = marketAddress(id)
  const yesMint = yesMintAddress(address)
  const noMint = noMintAddress(address)
  const pool = marketPoolAddress(address)

  const text = Buffer.from(name)
  const length = Buffer.alloc(4)
  length.writeUInt32LE(text.length)
  const ending = Buffer.alloc(8)
  ending.writeBigInt64LE(BigInt(end))
  const price = Buffer.alloc(2)
  price.writeUInt16LE(priceBps)
  const create = new TransactionInstruction({
    programId: PMAMM_ID,
    keys: [
      { pubkey: maker.publicKey, isSigner: true, isWritable: true },
      rw(address),
      ro(USDC_MINT),
      rw(yesMint),
      rw(noMint),
      rw(pool),
      rw(metadataAddress(yesMint)),
      rw(metadataAddress(noMint)),
      ro(METADATA_ID),
      ro(SystemProgram.programId),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSVAR_RENT_PUBKEY),
    ],
    data: Buffer.concat([Buffer.from(INITIALIZE_MARKET), u64(id), ending, length, text, price]),
  })
  await send([create], maker, [], MARKET_UNITS)

  const makerToken = tokenAddress(maker.publicKey)
  const seed = new TransactionInstruction({
    programId: PMAMM_ID,
    keys: [
      { pubkey: maker.publicKey, isSigner: true, isWritable: true },
      rw(address),
      ro(USDC_MINT),
      rw(pool),
      rw(makerToken),
      rw(liquidityAddress(address, maker.publicKey)),
      ro(SystemProgram.programId),
      ro(TOKEN_PROGRAM_ID),
    ],
    data: Buffer.concat([Buffer.from(DEPOSIT_LIQUIDITY), u64(POOL_DEPTH)]),
  })
  // every trade pays into the treasury's and the maker's accounts, so nobody can trade until both exist
  const fund = [
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, tokenAddress(MARKET_TREASURY), MARKET_TREASURY, USDC_MINT),
    createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, makerToken, maker.publicKey, USDC_MINT),
    createMintToInstruction(USDC_MINT, makerToken, keeper.publicKey, POOL_DEPTH),
  ]
  await send([...fund, seed], keeper, [maker], MARKET_UNITS)

  const market = await fetchMarket(connection, address)
  if (!market) throw new Error('market was not created')
  return market
}

/** Three markets on the price of SOL: one short enough to resolve during a session, two that keep trading. */
export async function seedMarkets(keeper: Keypair, maker: Keypair, sol: number): Promise<Market[]> {
  const plans = [
    { name: `SOL above $${Math.round(sol)} in ten minutes`, lifetime: 600, priceBps: 5_000 },
    { name: `SOL above $${Math.ceil(sol * 1.05)} by this time tomorrow`, lifetime: DAY, priceBps: 3_000 },
    { name: `SOL below $${Math.floor(sol * 0.85)} within a week`, lifetime: 7 * DAY, priceBps: 2_000 },
  ]
  const made: Market[] = []
  for (const plan of plans) made.push(await createMarket(keeper, maker, plan.name, plan.lifetime, plan.priceBps))
  return made
}

/** The maker names the outcome. The market program only allows it once trading has ended. */
export async function resolveMarket(maker: Keypair, address: PublicKey, yes: boolean): Promise<Market> {
  const market = await fetchMarket(connection, address)
  if (!market) throw new Error(`${address.toBase58()} is not a market`)
  if (market.resolved) throw new Error('market is already resolved')
  if (!market.authority.equals(maker.publicKey)) throw new Error('market was made by another key')
  const left = market.end - (await chainNow())
  if (left > 0) throw new Error(`market trades for another ${left} seconds`)

  const resolve = new TransactionInstruction({
    programId: PMAMM_ID,
    keys: [{ pubkey: maker.publicKey, isSigner: true, isWritable: false }, rw(address)],
    data: Buffer.from([...RESOLVE_MARKET, yes ? 0 : 1]),
  })
  await send([resolve], maker)
  return (await fetchMarket(connection, address))!
}
