import { ComputeBudgetProgram, Connection, Keypair, SYSVAR_CLOCK_PUBKEY, TransactionMessage, VersionedTransaction, type TransactionError, type TransactionInstruction } from '@solana/web3.js'
import { PHOENIX_ID, PROGRAM_ID, programError } from 'brake-sdk'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RPC_URL = process.env.RPC_URL ?? 'http://127.0.0.1:8799'
export const KEEPER_PORT = Number(process.env.KEEPER_PORT ?? 8787)
export const KEEPER_URL = process.env.KEEPER_URL ?? `http://127.0.0.1:${KEEPER_PORT}`

// this service signs with a substituted keeper key and prints its own USDC; it has no business anywhere else
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(RPC_URL)) {
  throw new Error(`RPC_URL must point at the local validator, got ${RPC_URL}`)
}

export const connection = new Connection(RPC_URL, 'confirmed')
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const LOCAL = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.local')

/** A keypair kept under .local, made on first use. */
export function localKeypair(name: string): Keypair {
  const file = join(LOCAL, `${name}.json`)
  if (existsSync(file)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, 'utf8'))))
  const keypair = Keypair.generate()
  mkdirSync(LOCAL, { recursive: true })
  writeFileSync(file, JSON.stringify([...keypair.secretKey]), { mode: 0o600 })
  return keypair
}

const CLOCK_UNIX_TIMESTAMP = 32

/** The chain's own clock, which is what the programs compare against. */
export async function chainNow(): Promise<number> {
  const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY)
  if (!clock) throw new Error('clock sysvar missing')
  return Number(clock.data.readBigInt64LE(CLOCK_UNIX_TIMESTAMP))
}

/** A transaction a program turned down, with the program's own error where it gave one. */
export class Refused extends Error {
  constructor(
    readonly program: string | null,
    readonly code: number | null,
    readonly reason: string,
    readonly logs: string[],
  ) {
    super(reason)
  }
}

function refusal(error: TransactionError, logs: string[]): Refused {
  const failed = logs.map((line) => /^Program (\w+) failed/.exec(line)).filter(Boolean).pop()
  const program = failed ? failed[1] : null
  const detail = (error as { InstructionError?: [number, unknown] }).InstructionError?.[1]
  const code = typeof detail === 'object' && detail !== null && 'Custom' in detail ? Number(detail.Custom) : null
  const named = logs.map((line) => /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*)/.exec(line)).filter(Boolean).pop()

  const known = code !== null && program === PROGRAM_ID.toBase58() ? programError(code) : null
  // a refusal by Phoenix comes up through whichever program called it
  const byPhoenix = logs.some((line) => line.startsWith(`Program ${PHOENIX_ID.toBase58()} failed`))

  let reason = JSON.stringify(error)
  if (named) reason = `${named[1]} (${named[2]}): ${named[3].replace(/\.$/, '')}`
  else if (known) reason = `${known.name} (${code}): ${known.message}`
  else if (byPhoenix) {
    // Phoenix says why in its log, after the name of what was refused
    const said = logs.map((line) => /^Program log: (\w+): (.*)/.exec(line)).filter(Boolean).pop()
    reason = said ? `Phoenix ${said[1]} (${code}): ${said[2]}` : `Phoenix error ${code}`
  }
  return new Refused(program, code, reason, logs)
}

async function sign(ixs: TransactionInstruction[], payer: Keypair, signers: Keypair[], units: number) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs],
  }).compileToLegacyMessage()
  const tx = new VersionedTransaction(message)
  tx.sign([payer, ...signers.filter((s) => !s.publicKey.equals(payer.publicKey))])
  return { tx, lastValidBlockHeight }
}

/**
 * Sends and waits for confirmation. Throws `Refused` when a program turns the transaction down:
 * in a dry run first, or on the chain itself when `dryRun` is off.
 */
export async function send(ixs: TransactionInstruction[], payer: Keypair, signers: Keypair[] = [], units = 600_000, dryRun = true): Promise<string> {
  const { tx, lastValidBlockHeight } = await sign(ixs, payer, signers, units)
  if (dryRun) {
    const { value } = await connection.simulateTransaction(tx, { commitment: 'confirmed' })
    if (value.err) throw refusal(value.err, value.logs ?? [])
  }

  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true })
  for (;;) {
    await sleep(250)
    const status = (await connection.getSignatureStatuses([signature])).value[0]
    if (status?.err) {
      const landed = await connection.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })
      throw refusal(status.err, landed?.meta?.logMessages ?? [])
    }
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return signature
    if (!status && (await connection.getBlockHeight('confirmed')) > lastValidBlockHeight) {
      throw new Error(`transaction ${signature} expired`)
    }
  }
}

let queue: Promise<unknown> = Promise.resolve()

/** Runs pieces of work that sign with the same key one after another. */
export function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work)
  queue = run.catch(() => undefined)
  return run
}
