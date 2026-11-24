import { PublicKey } from '@solana/web3.js'
import type { Vault } from 'brake-sdk'
import { useState } from 'react'
import { changeTrader } from '@/chain/actions'
import type { Signer } from '@/chain/send'
import type { Account } from '@/chain/useAccount'
import { shortKey } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Answer } from './Answer'
import { useOrder } from './useOrder'

function parseKey(text: string): PublicKey | null {
  try {
    return text.length >= 32 ? new PublicKey(text) : null
  } catch {
    return null
  }
}

/** The optional second key: it may trade perps and can never withdraw or change a rule. */
export function KeyPanel({ account, signer, vault }: { account: Account; signer: Signer; vault: Vault }) {
  const [text, setText] = useState('')
  const order = useOrder(account, signer)
  const has = !vault.trader.equals(vault.owner)
  const key = parseKey(text)

  const set = async (trader: PublicKey) => {
    if (await order.run(changeTrader(vault, trader))) setText('')
  }

  return (
    <section aria-labelledby="key-panel">
      <h2 id="key-panel" className="label">
        Second key
      </h2>
      {has ? (
        <div className="mt-3">
          <div className="rule flex items-center justify-between py-2">
            <span className="num text-[0.9375rem]" title={vault.trader.toBase58()}>
              {shortKey(vault.trader, 6)}
            </span>
            <Button look="text" className="!h-8" busy={order.busy} onClick={() => void set(vault.owner)}>
              Remove
            </Button>
          </div>
          <p className="rule pt-3 text-sm text-bone-2">It can open and close perps inside the rules. It cannot withdraw, trade outcomes or change a rule.</p>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-4">
          <p className="text-[0.9375rem] leading-snug text-bone-2">None. Name a key that may trade perps for this account and do nothing else.</p>
          <Field label="Its address" value={text} onChange={setText} inputMode="text" placeholder="Paste a public key" />
          <Button look="line" disabled={!key || key.equals(vault.owner)} busy={order.busy} onClick={() => key && void set(key)}>
            Set the second key
          </Button>
        </div>
      )}
      <div className="mt-3 flex flex-col gap-3">
        <Answer order={order} />
      </div>
    </section>
  )
}
