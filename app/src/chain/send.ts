import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction, type Connection, type PublicKey, type TransactionError, type TransactionInstruction } from '@solana/web3.js'
import { JUPITER_ID, PHOENIX_ID, PMAMM_ID, PROGRAM_ID, programError } from 'brake-sdk'

export interface Signer {
  publicKey: PublicKey
  sign(tx: VersionedTransaction): Promise<VersionedTransaction>
}

const PROGRAM_NAMES: Record<string, string> = {
  [PROGRAM_ID.toBase58()]: 'Brake',
  [JUPITER_ID.toBase58()]: 'Jupiter Perps',
  [PMAMM_ID.toBase58()]: 'pm-AMM',
}

/** A transaction a program turned down, in the program's own words. */
export class Refused extends Error {
  readonly by: string
  readonly name: string
  readonly code: number | null

  constructor(by: string, name: string, code: number | null, message: string) {
    super(message)
    this.by = by
    this.name = name
    this.code = code
  }
}

function refusal(error: TransactionError, logs: string[]): Refused {
  const failed = logs.map((line) => /^Program (\w+) failed/.exec(line)).filter(Boolean).pop()
  const program = failed ? failed[1] : null
  const by = (program && PROGRAM_NAMES[program]) ?? 'The chain'
  const detail = (error as { InstructionError?: [number, unknown] }).InstructionError?.[1]
  const code = typeof detail === 'object' && detail !== null && 'Custom' in detail ? Number(detail.Custom) : null

  const named = logs.map((line) => /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*)/.exec(line)).filter(Boolean).pop()
  if (named) return new Refused(by, named[1], Number(named[2]), named[3].replace(/\.$/, ''))

  const known = code !== null && program === PROGRAM_ID.toBase58() ? programError(code) : null
  if (known) return new Refused(by, known.name, code, known.message)

  // a refusal by Phoenix comes up through the program that called it, and Phoenix says why in its own log
  if (logs.some((line) => line.startsWith(`Program ${PHOENIX_ID.toBase58()} failed`))) {
    const said = logs.map((line) => /^Program log: (\w+): (.*)/.exec(line)).filter(Boolean).pop()
    return new Refused('Phoenix', said ? said[1] : 'Refused', code, said ? said[2].replace(/\.$/, '') : `error ${code}`)
  }

  const insufficient = logs.some((line) => line.includes('insufficient funds') || line.includes('insufficient lamports'))
  if (insufficient) return new Refused(by, 'InsufficientFunds', code, 'the paying account does not hold enough')
  return new Refused(by, typeof detail === 'string' ? detail : 'Failed', code, JSON.stringify(error))
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Simulates before asking for a signature, so a refusal costs nothing and
 * never opens a wallet prompt. Throws `Refused` when a program says no.
 */
export async function send(connection: Connection, signer: Signer, ixs: TransactionInstruction[], units = 600_000): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
  const message = new TransactionMessage({
    payerKey: signer.publicKey,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs],
  }).compileToLegacyMessage()
  const tx = new VersionedTransaction(message)

  const { value } = await connection.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed' })
  if (value.err) throw refusal(value.err, value.logs ?? [])

  const signed = await signer.sign(tx)
  const signature = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: true })
  for (;;) {
    await sleep(300)
    const status = (await connection.getSignatureStatuses([signature])).value[0]
    if (status?.err) {
      const landed = await connection.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })
      throw refusal(status.err, landed?.meta?.logMessages ?? [])
    }
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return signature
    if (!status && (await connection.getBlockHeight('confirmed')) > lastValidBlockHeight) {
      throw new Error('The transaction expired before it landed. Nothing moved.')
    }
  }
}
