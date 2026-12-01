/** What a page calls itself in the tab and in a shared link. The build writes one HTML file per page from these. */
export interface PageMeta {
  path: string
  title: string
  description: string
}

export const PAGES: PageMeta[] = [
  {
    path: '/',
    title: 'Brake: an account that cannot lose more than its weekly limit',
    description: 'An account on Phoenix that cannot lose more than the weekly limit you set. Set it for yourself, or fund it for someone else. The rule is enforced by the program that holds the money.',
  },
  {
    path: '/account',
    title: 'The account | Brake',
    description: 'Set a weekly loss limit and a leverage cap, then trade inside them on a local copy of the chain. The program refuses whatever would break them.',
  },
  {
    path: '/replay',
    title: 'Replay a wallet under a limit | Brake',
    description: "Paste any Solana wallet. Its real perps history on Phoenix or Jupiter is run through a weekly loss limit and a 24 hour lock: what would have been refused, and what that would have changed.",
  },
]

export const pageFor = (path: string): PageMeta => PAGES.find((page) => page.path === path) ?? PAGES[0]
