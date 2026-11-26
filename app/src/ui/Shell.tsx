import Lenis from 'lenis'
import { useReducedMotion } from 'motion/react'
import { useEffect } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { pageFor } from '@/meta'

/** Where the figures on each page come from. */
const GROUND: Record<string, string> = {
  '/': 'The account runs on a local copy, not on mainnet. The replay reads real mainnet history.',
  '/account': 'This page reads a local copy or Devnet, never mainnet.',
  '/replay': 'This page reads real Jupiter Perps history from mainnet. Nothing is signed.',
}

const LINKS = [
  { to: '/account', label: 'Account' },
  { to: '/replay', label: 'Replay' },
]

export function Wordmark() {
  return (
    <Link to="/" className="flex items-center gap-1.5" aria-label="Brake, home">
      <span className="display text-[1.375rem] leading-none tracking-[-0.03em]">Brake</span>
      <span className="h-5 w-[3px] bg-signal" aria-hidden />
    </Link>
  )
}

/** Weighted scrolling on the long page only; the account page scrolls natively. */
function useHeavyScroll(on: boolean) {
  const still = useReducedMotion()
  useEffect(() => {
    if (!on || still) return
    const lenis = new Lenis({ duration: 0.9, easing: (t) => 1 - (1 - t) ** 4 })
    let frame = requestAnimationFrame(function loop(time) {
      lenis.raf(time)
      frame = requestAnimationFrame(loop)
    })
    return () => {
      cancelAnimationFrame(frame)
      lenis.destroy()
    }
  }, [on, still])
}

export function Shell() {
  const { pathname } = useLocation()
  useHeavyScroll(pathname === '/')
  useEffect(() => {
    window.scrollTo(0, 0)
    document.title = pageFor(pathname).title
  }, [pathname])

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="page flex h-16 shrink-0 items-center justify-between">
        <Wordmark />
        <nav className="flex items-center gap-6 sm:gap-9" aria-label="Main">
          {LINKS.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              className={({ isActive }) => `flex h-11 items-center text-[0.9375rem] transition-colors ${isActive ? 'text-bone' : 'text-bone-2 hover:text-bone'}`}
            >
              {link.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="flex-1">
        <Outlet />
      </main>
      <footer className="page rule mt-24 flex flex-col gap-2 py-8 text-sm text-bone-2 sm:flex-row sm:items-center sm:justify-between">
        <span>Brake holds the money and enforces the three rules. Nothing here is audited.</span>
        <span className="num text-xs">{GROUND[pathname] ?? GROUND['/']}</span>
      </footer>
    </div>
  )
}
