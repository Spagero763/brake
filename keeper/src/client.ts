import { KEEPER_URL } from './env'

/** Calls the running keeper's control endpoint. */
export async function keeper<T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${KEEPER_URL}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Error(`no keeper at ${KEEPER_URL}; start it with pnpm keeper`)
  })
  const value = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(value.error ?? `keeper answered ${response.status}`)
  return value
}

export interface PriceStatus {
  sol: number
  usdc: number
  mode: string
}

export interface MarketSummary {
  address: string
  name: string
  end: number
  yesPrice: number
  resolved: boolean
  winner: 'yes' | 'no' | null
}
