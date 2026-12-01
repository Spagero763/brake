import { motion, useReducedMotion } from 'motion/react'
import { useLocation } from 'react-router-dom'
import { BRAKE } from '@/lib/motion'
import { LinkButton } from '@/ui/Button'

/** An address the site does not have. The request runs into the line like any other that is refused. */
export function NotFound() {
  const { pathname } = useLocation()
  const still = useReducedMotion()
  const asked = pathname.length > 28 ? `${pathname.slice(0, 26)}..` : pathname
  return (
    <div className="page pb-24 pt-[clamp(2rem,8vh,6rem)]">
      <p className="label">Refused: no such page</p>
      <h1 className="display mt-4 max-w-[14ch] text-[clamp(2.75rem,7vw,6.5rem)]">Nothing at this address.</h1>
      <div className="relative mt-[clamp(2rem,6vh,4rem)] h-16 max-w-[52rem] bg-well" aria-hidden>
        <span className="hatch-out absolute inset-y-0 left-[78%] right-0" />
        <motion.span
          className="hatch-refused num absolute inset-y-0 right-[22%] flex origin-right items-center overflow-hidden whitespace-nowrap bg-signal-wash px-3 text-[0.875rem] text-signal-ink outline outline-2 -outline-offset-1 outline-signal"
          initial={still ? false : { x: '-140%' }}
          animate={{ x: ['-140%', '0%', '-2.5%'], scaleX: [1, 0.94, 1] }}
          transition={{ duration: 0.7, times: [0, 0.55, 1], ease: ['linear', 'easeOut'], delay: 0.2 }}
        >
          <span className="bg-signal-wash px-1.5">{asked}</span>
        </motion.span>
        <motion.span
          className="absolute -inset-y-3 left-[78%] w-[3px] bg-signal"
          animate={still ? undefined : { x: [0, 0, 8, -3, 0] }}
          transition={{ duration: 0.9, times: [0, 0.63, 0.72, 0.86, 1], ease: BRAKE }}
        />
      </div>
      <p className="mt-8 max-w-[32rem] text-ink-2">The page you asked for is not part of this site. The three that are: the account, the replay, and the front page.</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <LinkButton to="/">Front page</LinkButton>
        <LinkButton to="/replay" look="line">
          Replay a wallet
        </LinkButton>
        <LinkButton to="/account" look="line">
          The account
        </LinkButton>
      </div>
    </div>
  )
}
