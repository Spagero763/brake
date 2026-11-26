import idl from 'brake-sdk/idl'

export interface Reason {
  name: string
  code: number
  /** The program's own sentence. */
  message: string
}

export type ReasonName = 'ZeroAmount' | 'OverLimit' | 'OverLeverage' | 'Locked' | 'RequestPending' | 'NoFreeSlot' | 'NotAuthorised'

/** A refusal exactly as the program words it, read from its published interface. */
export function reason(name: ReasonName): Reason {
  const found = idl.errors.find((error) => error.name === name)
  if (!found) throw new Error(`the program has no refusal called ${name}`)
  return { name, code: found.code, message: found.msg }
}

const PLAIN: Record<string, string> = {
  ZeroAmount: 'nothing to send',
  OverLimit: 'over the limit',
  OverLeverage: 'over the leverage cap',
  Locked: 'locked',
  RequestPending: 'one request at a time',
  NoFreeSlot: 'no free slot',
  NotAuthorised: 'not this key',
  SlippageTooTight: 'price bound too tight',
  StaleOracle: 'no fresh price',
  InvalidRules: 'not a valid rule',
  InvalidMint: 'six decimals only',
  RentFloat: 'rent must stay',
  LockShortened: 'a lock only grows',
}

/** The refusal in two or three plain words, for the line a reader sees first. */
export const plain = (name: string): string | null => PLAIN[name] ?? null
