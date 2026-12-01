/**
 * The wallet the site's hero and case study are built on. To put another
 * wallet or another venue there, change `SUBJECT` and run `pnpm data`.
 */
export interface Subject {
  venue: 'phoenix' | 'jupiter'
  /** How the venue is named in a sentence. */
  venueName: string
  wallet: string
  /** Weekly limit the history is replayed under, in dollars. */
  limit: number
  /** First UTC day of the seven the hero plays. */
  weekStart: string
}

/** Liquidated 28 times in half a year on Phoenix. The week holds orders that fit, a liquidation and its lock, and a deposit the limit cuts short. */
const PHOENIX: Subject = {
  venue: 'phoenix',
  venueName: 'Phoenix',
  wallet: 'ApkGUZSJDLZxduDEYpaDf3gwt3GayezLJKZSVtAUhcye',
  limit: 100,
  weekStart: '2026-06-22',
}

/** The wallet the site was first built on, kept so the other venue's path stays in use. */
export const JUPITER: Subject = {
  venue: 'jupiter',
  venueName: 'Jupiter Perps',
  wallet: '4JyC3yixQzrZr9SZFmS6CetHsLkLFr4MbhHMMDQt16K1',
  limit: 100,
  weekStart: '2025-10-22',
}

export const SUBJECT: Subject = PHOENIX
