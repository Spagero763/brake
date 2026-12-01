const UNIT = 1_000_000

/** Token base units (6 dp) as a plain number, for display and geometry only. */
export const toNumber = (units: bigint): number => Number(units) / UNIT

export const toUnits = (amount: number): bigint => BigInt(Math.round(amount * UNIT))

/** Text from a number field as base units, or null when it is not an amount. */
export function parseAmount(text: string): bigint | null {
  const value = Number(text)
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? toUnits(value) : null
}

const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const usd = (units: bigint): string => `$${money.format(toNumber(units))}`

export const usdNumber = (amount: number): string => `$${money.format(amount)}`

export const leverage = (times: number): string => `${Number(times.toFixed(1))}x`

export const cents = (price: number): string => `${(price * 100).toFixed(1)}c`

export function shortKey(key: { toBase58(): string } | string, size = 4): string {
  const text = typeof key === 'string' ? key : key.toBase58()
  return `${text.slice(0, size)}..${text.slice(-size)}`
}

const pad = (n: number) => String(n).padStart(2, '0')

/** hh:mm:ss, hours allowed to run past 24. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${pad(Math.floor(s / 3_600))}:${pad(Math.floor((s % 3_600) / 60))}:${pad(s % 60)}`
}

export function span(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s >= 172_800) return `${Math.round(s / 86_400)} days`
  if (s >= 7_200) return `${Math.round(s / 3_600)} hours`
  if (s >= 120) return `${Math.round(s / 60)} minutes`
  return `${s} seconds`
}

export const timeOfDay = (unix: number): string =>
  new Date(unix * 1_000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export const count = (n: number): string => whole.format(n)

/** Dollars without cents when there are none, as a limit is usually set. */
export const dollars = (amount: number): string => (Number.isInteger(amount) ? `$${whole.format(amount)}` : usdNumber(amount))

/** A result with its sign in front. To the dollar when `digits` is 0. */
export function signed(amount: number, digits: 0 | 2 = 2): string {
  const rounded = digits === 0 ? Math.round(amount) : Math.round(amount * 100) / 100
  const figure = (digits === 0 ? whole : money).format(Math.abs(rounded))
  return `${rounded < 0 ? '−' : rounded > 0 ? '+' : ''}$${figure}`
}

export const megabytes = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`

const UTC_DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const UTC_MINUTE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })

/** Histories are kept in UTC days, so their dates are shown in UTC too. */
export const utcDay = (unix: number): string => UTC_DAY.format(unix * 1_000)

export const utcMinute = (unix: number): string => UTC_MINUTE.format(unix * 1_000).replace(',', '')

const UTC_WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const UTC_CLOCK = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })

/** Wed 22 Oct */
export const utcWeekday = (unix: number): string => UTC_WEEKDAY.format(unix * 1_000).replace(',', '')

/** 19:05 */
export const utcClock = (unix: number): string => UTC_CLOCK.format(unix * 1_000)

/** 22 to 28 Oct 2025, or both dates in full when they do not share a month. */
export function utcSpan(from: number, to: number): string {
  const [day, ...rest] = utcDay(from).split(' ')
  const end = utcDay(to)
  return end.endsWith(rest.join(' ')) ? `${day} to ${end}` : `${utcDay(from)} to ${end}`
}

/** 1 Dec, for a date whose year goes without saying. */
export const utcDayMonth = (unix: number): string => utcDay(unix).split(' ').slice(0, 2).join(' ')
