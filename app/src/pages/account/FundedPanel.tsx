import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'
import { openBets, type Vault } from 'brake-sdk'
import { useState } from 'react'
import { changeShare, claim, nameSecond } from '@/chain/actions'
import { useCluster } from '@/chain/cluster'
import { faucet } from '@/chain/keeper'
import type { Signer } from '@/chain/send'
import { useSession } from '@/chain/session'
import type { Second } from '@/chain/snapshot'
import type { Account } from '@/chain/useAccount'
import { signed, toNumber, usd } from '@/lib/format'
import { reason, type Reason } from '@/lib/reasons'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Fault, Refusal } from '@/ui/Refusal'
import { Answer } from './Answer'
import { Key } from './Key'
import { Line } from './parts'
import { useOrder } from './useOrder'

/** Enough for a few hundred transactions on a chain where SOL is free. */
const FEE_SOL = 1
const LOW_LAMPORTS = 0.05 * LAMPORTS_PER_SOL

// the program counts only what went through the vault, so this is said where the share is set
const DIRECT =
  "Fund it only through the vault. Money put into the Phoenix account directly is not the vault's: the program does not count it, and its losses do not come off the second key's share."

function parseKey(text: string): PublicKey | null {
  try {
    return text.length >= 32 ? new PublicKey(text) : null
  } catch {
    return null
  }
}

function parseShare(text: string): number | null {
  const percent = Number(text)
  return text.trim() !== '' && Number.isFinite(percent) && percent >= 0 && percent <= 100 ? Math.round(percent * 100) : null
}

/** What the vault has at Phoenix, as the two rules on a share read it. */
function atPhoenix(vault: Vault) {
  const { book, reserved, held, positions } = vault.phoenix
  const open = positions.some((p) => p.base !== 0n || p.quote !== 0n)
  // a book or a position holds a lowering back; what a write-off left holds back a share starting and a key leaving as well
  const working = book > 0n || reserved > 0n || open
  return { working, anything: working || held > 0n, amount: book + held }
}

/**
 * Where the vault has money out, venue by venue. A share starts only with nothing out anywhere
 * and no request waiting: a leg opened elsewhere before it would be the unpaid half of a hedge.
 */
function outEverywhere(vault: Vault): string[] {
  const phoenix = atPhoenix(vault)
  const outcomes = openBets(vault).reduce((sum, bet) => sum + bet.cost, 0n)
  const jupiter = vault.atRisk - vault.phoenix.reserved - vault.phoenix.held - outcomes
  return [
    phoenix.anything && (phoenix.amount > 0n ? `${usd(phoenix.amount)} at Phoenix` : 'a position at Phoenix'),
    jupiter > 0n && `${usd(jupiter)} at Jupiter`,
    outcomes > 0n && `${usd(outcomes)} on outcomes`,
    vault.pending.kind !== 'none' && 'a Jupiter request still waiting',
  ].filter((place): place is string => typeof place === 'string')
}

/** The program's answer to a share of `next`, foreseen. Null when it would take it. */
function foreseeShare(vault: Vault, owner: boolean, next: number): Reason | null {
  const now = vault.funded.shareBps
  if (!owner) return reason('NotAuthorised')
  if (next < now && atPhoenix(vault).working) return reason('ShareLocked')
  if (now === 0 && next > 0 && outEverywhere(vault).length > 0) return reason('ShareLocked')
  return null
}

/** The same for replacing or removing the key. */
function foreseeReplace(vault: Vault, owner: boolean): Reason | null {
  if (!owner) return reason('NotAuthorised')
  if (vault.funded.owed > 0n) return reason('ShareOwed')
  if (vault.funded.shareBps > 0 && atPhoenix(vault).anything) return reason('ShareLocked')
  return null
}

function Foreseen({ refusal, children }: { refusal: Reason; children: string }) {
  return (
    <Refusal verdict="Would be refused" by="Brake" name={refusal.name} code={refusal.code} message={refusal.message}>
      {children}
    </Refusal>
  )
}

interface FundedPanelProps {
  account: Account
  signer: Signer
  vault: Vault
  second: Second | null
}

/**
 * The funded account: a second key that trades Phoenix inside the limit and can never take the
 * principal out, and the share of gains the program pays it.
 */
