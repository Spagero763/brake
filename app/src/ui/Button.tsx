import type { ButtonHTMLAttributes } from 'react'
import { Link, type LinkProps } from 'react-router-dom'

type Look = 'solid' | 'line' | 'text'

const BASE =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium transition-[transform,background-color,color] duration-100 ease-out active:scale-x-[0.975] disabled:pointer-events-none disabled:opacity-35'

const LOOKS: Record<Look, string> = {
  solid: 'h-12 rounded-[2px] bg-ink px-6 text-ground hover:bg-black',
  line: 'h-12 rounded-[2px] border border-ink px-6 text-ink hover:bg-ink hover:text-ground',
  text: 'h-11 text-[0.9375rem] text-ink-2 underline decoration-rule-2 underline-offset-4 hover:text-ink hover:decoration-ink',
}

interface Extra {
  look?: Look
  /** Shown in place of the label while the chain is being asked. */
  busy?: boolean
}

export function Button({ look = 'solid', busy = false, className = '', children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & Extra) {
  // a solid button that cannot be pressed reads as a grey slab, so it rests in the outline every other unpressable button has
  const shown = look === 'solid' && disabled && !busy ? 'line' : look
  return (
    <button type="button" className={`${BASE} ${LOOKS[shown]} ${className}`} disabled={disabled || busy} {...rest}>
      {busy ? 'Sending' : children}
    </button>
  )
}

export function LinkButton({ look = 'solid', className = '', ...rest }: LinkProps & { look?: Look }) {
  return <Link className={`${BASE} ${LOOKS[look]} ${className}`} {...rest} />
}
