import type { ButtonHTMLAttributes } from 'react'
import { Link, type LinkProps } from 'react-router-dom'

type Look = 'solid' | 'line' | 'text'

const BASE =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium transition-transform duration-100 ease-out active:scale-x-[0.975] disabled:pointer-events-none disabled:opacity-35'

const LOOKS: Record<Look, string> = {
  solid: 'h-12 bg-bone px-6 text-ground hover:bg-white',
  line: 'h-12 border border-line-2 px-6 text-bone hover:border-bone',
  text: 'h-11 text-[0.9375rem] text-bone-2 underline decoration-line-2 underline-offset-4 hover:text-bone hover:decoration-bone',
}

interface Extra {
  look?: Look
  /** Shown in place of the label while the chain is being asked. */
  busy?: boolean
}

export function Button({ look = 'solid', busy = false, className = '', children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & Extra) {
  return (
    <button type="button" className={`${BASE} ${LOOKS[look]} ${className}`} disabled={disabled || busy} {...rest}>
      {busy ? 'Sending' : children}
    </button>
  )
}

export function LinkButton({ look = 'solid', className = '', ...rest }: LinkProps & { look?: Look }) {
  return <Link className={`${BASE} ${LOOKS[look]} ${className}`} {...rest} />
}
