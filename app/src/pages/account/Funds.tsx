import type { Vault } from 'brake-sdk'
import { useState } from 'react'
import { putIn, takeOut } from '@/chain/actions'
import type { Signer } from '@/chain/send'
import type { Account } from '@/chain/useAccount'
import { parseAmount, toNumber, usd } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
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
  walletUsdc: bigint
}

/** Money in and out. A withdrawal is never held back by the limit or the lock. */
export function Funds({ account, signer, vault, balance, walletUsdc }: FundsProps) {
  const [way, setWay] = useState<Way>('in')
  const [text, setText] = useState('')
  const order = useOrder(account, signer)
  const amount = parseAmount(text)
  const available = way === 'in' ? walletUsdc : balance
  const tooMuch = amount !== null && amount > available

  const submit = async () => {
    if (amount === null) return
    if (await order.run(way === 'in' ? putIn(vault, amount) : takeOut(vault, amount))) setText('')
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
        onChange={setText}
        hint={
          <button type="button" className="underline decoration-line-2 underline-offset-4 hover:text-bone" onClick={() => setText(String(toNumber(available)))}>
            {way === 'in' ? 'The wallet holds' : 'The account holds'} {usd(available)}
          </button>
        }
      />
      <Button look="line" onClick={submit} busy={order.busy} disabled={amount === null || tooMuch}>
        {way === 'in' ? 'Deposit' : 'Withdraw'}
      </Button>
      <Answer order={order} />
    </div>
  )
}
