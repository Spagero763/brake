/**
 * What each key of a funded account may do, as the program's instruction
 * table and its funded-account rules state it. Written out by hand from the
 * README: the page shows these as attempts, it does not send them.
 */
export type KeyRole = 'funder' | 'trader'

export interface Attempt {
  id: string
  key: KeyRole
  /** What the key asks the program to do. Kept short: it is drawn on a block. */
  asks: string
  passes: boolean
  /** Why, in one sentence. */
  why: string
}

export const ATTEMPTS: Attempt[] = [
  { id: 'deposit', key: 'funder', asks: 'Deposit', passes: true, why: 'The money goes to the vault, not to the trader.' },
  { id: 'tighten', key: 'funder', asks: 'Tighten a rule', passes: true, why: 'A tighter rule applies at once.' },
  { id: 'raise', key: 'funder', asks: 'Raise the share', passes: true, why: 'Raising it is instant.' },
  { id: 'withdraw', key: 'funder', asks: 'Withdraw', passes: true, why: 'Anything in the vault except what is owed to the trader.' },
  { id: 'take-owed', key: 'funder', asks: 'Take what is owed', passes: false, why: 'No instruction can take the vault below what the trader is owed.' },
  { id: 'lower', key: 'funder', asks: 'Lower the share', passes: false, why: 'Refused while the vault has anything on the exchange.' },
  { id: 'replace', key: 'funder', asks: 'Replace the trader', passes: false, why: 'Refused while anything is on the exchange or anything is owed.' },
  { id: 'order', key: 'trader', asks: 'Place an order', passes: true, why: 'On Phoenix, and only if it fits inside the limit.' },
  { id: 'close', key: 'trader', asks: 'Close a position', passes: true, why: 'Closing never reads the limit or the lock.' },
  { id: 'move', key: 'trader', asks: 'Move money to Phoenix', passes: true, why: 'Between the vault and the exchange, inside the limit. Nowhere else.' },
  { id: 'claim', key: 'trader', asks: 'Claim its share', passes: true, why: 'What is owed is paid to the trader key. Either key can send the claim.' },
  { id: 'principal', key: 'trader', asks: 'Withdraw from the vault', passes: false, why: 'Only the funder may take money out.' },
  { id: 'rule', key: 'trader', asks: 'Change a rule', passes: false, why: 'Only the funder sets the limit, the cap and the share.' },
  { id: 'itself', key: 'trader', asks: 'Change the trader key', passes: false, why: 'The key cannot replace itself or hand its place on.' },
]

export const KEYS: Record<KeyRole, { name: string; holds: string }> = {
  funder: { name: 'Funder key', holds: 'Puts the money in and sets the rules.' },
  trader: { name: 'Trader key', holds: 'Trades the money on Phoenix. Cannot take it out.' },
}

/** The split is an example the reader can change. The real share is whatever the funder sets on the account, in hundredths of a percent. */
export const EXAMPLE_GAIN = 400
export const EXAMPLE_SHARE = 20
export const SHARE_STEP = 5
export const SHARE_MOST = 50
