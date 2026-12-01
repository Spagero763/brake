import { AnimatePresence, motion } from 'motion/react'
import type { ReactNode } from 'react'
import { arrive } from '@/lib/motion'
import { plain } from '@/lib/reasons'

interface RefusalProps {
  /** "Refused" once a program has answered, "Would be refused" while it is only foreseen. */
  verdict: string
  /** The program that said no. */
  by: string
  name: string
  code: number | null
  message: string
  /** What follows from it, or the figures behind it. */
  children?: ReactNode
}

/** A refusal: what it is in plain words, the program's own sentence, then its error name and number. */
export function Refusal({ verdict, by, name, code, message, children }: RefusalProps) {
  const words = plain(name)
  return (
    <motion.div className="origin-left border-l-2 border-signal pl-4" role="status" {...arrive(-16)}>
      <p className="label !text-signal-ink">{words ? `${verdict}: ${words}` : verdict}</p>
      <p className="mt-1.5 text-[0.9375rem] leading-snug first-letter:uppercase">{message}.</p>
      {children && <p className="mt-1.5 text-sm text-ink-2">{children}</p>}
      <p className="num mt-1.5 text-[0.6875rem] text-ink-3">
        {by} / {name} {code ?? ''}
      </p>
    </motion.div>
  )
}

/** Something that is not a refusal: the chain could not be reached, a signature was declined. */
export function Fault({ message }: { message: string | null }) {
  return (
    <AnimatePresence>
      {message && (
        <motion.p className="origin-left border-l border-rule-2 pl-4 text-sm text-ink-2" role="alert" {...arrive(-16)}>
          {message}
        </motion.p>
      )}
    </AnimatePresence>
  )
}
