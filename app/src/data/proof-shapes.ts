/** One file of tests, with what a saved run of it reported. */
export interface Suite {
  /** Path from the repository root. */
  file: string
  /** Tests of the program, or checks of the replay engine. */
  kind: 'program' | 'engine'
  passed: number
  failed: number
  ignored: number
  /** The tests that failed, as the run named them. */
  failures: string[]
}

/** Where a set of results came from. */
export interface Run {
  /** The command the output says it came from, when it says. */
  command: string | null
  /** When the output was written. */
  at: string
  /** Short hash of the commit the results are for. */
  commit: string
  /** The output names no commit, so this is the commit the tree stood on when the output was read. */
  commitAssumed: boolean
  /** The program or SDK held changes not yet committed when the output was read. */
  uncommitted: boolean
  /** SHA-256 of the program build the run loaded, when the output states it. */
  build: string | null
}

/** A venue program as dumped from mainnet and loaded by the tests. */
export interface Binary {
  venue: string
  file: string
  bytes: number
  sha256: string
}

/** Venue accounts the tests load, as they stood when fetched. */
export interface Snapshot {
  venue: string
  accounts: number
  slot: number | null
  /** Unix seconds of the chain clock at that slot. */
  time: number | null
}

/** What the proof section shows. Written by scripts/proof.ts from the output of a test run, never by hand. */
export interface Proof {
  repository: string
  /** The saved run of the program's tests. */
  program: Run
  /** The run of the replay engine's checks. */
  engine: Run
  suites: Suite[]
  /** Size of the random walks, as the README states it. Null if the README no longer says. */
  walks: { walks: number; steps: number } | null
  binaries: Binary[]
  snapshots: Snapshot[]
}
