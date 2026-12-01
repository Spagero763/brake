import type { ReactNode } from 'react'

interface SectionProps {
  /** The part of the page the header links to. */
  id: string
  title: string
  intro?: ReactNode
  /** Set on a plate instead of the ground, for a part that is one instrument. */
  plate?: boolean
  children: ReactNode
}

/**
 * One part of the long page. Its head sits on a rule that ends in the limit
 * line's red, the title on the left and what it is about on the right.
 */
export function Section({ id, title, intro, plate = false, children }: SectionProps) {
  return (
    <section id={id} className={`border-b border-rule ${plate ? 'bg-plate' : ''}`}>
      <div className="page py-[clamp(3.5rem,9vh,7rem)]">
        <header className="cols relative gap-y-4 border-t border-ink pt-5">
          <span className="absolute -top-px right-0 h-4 w-[3px] bg-signal" aria-hidden />
          <h2 className="display col-span-12 text-[clamp(2.25rem,4.8vw,4.5rem)] lg:col-span-7">{title}</h2>
          {intro && <p className="col-span-12 max-w-[34rem] self-end text-[1.125rem] leading-normal text-ink-2 lg:col-span-5 lg:col-start-8">{intro}</p>}
        </header>
        <div className="mt-[clamp(2rem,5vh,3.5rem)]">{children}</div>
      </div>
    </section>
  )
}
