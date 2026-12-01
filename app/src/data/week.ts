import snapshot from './generated/week.json'
import type { Week } from './shapes'

export type { Books, Week, WeekFill } from './shapes'

/** A real week of the subject wallet, replayed under the limit. Written by scripts/snapshot.ts. */
export const WEEK = snapshot as Week
