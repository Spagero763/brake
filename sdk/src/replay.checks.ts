import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import type { PhoenixHistory } from './replay'

let passed = 0

export function check(name: string, run: () => void) {
  run()
  passed += 1
  console.log(`ok  ${name}`)
}

export async function checkLater(name: string, run: () => Promise<void>) {
  await run()
  passed += 1
  console.log(`ok  ${name}`)
}

export const count = () => passed

/** Public addresses whose saved Phoenix histories sit in replay-fixtures. Nothing is known or implied about who holds them. */
export const WALLETS = {
  loser: 'ApkGUZSJDLZxduDEYpaDf3gwt3GayezLJKZSVtAUhcye',
  winner: '44NufeScNk1tmecRRPBfZaS5bEM68pCaBnbRMpZCTLBd',
  middling: '5yHSgnsdYf95Hfa7NNGfgFWiZQUSJgTAwrDMKuyXsEUp',
  hurt: '8LSr8dmsxu4EEM7fHfGTkS3W4rW8TGDd3YXHX1J8FcqG',
  offRecord: 'HtHLM18t7w1yewF8zXM1RPHFbVP1uuQrXd87h1mUWEVf',
} as const

const read = (name: string) => readFileSync(new URL(`./replay-fixtures/phoenix/${name}`, import.meta.url))

/** Rows as the venue's public endpoints returned them, cut down to the fields the replay reads. */
export const fixture = (wallet: string): PhoenixHistory => JSON.parse(gunzipSync(read(`${wallet}.json.gz`)).toString())

/** Addresses labelled on or off the ed25519 curve by the chain's own account listing. */
export const curve = (): { on: string[]; off: string[] } => JSON.parse(read('curve.json').toString())
