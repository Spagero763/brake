import { AnimatePresence, motion } from 'motion/react'
import type { Entry, Tone } from '@/chain/feed'
import { timeOfDay } from '@/lib/format'
import { arrive } from '@/lib/motion'

const MARK: Record<Tone, string> = {
  plain: 'bg-line-2',
  risk: 'bg-risk',
  signal: 'bg-signal',
}

/** What happened to the account, newest first, read off its own changes of state. */
export function Feed({ entries }: { entries: Entry[] }) {
  return (
    <section aria-labelledby="feed">
      <h2 id="feed" className="label pb-4">
        Activity
      </h2>
      <ol>
        <AnimatePresence initial={false}>
          {entries.map((entry) => (
            <motion.li key={entry.id} className="rule grid origin-left grid-cols-[4.75rem_0.5rem_1fr] items-baseline gap-x-3 py-3 sm:grid-cols-[6rem_0.5rem_1fr]" layout="position" {...arrive(-20)}>
              <time className="num text-xs text-bone-3">{timeOfDay(entry.at)}</time>
              <span className={`size-1.5 translate-y-[-1px] ${MARK[entry.tone]}`} aria-hidden />
              <span className={`text-[0.9375rem] leading-snug ${entry.tone === 'signal' ? 'text-bone' : 'text-bone-2'}`}>{entry.text}</span>
            </motion.li>
          ))}
        </AnimatePresence>
        {entries.length === 0 && <li className="rule py-4 text-[0.9375rem] text-bone-2">Nothing yet. Every change to the account shows up here as it lands.</li>}
      </ol>
    </section>
  )
}
