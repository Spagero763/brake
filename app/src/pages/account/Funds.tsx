import type { Vault } from 'brake-sdk'
import { useState } from 'react'
import { putIn, takeOut } from '@/chain/actions'
import type { Signer } from '@/chain/send'
import type { Account } from '@/chain/useAccount'
import { parseAmount, toNumber, usd } from '@/lib/format'
import { reason, type Reason } from '@/lib/reasons'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Refusal } from '@/ui/Refusal'
import { Segmented } from '@/ui/Segmented'
import { Answer } from './Answer'
import { useOrder } from './useOrder'

type Way = 'in' | 'out'

const WAYS = [
  { value: 'in' as const, label: 'Deposit' },
  { value: 'out' as const, label: 'Withdraw' },
]

interface FundsProps {
  account: Account
  signer: Signer
  vault: Vault
  balance: bigint
  /** What the key that is signing holds outside the account. */
  walletUsdc: bigint
}

/** Money in and out. A withdrawal is never held back by the limit or the lock, and only the owner's key can make one. */
export function Funds({ account, signer, vault, balance, walletUsdc }: FundsProps) {
  const [way, setWay] = useState<Way>('in')
  const [text, setText] = useState('')
  const order = useOrder(account, signer)
  const amount = parseAmount(text)
  const available = way === 'in' ? walletUsdc : balance
  const tooMuch = amount !== null && amount > available
  const who = signer.publicKey

  // the two ways the program turns a withdrawal down: the wrong key, and money the second key is owed
  let foreseen: Reason | null = null
  if (way === 'out' && amount !== null && !tooMuch) {
    if (!who.equals(vault.owner)) foreseen = reason('NotAuthorised')
    else if (balance - amount < vault.funded.owed) foreseen = reason('ShareReserved')
  }

  const submit = async () => {
    if (amount === null) return
    if ((await order.run(way === 'in' ? putIn(vault, who, amount) : takeOut(vault, who, amount))) === 'landed') setText('')
  }

  return (
    <div className="flex flex-col gap-4">
      <Segmented<Way>
        wide
        label="Direction"
        value={way}
        options={WAYS}
        onChange={(next) => {
          setWay(next)
          order.clear()
        }}
      />
      <Field
        label={way === 'in' ? 'From your wallet' : 'To your wallet'}
        unit="USDC"
        value={text}
        onChange={(next) => {
          setText(next)
          order.clear()
        }}
        hint={
          <button type="button" className="underline decoration-rule-2 underline-offset-4 hover:text-ink" onClick={() => setText(String(toNumber(available)))}>
            {way === 'in' ? 'The wallet holds' : 'The vault holds'} {usd(available)}
          </button>
        }
      />
      <Button look="line" onClick={submit} busy={order.busy} disabled={amount === null || tooMuch}>
        {foreseen ? 'Send it anyway' : way === 'in' ? 'Deposit' : 'Withdraw'}
      </Button>
      {!order.refused && foreseen && (
        <Refusal verdict="Would be refused" by="Brake" name={foreseen.name} code={foreseen.code} message={foreseen.message}>
          {foreseen.name === 'ShareReserved' ? `${usd(vault.funded.owed)} is owed to the second key and stays until it is paid.` : 'Only the owner withdraws. The second key can never take money out of the vault.'}
        </Refusal>
      )}
      <Answer order={order}>{order.refused?.name === 'NotAuthorised' ? 'Nothing moved. Only the owner withdraws.' : 'Nothing moved.'}</Answer>
    </div>
  )
}