export function FundedPanel({ account, signer, vault, second }: FundedPanelProps) {
  const { cluster } = useCluster()
  const session = useSession()
  const order = useOrder(account, signer)
  const [keyText, setKeyText] = useState('')
  const [shareText, setShareText] = useState('20')
  const [trouble, setTrouble] = useState<string | null>(null)
  const who = signer.publicKey
  const has = !vault.trader.equals(vault.owner)
  const owner = who.equals(vault.owner)
  const mine = session.second?.publicKey ?? null
  const candidate = mine ?? parseKey(keyText)
  const share = parseShare(shareText)
  const there = atPhoenix(vault)
  const { shareBps, owed, banked } = vault.funded
  const noShare = share !== null && share !== shareBps ? foreseeShare(vault, owner, share) : null
  const noReplace = foreseeReplace(vault, owner)
  const why = `${usd(there.amount)} of the vault's is at Phoenix. Bring it home first.`
  const out = outEverywhere(vault)
  const starting = shareBps === 0 && share !== null && share > 0
  // a share coming into force waits on every venue; lowering one waits on Phoenix only
  const waits = starting ? `A share counts from nothing, so it starts only with nothing of the vault's out anywhere. Out now: ${out.join(', ')}.` : `Lowering a share takes from the second key. ${why}`

  const fees = async (key: PublicKey) => {
    setTrouble(null)
    try {
      await faucet(cluster, key, 0, FEE_SOL)
      account.refresh()
    } catch (e) {
      setTrouble((e as Error).message)
    }
  }

  // an answer belongs to what was asked, so asking something else puts it away
  const asking = (set: (value: string) => void) => (value: string) => {
    set(value)
    order.clear()
  }

  // a key made here can pay for nothing until it holds some SOL
  const make = () => void fees(session.makeSecond())

  return (
    <section aria-labelledby="funded-panel">
      <h2 id="funded-panel" className="head">
        Funded account
      </h2>

      {!has ? (
        <div className="mt-3 flex flex-col gap-4">
          <p className="text-[0.9375rem] leading-snug text-ink-2">
            No second key. Name one and it can trade this account on Phoenix inside the limit. It can never withdraw what was put in or change a rule. Give it a share
            and the program pays it that part of the gains it brings home.
          </p>
          <p className="text-sm leading-snug text-ink-2">{DIRECT}</p>
          {mine ? (
            <p className="rule pt-3 text-[0.9375rem] leading-relaxed">
              A second burner key <Key value={mine} name="The second burner key" /> is ready in this browser.
            </p>
          ) : (
            <>
              {session.burner && (
                <Button look="line" onClick={make}>
                  Make a second burner key
                </Button>
              )}
              <Field label={session.burner ? 'Or the address of a key you hold' : 'Its address'} value={keyText} onChange={asking(setKeyText)} inputMode="text" placeholder="Paste a public key" />
            </>
          )}
          <Field label="Its share of gains" unit="%" value={shareText} onChange={asking(setShareText)} />
          <Button look="line" disabled={!candidate || candidate.equals(vault.owner) || share === null} busy={order.busy} onClick={() => candidate && share !== null && void order.run(nameSecond(vault, who, candidate, share))}>
            {noShare ? 'Send it anyway' : 'Name the second key'}
          </Button>
          {noShare && !order.refused && <Foreseen refusal={noShare}>{waits}</Foreseen>}
        </div>
      ) : (
        <div className="mt-3">
          <p className="text-[0.9375rem] leading-relaxed text-ink-2">
            Second key <Key value={vault.trader} name="The second key" />
            {mine?.equals(vault.trader) ? ' made in this browser.' : ''}
          </p>
          <dl className="mt-3">
            <Line label="Its share of gains" lead>
              {shareBps / 100}%
            </Line>
            <Line label="Owed to it now">{usd(owed)}</Line>
            <Line label="Net back from Phoenix">{signed(toNumber(banked))}</Line>
            <Line label="Paid to it so far">{usd(second?.usdc ?? 0n)}</Line>
          </dl>
          <p className="rule pt-3 text-sm leading-snug text-ink-2">
            It trades Phoenix only. A withdrawal from the vault, a Jupiter trade, a stake or a rule change signed by it is refused by the program. Its share is reckoned on
            money that has come home, never on a position still open.
          </p>
          <p className="mt-2 text-sm leading-snug text-ink-2">{DIRECT}</p>

          <div className="mt-4 flex flex-col items-start gap-3 empty:hidden">
            {owed > 0n && (
              <Button busy={order.busy} onClick={() => void order.run(claim(vault, who))}>
                Pay it the {usd(owed)}
              </Button>
            )}
            {mine?.equals(vault.trader) && (
              <Button look="line" onClick={() => session.actAs(owner ? 'second' : 'owner')}>
                {owner ? 'Sign as the second key' : 'Sign as the owner again'}
              </Button>
            )}
            {cluster.keeper && second !== null && second.lamports < LOW_LAMPORTS && (
              <Button look="text" className="!h-8" onClick={() => void fees(vault.trader)}>
                It holds no SOL for fees. Send it test SOL
              </Button>
            )}
          </div>

          <div className="rule mt-5 flex flex-col gap-4 pt-4">
            <Field label="Change its share" unit="%" value={shareText} onChange={asking(setShareText)} />
            <p className="text-sm leading-snug text-ink-2">
              Raising a share is instant. Lowering it, or removing a key that has one, waits until nothing of the vault's is at Phoenix. Starting one waits until nothing is out anywhere.
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <Button look="line" disabled={share === null || share === shareBps} busy={order.busy} onClick={() => share !== null && void order.run(changeShare(vault, who, share))}>
                {noShare ? 'Send it anyway' : 'Set the share'}
              </Button>
              <Button look="text" busy={order.busy} onClick={() => void order.run(nameSecond(vault, who, vault.owner, 0))}>
                Remove the key
              </Button>
            </div>
            {noShare && !order.refused && (
              <Foreseen refusal={noShare}>{noShare.name === 'NotAuthorised' ? 'Only the owner sets the share.' : waits}</Foreseen>
            )}
            {noReplace && noReplace.name !== 'NotAuthorised' && !order.refused && (
              <p className="text-sm leading-snug text-ink-2">
                Removing the key now would be refused as <span className="num text-xs text-ink">{noReplace.name}</span>:{' '}
                {noReplace.name === 'ShareOwed' ? 'it is paid what it is owed first.' : `${usd(there.amount)} of the vault's is still at Phoenix.`}
              </p>
            )}
          </div>
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3 empty:hidden">
        <Answer order={order}>{order.refused?.name === 'ShareLocked' ? `Nothing moved. ${waits}` : 'Nothing moved.'}</Answer>
        <Fault message={trouble} />
      </div>
    </section>
  )
}
