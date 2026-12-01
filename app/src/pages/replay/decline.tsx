import type { ReactNode } from 'react'
import { count, usdNumber } from '@/lib/format'
import type { Decline } from './protocol'

interface Words {
  title: string
  /** The engine's own reason, in one sentence. */
  reason: string
  /** What was measured, where the decline rests on a figure. */
  measured?: ReactNode
  /** What a reader can do with that. */
  next: string
}

/** Why a history is not replayed. Shared with the phone on the front page, which shows the first two lines. */
export function declineWords(decline: Decline): Words {
  switch (decline.reason) {
    case 'empty':
      return {
        title: 'No Phoenix history here.',
        reason: 'This wallet has no Phoenix perps history.',
        next: 'It may trade from another wallet, or on another venue.',
      }
    case 'program-owned':
      return {
        title: 'This address belongs to a program.',
        reason: "This address belongs to a program, not to a person's key, so there is no trader to replay.",
        next: 'Vaults and other programs trade through addresses like this one. Paste the wallet of the person behind it instead.',
      }
    case 'market-maker':
      return {
        title: 'This wallet makes markets.',
        reason: "This wallet rests orders for others to hit, so a trader's loss limit says nothing about it.",
        measured: decline.structural ? (
          'The venue itself marks the account as a market maker.'
        ) : (
          <>
            <span className="num text-ink">{count(decline.fills)}</span> fills, <span className="num text-ink">{Math.round(decline.makerShare * 100)}%</span> of them from resting
            orders.
          </>
        ),
        next: 'The account places orders for one person trading by hand. It is not built for this.',
      }
    case 'too-many-fills':
      return {
        title: 'This history is too long to replay here.',
        reason: 'This wallet has more fills than the page reads, so its history is cut and is not replayed.',
        measured: (
          <>
            The page stopped at <span className="num text-ink">{count(decline.fills)}</span> fills. A cut history shows closes whose opens are missing.
          </>
        ),
        next: 'A wallet with this many fills is rarely one person trading by hand.',
      }
    case 'collateral-off-record':
      return {
        title: 'The record cannot show what this wallet had at risk.',
        reason: 'Most of what this wallet made or lost came from positions opened on value the public record does not show, so its money at risk cannot be rebuilt.',
        measured: (
          <>
            <span className="num text-ink">{Math.round(decline.share * 100)}%</span> of its realised result, on <span className="num text-ink">{usdNumber(decline.amount)}</span> of
            value with no deposit or transfer behind it.
          </>
        ),
        next: 'A replay would have to guess that value, and a guess is not shown as a result.',
      }
  }
}
