import { accountUrl, transactionUrl } from '@/lib/explorer'
import { shortKey } from '@/lib/format'

interface AddressProps {
  /** A wallet or account address, or a transaction signature. */
  value: string
  kind?: 'account' | 'transaction'
  /** What it is, read out in place of the letters. */
  name?: string
  /** Where it opens, when that is not the mainnet explorer. */
  href?: string
  className?: string
}

/** An address is never set out in full on a page. It is a short pill that opens the explorer. */
export function Address({ value, kind = 'account', name, href, className = '' }: AddressProps) {
  const short = shortKey(value)
  return (
    <a
      href={href ?? (kind === 'account' ? accountUrl(value) : transactionUrl(value))}
      target="_blank"
      rel="noreferrer"
      aria-label={`${name ?? (kind === 'account' ? 'Address' : 'Transaction')} ${short}, opens the explorer`}
      className={`num group inline-flex h-6 items-center gap-1 rounded-full border border-rule-2 bg-plate px-2 align-baseline text-[0.75rem] leading-none text-ink transition-colors hover:border-ink ${className}`}
    >
      {short}
      <svg viewBox="0 0 8 8" className="size-2 transition-transform duration-150 ease-brake group-hover:translate-x-px group-hover:-translate-y-px" aria-hidden>
        <path d="M1.5 6.5 6.5 1.5M2.5 1.5h4v4" fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    </a>
  )
}
