import Lenis from 'lenis'
import { useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { PROOF } from '@/data/proof'
import { pageFor } from '@/meta'

/** Where the figures on each page come from. */
const GROUND: Record<string, string> = {
  '/': 'The account runs on a local copy, not on mainnet. The replays read real mainnet history.',
  '/account': 'This page reads a local copy or Devnet, never mainnet.',
  '/replay': 'This page reads real trade history from mainnet. Nothing is signed.',
}

/** Parts of the long page, in the order they are met. */
const PARTS = [
  { to: '/#who', label: 'Who loses' },
  { to: '/#rules', label: 'How it works' },
  { to: '/#keys', label: 'Funded accounts' },
  { to: '/#inside', label: 'Inside' },
  { to: '/#proof', label: 'Proof' },
]

export function Wordmark() {
  return (
    <Link to="/" className="flex items-center gap-[5px]" aria-label="Brake, home">
      <span className="display text-[1.75rem] font-extrabold leading-none tracking-[-0.02em]">Brake</span>
      <span className="h-[1.375rem] w-[3px] bg-signal" aria-hidden />
    </Link>
  )
}

/** Weighted scrolling on the long page only; the account page scrolls natively. */
function useHeavyScroll(on: boolean) {
  const still = useReducedMotion()
  useEffect(() => {
    if (!on || still) return
    const lenis = new Lenis({ duration: 0.9, easing: (t) => 1 - (1 - t) ** 4, anchors: { offset: -72 } })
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

/** True once the page has moved under the header. */
function useScrolled(): boolean {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const read = () => setScrolled(window.scrollY > 8)
    read()
    window.addEventListener('scroll', read, { passive: true })
    return () => window.removeEventListener('scroll', read)
  }, [])
  return scrolled
}

function Header() {
  const scrolled = useScrolled()
  const link = 'flex h-11 items-center text-[0.9375rem] text-ink-2 transition-colors hover:text-ink'
  return (
    <header
      className={`sticky top-0 z-40 border-b transition-[background-color,border-color] duration-200 ${
        scrolled ? 'border-rule bg-ground/90 backdrop-blur-md' : 'border-transparent bg-ground/0'
      }`}
    >
      <div className="page flex h-(--header) items-center justify-between gap-6">
        <Wordmark />
        <nav className="hidden items-center gap-7 lg:flex" aria-label="On this page">
          {PARTS.map((part) => (
            <Link key={part.to} to={part.to} className={link}>
              {part.label}
            </Link>
          ))}
        </nav>
        <nav className="flex items-center gap-5" aria-label="Main">
          <NavLink to="/account" className={({ isActive }) => `${link} max-sm:hidden ${isActive ? '!text-ink' : ''}`}>
            Account
          </NavLink>
          <Link
            to="/#try"
            className="flex h-9 items-center rounded-[2px] bg-ink px-4 text-[0.9375rem] font-medium text-ground transition-transform duration-100 ease-out hover:bg-black active:scale-x-[0.975]"
          >
            Try your history
          </Link>
        </nav>
      </div>
    </header>
  )
}

const FOOT = 'flex h-11 items-center text-[0.9375rem] underline decoration-rule-2 underline-offset-4 hover:decoration-ink'

function Footer({ pathname }: { pathname: string }) {
  return (
    <footer className="bg-ink text-ground">
      <div className="page cols gap-y-10 py-[clamp(3rem,7vh,5rem)]">
        <p className="display col-span-12 max-w-[16ch] text-[clamp(2rem,4.2vw,3.75rem)] lg:col-span-7">
          It cannot lose more than the limit you set
          <span className="ml-[0.12em] inline-block h-[0.72em] w-[0.09em] translate-y-[0.04em] bg-signal" aria-hidden />
        </p>
        <div className="col-span-12 flex flex-col justify-end gap-5 lg:col-span-5">
          <p className="max-w-[30rem] text-[0.9375rem] leading-relaxed text-ground/70">
            Brake holds the money and enforces the rules. It binds an account, not a person. Nothing here is audited. {GROUND[pathname] ?? GROUND['/']}
          </p>
          <nav className="flex flex-wrap gap-x-7" aria-label="More">
            <Link to="/account" className={FOOT}>
              Account
            </Link>
            <Link to="/replay" className={FOOT}>
              Replay a wallet
            </Link>
            <a href={PROOF.repository} target="_blank" rel="noreferrer" className={FOOT}>
              Source code
            </a>
          </nav>
        </div>
      </div>
    </footer>
  )
}

export function Shell() {
  const { pathname, hash } = useLocation()
  useHeavyScroll(pathname === '/')
  useEffect(() => {
    document.title = pageFor(pathname).title
    const part = hash ? document.getElementById(hash.slice(1)) : null
    if (part) part.scrollIntoView()
    else window.scrollTo(0, 0)
  }, [pathname, hash])

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="flex-1">
        <Outlet />
      </main>
      <Footer pathname={pathname} />
    </div>
  )
}
