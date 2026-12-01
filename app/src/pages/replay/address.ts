const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const SHAPE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** True when the text is base58 for exactly 32 bytes, which is what a Solana address is. */
export function isAddress(text: string): boolean {
  if (!SHAPE.test(text)) return false
  let value = 0n
  for (const char of text) value = value * 58n + BigInt(ALPHABET.indexOf(char))
  let bytes = text.match(/^1*/)![0].length
  for (; value > 0n; value >>= 8n) bytes += 1
  return bytes === 32
}

export interface Example {
  wallet: string
  /** What the history shows. Nothing is known about who holds the wallet. */
  shows: string
  detail: string
}

/** Wallets measured on Phoenix. The last is there on purpose: a limit does not help everyone. */
export const PHOENIX_EXAMPLES: Example[] = [
  { wallet: 'ApkGUZSJDLZxduDEYpaDf3gwt3GayezLJKZSVtAUhcye', shows: 'Liquidated again and again', detail: 'The wallet of the case study. Most of its loss comes in a few bad weeks.' },
  { wallet: '44NufeScNk1tmecRRPBfZaS5bEM68pCaBnbRMpZCTLBd', shows: 'A winner the limit holds back', detail: 'It ends well ahead. Under a small limit most of its orders are refused, and so is most of the gain.' },
  { wallet: '5yHSgnsdYf95Hfa7NNGfgFWiZQUSJgTAwrDMKuyXsEUp', shows: 'Many small trades, no liquidations', detail: 'Over a thousand orders. A limit changes little until it is tight.' },
  { wallet: '8LSr8dmsxu4EEM7fHfGTkS3W4rW8TGDd3YXHX1J8FcqG', shows: 'A limit makes it worse', detail: 'It ends a little ahead. Under a mid-sized limit the orders that would have won it back are refused.' },
]

/** Wallets measured on Jupiter Perps. */
export const EXAMPLES: Example[] = [
  { wallet: '7ps9UmouAReHmJ9qVXDB57vuPw4NVtmMKjYVqwRvFstK', shows: 'Very active, small stakes', detail: 'Thousands of trades at about $11 each. Nearly the whole loss is fees.' },
  { wallet: '4JyC3yixQzrZr9SZFmS6CetHsLkLFr4MbhHMMDQt16K1', shows: 'Liquidated again and again', detail: 'Almost three years of history. The loss is well beyond the fees.' },
  { wallet: 'Ct3rNHTbEuo2uYMTLH2rQCsu5VKoYousouktL38w9tNo', shows: 'Short history, loads fast', detail: 'A few hundred trades, and about one in four ends in a liquidation.' },
  { wallet: '4NwX9i6nAZAuN6cmJ4KvvS1kK6tgYHcct2L7krCju79c', shows: 'A few months, one very bad week', detail: 'Large losses in a short time, most of them in a handful of days.' },
]
