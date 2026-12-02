import { LEVERAGE_ONE, LOOSEN_DELAY, type Rules, type Vault, type VaultView } from 'brake-sdk'
import { useState } from 'react'
import { changeRules } from '@/chain/actions'
import type { Signer } from '@/chain/send'
import type { Account } from '@/chain/useAccount'
import { clock, leverage, parseAmount, toNumber, usd } from '@/lib/format'
import { reason } from '@/lib/reasons'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Refusal } from '@/ui/Refusal'
import { Roll } from '@/ui/Roll'
import { Tape } from '@/ui/Tape'
import { Answer } from './Answer'
import { useOrder } from './useOrder'

const times = (rules: Rules) => rules.maxLeverageBps / LEVERAGE_ONE

const NOT_OWNER = reason('NotAuthorised')

/** What the program will do with the rules asked for: apply them now, or make them wait. */
function effect(wanted: Rules, current: Rules, queued: boolean): string {
  const looserLimit = wanted.weeklyLoss > current.weeklyLoss
  const looserCap = wanted.maxLeverageBps > current.maxLeverageBps
  const same = wanted.weeklyLoss === current.weeklyLoss && wanted.maxLeverageBps === current.maxLeverageBps
  if (same) return queued ? 'The same as now. Setting it drops the queued change.' : 'The same as now.'
  if (!looserLimit && !looserCap) return `Tighter. In force at once.${queued ? ' The queued change is dropped.' : ''}`
  const mixed = wanted.weeklyLoss < current.weeklyLoss || wanted.maxLeverageBps < current.maxLeverageBps
  return `Looser. In force in 72 hours.${mixed ? ' The tighter part applies at once.' : ''}`
}

interface RulesPanelProps {
  account: Account
  signer: Signer
  vault: Vault
  view: VaultView
}

export function RulesPanel({ account, signer, vault, view }: RulesPanelProps) {
  const [editing, setEditing] = useState(false)
  const [limit, setLimit] = useState('')
  const [cap, setCap] = useState('')
  const order = useOrder(account, signer)
  const { rules, queued } = view
  // a rule change signed by the second key is sent as it is, for the program to refuse
  const barred = !signer.publicKey.equals(vault.owner)

  const weeklyLoss = parseAmount(limit)
  const capTimes = Number(cap)
  const wanted: Rules | null = weeklyLoss !== null && Number.isFinite(capTimes) && capTimes >= 1 ? { weeklyLoss, maxLeverageBps: Math.round(capTimes * LEVERAGE_ONE) } : null

  const edit = () => {
    setLimit(String(toNumber(rules.weeklyLoss)))
    setCap(String(times(rules)))
    order.clear()
    setEditing(true)
  }

  const set = async (next: Rules) => {
    if ((await order.run(changeRules(vault, signer.publicKey, next))) === 'landed') setEditing(false)
  }

  return (
    <section aria-labelledby="rules-panel">
      <div className="flex items-center justify-between">
        <h2 id="rules-panel" className="head">
          Rules
        </h2>
        <Button look="text" className="!h-8" onClick={editing ? () => setEditing(false) : edit}>
          {editing ? 'Leave as is' : 'Change'}
        </Button>
      </div>

      {editing ? (
        <div className="mt-3 flex flex-col gap-5">
          <Field label="Weekly limit" unit="USDC" value={limit} onChange={(next) => { setLimit(next); order.clear() }} />
          <Field label="Leverage cap" unit="x" value={cap} onChange={(next) => { setCap(next); order.clear() }} />
          <p className="text-[0.9375rem] leading-snug">{wanted ? effect(wanted, rules, queued !== null) : 'A limit above zero and a cap of at least 1x.'}</p>
          <Button look="line" disabled={!wanted} busy={order.busy} onClick={() => wanted && void set(wanted)}>
            {barred ? 'Send it anyway' : 'Set the rules'}
          </Button>
          {barred && !order.refused && (
            <Refusal verdict="Would be refused" by="Brake" name={NOT_OWNER.name} code={NOT_OWNER.code} message={NOT_OWNER.message}>
              Only the owner sets the rules. The second key trades inside them.
            </Refusal>
          )}
        </div>
      ) : (
        <dl className="mt-3">
          <div className="rule flex flex-col gap-2 py-3">
            <dt className="text-sm text-ink-2">Weekly limit</dt>
            <dd className="num -ml-[0.05em] text-[clamp(1.75rem,2.4vw,2.25rem)] leading-none text-signal">
              <Roll value={usd(rules.weeklyLoss)} />
            </dd>
          </div>
          <div className="rule flex items-baseline justify-between py-3">
            <dt className="text-[0.9375rem] text-ink-2">Leverage cap</dt>
            <dd className="num text-[1.0625rem]">
              <Roll value={leverage(times(rules))} />
            </dd>
          </div>
        </dl>
      )}

      {queued && (
        <div className="rule mt-1 pt-4">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-[0.9375rem]">Queued: {usd(queued.weeklyLoss)} at {leverage(times(queued))}</span>
            <Button look="text" className="!h-8" busy={order.busy} onClick={() => void set(rules)}>
              Drop it
            </Button>
          </div>
          <Tape left={(view.queuedSeconds ?? 0) / LOOSEN_DELAY}>
            <Roll className="num text-xs" value={clock(view.queuedSeconds ?? 0)} />
          </Tape>
          <p className="mt-3 text-sm text-ink-2">Looser rules wait out 72 hours. Until then the tighter ones hold.</p>
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3">
        <Answer order={order}>{order.refused?.name === 'NotAuthorised' ? 'Nothing moved. Only the owner sets the rules.' : 'Nothing moved.'}</Answer>
      </div>
    </section>
  )
}
