import generated from './generated/proof.json'
import type { Proof } from './proof-shapes'

export type { Binary, Proof, Snapshot, Suite } from './proof-shapes'

/** Test counts, venue binaries and the account snapshot, as counted from the tree by scripts/proof.ts. */
export const PROOF = generated as Proof
