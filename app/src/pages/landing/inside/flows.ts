import type { ConnectorId } from './layout'

/** What the two accounts hold, as shares of the limit. Shapes only: the diagram shows no figures. */
export interface Books {
  lost: number
  /** Moved into Phoenix and not yet brought back. */
  atRisk: number
  locked: boolean
  /** USDC in the vault's own token account. */
  held: number
  /** Collateral inside the Phoenix account. */
  inside: number
  position: boolean
}

export interface Leg {
  on: ConnectorId
  /** Money is filled, an instruction is outlined, a read is a ring. */
  kind: 'money' | 'word' | 'read'
  /** Seconds into the flow. */
  at: number
  takes: number
  /** Travels the connector from its far end. */
  back?: boolean
  /** Runs into the limit line and comes back. */
  refused?: boolean
}

export interface Beat {
  at: number
  /** The sentence shown from here on. Left out when only the accounts change. */
  text?: string
  tone?: 'refused' | 'wait'
  /** What the accounts hold from here on. */
  set?: Partial<Books>
}

export interface Flow {
  id: 'deposit' | 'trade' | 'liquidation' | 'withdraw'
  name: string
  start: Books
  legs: Leg[]
  beats: Beat[]
  /** Seconds before the next flow begins. */
  length: number
}

const EMPTY: Books = { lost: 0.14, atRisk: 0, locked: false, held: 0, inside: 0, position: false }

export const FLOWS: Flow[] = [
  {
    id: 'deposit',
    name: 'A deposit',
    start: { ...EMPTY, held: 0.12 },
    length: 6,
    legs: [
      { on: 'ask', kind: 'word', at: 0.3, takes: 1 },
      { on: 'pay', kind: 'money', at: 1.5, takes: 1.3 },
    ],
    beats: [
      { at: 0, text: 'The owner, or a funder, calls deposit.' },
      {
        at: 1.5,
        text: 'USDC moves into a token account that the authority address owns. No key exists for that address. Only the program can sign for it.',
      },
      { at: 2.8, text: 'The money now sits with the program. Nothing is at risk until a trade moves some of it into Phoenix.', set: { held: 0.62 } },
    ],
  },
  {
    id: 'trade',
    name: 'A trade',
    start: { ...EMPTY, held: 0.62 },
    length: 11.8,
    legs: [
      { on: 'ask', kind: 'word', at: 0.3, takes: 1 },
      { on: 'sign', kind: 'word', at: 1.5, takes: 0.6 },
      { on: 'move', kind: 'money', at: 2.3, takes: 1.1 },
      { on: 'order', kind: 'word', at: 2.6, takes: 1.1 },
      { on: 'ask', kind: 'word', at: 6.2, takes: 1 },
      { on: 'sign', kind: 'word', at: 7.4, takes: 0.6 },
      { on: 'move', kind: 'money', at: 8.2, takes: 1.3, refused: true },
    ],
    beats: [
      { at: 0, text: 'A trade is asked for, by the owner or by a trader key.' },
      { at: 1.5, text: 'The vault looks at its books: what is lost and what is already at risk, against the limit.' },
      {
        at: 2.3,
        text: 'It fits. The authority moves in what the trade needs and places the order on Phoenix, all in one transaction.',
      },
      { at: 3.6, text: 'What moved in now counts as at risk. Phoenix can take that much and no more.', set: { held: 0.3, atRisk: 0.32, inside: 0.32, position: true } },
      { at: 6.2, text: 'A second trade asks for more than the room that is left.' },
      {
        at: 8.78,
        tone: 'refused',
        text: 'Refused at the limit. The whole transaction reverts, so nothing moved. The exchange cannot take what never went in.',
      },
    ],
  },
  {
    id: 'liquidation',
    name: 'A liquidation',
    start: { ...EMPTY, held: 0.3, atRisk: 0.32, inside: 0.32, position: true },
    length: 11.6,
    legs: [
      { on: 'liquidate', kind: 'word', at: 1.3, takes: 0.8 },
      { on: 'settle', kind: 'word', at: 5.2, takes: 1 },
      { on: 'read', kind: 'read', at: 6.4, takes: 1.4 },
    ],
    beats: [
      { at: 0, text: 'The price moves against the position.' },
      {
        at: 1.3,
        text: 'Anyone can liquidate it on Phoenix. Brake is not called, and the account carries no mark that says it was liquidated.',
      },
      { at: 2.2, text: 'The position is gone and part of the collateral with it. The vault has not been told yet.', set: { inside: 0.1, position: false } },
      { at: 5.2, text: 'Anyone may call settle. It can only record what has already happened.' },
      { at: 6.4, text: 'The program reads the Phoenix account and compares it with what it recorded at the end of its own last call.' },
      {
        at: 7.9,
        tone: 'wait',
        text: 'The loss is booked and anything that adds risk is locked out for 24 hours. Closing and withdrawing still work.',
        set: { lost: 0.36, atRisk: 0.1, locked: true },
      },
    ],
  },
  {
    id: 'withdraw',
    name: 'A withdrawal',
    start: { ...EMPTY, held: 0.42, atRisk: 0.2, inside: 0.2 },
    length: 8,
    legs: [
      { on: 'ask', kind: 'word', at: 0.3, takes: 1 },
      { on: 'sign', kind: 'word', at: 1.5, takes: 0.6 },
      { on: 'move', kind: 'money', at: 2.3, takes: 1.1, back: true },
      { on: 'pay', kind: 'money', at: 4.2, takes: 1.3, back: true },
    ],
    beats: [
      { at: 0, text: 'The owner asks for the money back.' },
      {
        at: 1.5,
        text: "The authority withdraws from Phoenix. Only it can: Phoenix refuses the owner's own wallet there, and a stranger's.",
      },
      { at: 3.4, text: 'What comes back is no longer at risk.', set: { held: 0.62, atRisk: 0, inside: 0 } },
      { at: 4.2, text: 'The USDC returns to the owner. On a funded account a trader key cannot make this call.' },
      { at: 5.5, set: { held: 0 } },
    ],
  },
]

/** The books as they stand `time` seconds into a flow. */
export function booksAt(flow: Flow, time: number): Books {
  return flow.beats.reduce<Books>((books, beat) => (beat.at <= time && beat.set ? { ...books, ...beat.set } : books), flow.start)
}

/** Index of the sentence being shown `time` seconds into a flow. */
export const beatAt = (flow: Flow, time: number): number => Math.max(0, flow.beats.findLastIndex((beat) => beat.at <= time && beat.text !== undefined))
