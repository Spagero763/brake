import { AnimatePresence, motion } from 'motion/react'
import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { shortKey } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { Segmented } from '@/ui/Segmented'
import { EXAMPLES, PHOENIX_EXAMPLES, isAddress, type Example } from './address'
import { useWide } from './useWide'

type Choice = '50' | '200' | '1000' | 'custom'

const CHOICES: { value: Choice; label: string }[] = [
  { value: '50', label: '$50' },
  { value: '200', label: '$200' },
  { value: '1000', label: '$1,000' },
  { value: 'custom', label: 'Custom' },
]

/** Typed figures settle for this long before the history is run again. */
const SETTLE_MS = 220

interface AskProps {
  /** As the address bar has them. */
  wallet: string
  limit: number
  cap: number | undefined
  onWallet(wallet: string): void
  onRules(limit: number, cap: number | undefined): void
}

/** Whose history, and under what limit. */
export function Ask({ wallet, limit, cap, onWallet, onRules }: AskProps) {
  const preset = CHOICES.find((choice) => Number(choice.value) === limit)
  const [text, setText] = useState(wallet)
  const [refusedText, setRefusedText] = useState(wallet !== '' && !isAddress(wallet) ? wallet : null)
  const [custom, setCustom] = useState(!preset)
  const [limitText, setLimitText] = useState(String(limit))
  const [capText, setCapText] = useState(cap === undefined ? '' : String(cap))
  const settle = useRef(0)
  const big = useWide('40rem')

  // the address bar can change under the form: a link, the back button
  const [seen, setSeen] = useState({ wallet, limit })
  if (seen.wallet !== wallet || seen.limit !== limit) {
    setSeen({ wallet, limit })
    if (seen.wallet !== wallet) {
      setText(wallet)
      setRefusedText(wallet !== '' && !isAddress(wallet) ? wallet : null)
    }
    if (Number(limitText) !== limit) setLimitText(String(limit))
    if (!preset) setCustom(true)
  }

  const type = (next: string) => {
    setText(next)
    setRefusedText(null)
    // a whole address needs no button
    if (next !== wallet && isAddress(next)) onWallet(next)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (isAddress(text)) onWallet(text)
    else setRefusedText(text)
  }

  const later = (nextLimit: number, nextCap: number | undefined) => {
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => onRules(nextLimit, nextCap), SETTLE_MS)
  }

  const choose = (choice: Choice) => {
    window.clearTimeout(settle.current)
    if (choice === 'custom') {
      setCustom(true)
      setLimitText(String(limit))
      return
    }
    setCustom(false)
    onRules(Number(choice), cap)
  }

  const typeLimit = (next: string) => {
    setLimitText(next)
    const value = Number(next)
    if (next !== '' && Number.isFinite(value) && value > 0) later(value, cap)
  }

  const typeCap = (next: string) => {
    setCapText(next)
    const value = Number(next)
    if (next === '') later(limit, undefined)
    else if (Number.isFinite(value) && value >= 1) later(limit, value)
  }

  const capShort = capText !== '' && !(Number(capText) >= 1)

  return (
    <form onSubmit={submit} noValidate>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:gap-6">
        <div className="min-w-0 flex-1">
          <Field big={big} label="Wallet address" value={text} onChange={type} inputMode="text" placeholder="Paste a Solana wallet" />
        </div>
        <Button type="submit" disabled={text === ''}>
          Replay it
        </Button>
      </div>
      <AnimatePresence>
        {refusedText !== null && refusedText === text && (
          <motion.div className="mt-5 origin-left border-l border-ink pl-4" role="alert" {...arrive(-16)}>
            <p className="text-[1.0625rem] font-medium leading-snug">That is not a Solana address.</p>
            <p className="mt-1 max-w-[38rem] leading-relaxed text-ink-2">
              An address is 32 to 44 letters and digits and never holds 0, O, I or l. Check for a character that is missing, extra or mistyped. Nothing was fetched.
            </p>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="mt-7 flex flex-col gap-x-[clamp(1.5rem,3vw,3rem)] gap-y-6 md:flex-row md:items-end">
        <div className="md:w-[24rem]">
          <span className="label mb-1 block !text-signal">Weekly limit</span>
          <Segmented<Choice> wide label="Weekly limit" value={custom ? 'custom' : (preset?.value ?? 'custom')} options={CHOICES} onChange={choose} />
        </div>
        <div className="grid grid-cols-2 gap-x-6 md:flex md:gap-x-[clamp(1.5rem,3vw,3rem)]">
          {custom && (
            <div className="md:w-40">
              <Field label="Your limit" unit="USDC" value={limitText} onChange={typeLimit} />
            </div>
          )}
          <div className="md:w-40">
            <Field label="Leverage cap" unit="x" placeholder="None" value={capText} onChange={typeCap} />
          </div>
        </div>
        <p className="max-w-[22rem] text-sm leading-snug text-ink-2 md:pb-2.5">
          {capShort ? 'A cap is at least 1x.' : 'A new limit runs on the history already fetched. Nothing is fetched twice.'}
        </p>
      </div>
    </form>
  )
}

function List({ examples, current, search }: { examples: Example[]; current: string; search(wallet: string): string }) {
  return (
    <ul>
      {examples.map((example) => {
        const on = example.wallet === current
        return (
          <li key={example.wallet} className="rule">
            <Link
              to={{ search: search(example.wallet) }}
              aria-current={on ? 'true' : undefined}
              className="group grid grid-cols-[1fr_auto] items-baseline gap-x-6 gap-y-1 py-4 lg:grid-cols-[minmax(0,22rem)_1fr_auto]"
            >
              <span className={`text-[1.0625rem] font-medium leading-snug underline-offset-4 group-hover:underline ${on ? 'text-ink' : ''}`}>{example.shows}</span>
              <span className="num row-span-2 self-center text-xs text-ink-3 lg:order-3 lg:row-span-1">{on ? 'On screen' : shortKey(example.wallet)}</span>
              <span className="leading-snug text-ink-2">{example.detail}</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

/** Public wallets from the samples that were measured. One of them is there because a limit makes it worse. */
export function Examples({ current, search }: { current: string; search(wallet: string): string }) {
  return (
    <section aria-labelledby="examples">
      <div className="flex flex-col gap-2 pb-4 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
        <h2 id="examples" className="label">
          Or one of four real histories on Phoenix
        </h2>
        <p className="text-sm text-ink-2">Public addresses. Nothing is known about who holds them.</p>
      </div>
      <List examples={PHOENIX_EXAMPLES} current={current} search={search} />
      <h3 className="label pb-4 pt-10">And four on Jupiter Perps</h3>
      <List examples={EXAMPLES} current={current} search={search} />
    </section>
  )
}
