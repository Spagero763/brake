import type { ReactNode } from 'react'
import { Roll } from '@/ui/Roll'

/** One figure of a preview, on its own hairline. */
export function Line({ label, children, lead = false }: { label: string; children: ReactNode; lead?: boolean }) {
  return (
    <div className="rule flex items-baseline justify-between gap-6 py-3">
      <dt className="text-[0.9375rem] text-ink-2">{label}</dt>
      <dd className={`num text-right ${lead ? 'text-[1.375rem] leading-none' : 'text-[0.9375rem]'}`}>{children}</dd>
    </div>
  )
}

const SWATCH = {
  none: '',
  lost: 'bg-ink',
  risk: 'hatch-risk outline outline-1 -outline-offset-1 outline-risk',
  wait: 'bg-wait',
}

/** A figure with what it is called above it, as the gauge sets its own. */
export function Readout({ label, value, mark = 'none' }: { label: string; value: string; mark?: keyof typeof SWATCH }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <dt className="label flex items-center gap-2">
        {mark !== 'none' && <span className={`size-2.5 shrink-0 ${SWATCH[mark]}`} aria-hidden />}
        {label}
      </dt>
      <dd className="num text-[clamp(1rem,1.5vw,1.375rem)] leading-none">
        <Roll value={value} />
      </dd>
    </div>
  )
}

const EDGE = {
  lost: 'border-ink',
  risk: 'border-risk',
  wait: 'border-wait',
  refusal: 'border-signal',
}

interface NoticeProps {
  /** The colour of what it is about: money lost, money at risk, a wait, a refusal. */
  tone: keyof typeof EDGE
  title: string
  children: ReactNode
  /** The one thing to do about it. */
  action?: ReactNode
}

/** A state of the account that needs saying in full, with the one action that answers it. */
export function Notice({ tone, title, children, action }: NoticeProps) {
  return (
    <div className={`border-l-2 pl-4 ${EDGE[tone]}`} role="status">
      <p className={`label ${tone === 'refusal' ? '!text-signal-ink' : tone === 'wait' ? '!text-wait-ink' : '!text-ink'}`}>{title}</p>
      <p className="mt-1.5 max-w-[38rem] text-[0.9375rem] leading-snug">{children}</p>
      {action && <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">{action}</div>}
    </div>
  )
}
