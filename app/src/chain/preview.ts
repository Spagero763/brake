import { LEVERAGE_ONE, MAX_PERPS, SOL, leverageBacking, liquidationPrice, openFee, positionAddress, positionValue, type Position, type Side } from 'brake-sdk'
import { reason, type Reason, type ReasonName } from '@/lib/reasons'
import type { Snapshot } from './snapshot'

export interface TradePreview {
  /** Collateral counts against the limit in full. */
  uses: bigint
  room: bigint
  /** Size over what backs the position, which is how the program judges it. */
  leverage: number
  cap: number
  /** Estimated: the venue takes its opening fee out of the collateral. */
  liquidation: bigint | null
  /** What the program would answer, in its own words. Null when it would accept. */
  refusal: Reason | null
  /** How much less the account holds than the collateral asked for. */
  short: bigint
}

/**
 * The checks the program runs on a new position, in the program's order, so
 * the answer shown before sending is the answer the chain gives.
 */
export function previewTrade(snapshot: Snapshot, side: Side, sizeUsd: bigint, collateral: bigint): TradePreview | null {
  const { vault, view, venue } = snapshot
  if (!vault || !view || !venue) return null

  const address = positionAddress(vault.authority, SOL, side)
  const held = snapshot.held.find((h) => h.side === side)
  const slot = held ? held.slot : vault.perps.findIndex((perp) => perp.cost === 0n)
  // the lesser of what was put in and what that is worth now, plus the new collateral net of the way in
  const fee = openFee(venue.sol, sizeUsd)
  const backing = leverageBacking(held?.cost ?? 0n, held ? positionValue(held.position, venue.price) : 0n, collateral, fee)
  const size = (held?.position.sizeUsd ?? 0n) + sizeUsd
  const cap = BigInt(view.rules.maxLeverageBps)

  let refused: ReasonName | null = null
  if (collateral === 0n || sizeUsd === 0n) refused = 'ZeroAmount'
  else if (vault.pending.kind !== 'none') refused = 'RequestPending'
  else if (view.locked) refused = 'Locked'
  else if (collateral > view.room) refused = 'OverLimit'
  else if (slot < 0 || slot >= MAX_PERPS) refused = 'NoFreeSlot'
  else if (size * BigInt(LEVERAGE_ONE) > backing * cap) refused = 'OverLeverage'

  const collateralCustody = side === 'long' ? venue.sol : venue.usdc
  const entry = held ? (held.position.entryPrice * held.position.sizeUsd + venue.price * sizeUsd) / size : venue.price
  const imagined: Position = {
    address,
    owner: vault.authority,
    pool: address,
    custody: SOL.address,
    collateralCustody: SOL.address,
    openTime: snapshot.now,
    updateTime: snapshot.now,
    side,
    entryPrice: entry,
    sizeUsd: size,
    collateralUsd: (held?.position.collateralUsd ?? 0n) + (collateral > fee ? collateral - fee : 0n),
    realisedPnlUsd: 0n,
    interestSnapshot: held?.position.interestSnapshot ?? collateralCustody.cumulativeInterestRate,
    lockedAmount: 0n,
  }

  return {
    uses: collateral,
    room: view.room,
    leverage: backing > 0n ? Number(size) / Number(backing) : 0,
    cap: view.rules.maxLeverageBps / LEVERAGE_ONE,
    liquidation: size > 0n ? liquidationPrice(imagined, venue.sol, collateralCustody) : null,
    refusal: refused ? reason(refused) : null,
    short: collateral > snapshot.balance ? collateral - snapshot.balance : 0n,
  }
}

/** A stake on an outcome meets the same checks, without leverage. */
export function previewStake(snapshot: Snapshot, stake: bigint): Reason | null {
  const { vault, view } = snapshot
  if (!vault || !view) return null
  if (vault.pending.kind !== 'none') return reason('RequestPending')
  if (view.locked) return reason('Locked')
  if (stake > view.room) return reason('OverLimit')
  return null
}
