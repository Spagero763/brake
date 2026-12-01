import { useEffect, useState, type ReactNode } from 'react'
import { count, megabytes, shortKey } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Examples } from './Ask'
import { MAX_BYTES, QUIET_SECONDS, VENUE_NAME, type Fault, type Part, type Venue } from './protocol'
import type { Progress } from './useReplay'

const MARKS = Array.from({ length: 41 }, (_, i) => i)

function useElapsed(since: number): number {
  const [now, setNow] = useState(since)
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 100)
    return () => clearInterval(timer)
  }, [])
  return Math.max(0, (now - since) / 1_000)
}

function title(progress: Progress): string {
  switch (progress.step) {
    case 'looking':
      return 'Looking for the wallet on Phoenix and on Jupiter.'
    case 'asking':
      return `Asking ${VENUE_NAME[progress.venue]} for the history.`
    case 'receiving':
      return 'Reading the history.'
    case 'paging':
      return 'Reading the history from Phoenix.'
    case 'pausing':
      return 'Phoenix asked for a pause.'
    case 'replaying':
      return 'Running it under the limit.'
  }
}

const PART: Record<Part, string> = { trades: 'fills', collateral: 'deposits and withdrawals', funding: 'funding payments', account: 'the account itself' }
/** Phoenix gives no size ahead of time, so the track fills by which of the four parts is being read. */
const REACHED: Record<Part, number> = { trades: 0.2, collateral: 0.5, funding: 0.75, account: 0.92 }

function figures(progress: Progress): string {
  if (progress.step === 'looking' || progress.step === 'asking') return 'Nothing received yet'
  if (progress.step === 'replaying') return `${count(progress.fills)} fills`
  if (progress.step === 'paging') return progress.part === 'account' ? 'Reading the account itself' : `${count(progress.rows)} ${PART[progress.part]}, ${count(progress.requests)} requests`
  if (progress.step === 'pausing') return `Waiting ${Math.ceil(progress.seconds)} seconds`
  return progress.total === null ? `${megabytes(progress.received)} received` : `${megabytes(progress.received)} of ${megabytes(progress.total)}`
}

/** The fetch as it really goes: bytes in against the size Jupiter gave. There is no bar until there is a size. */
export function Loading({ wallet, progress, onStop }: { wallet: string; progress: Progress; onStop(): void }) {
  const elapsed = useElapsed(progress.since)
  const share =
    progress.step === 'replaying' ? 1 : progress.step === 'paging' ? REACHED[progress.part] : progress.step === 'receiving' && progress.total ? Math.min(1, progress.received / progress.total) : 0
  const paged = progress.step === 'paging' || progress.step === 'pausing' || (progress.step === 'asking' && progress.venue === 'phoenix')
  const sized = progress.step === 'replaying' || progress.step === 'paging' || (progress.step === 'receiving' && progress.total !== null)

  return (
    <section className="rule mt-[clamp(2rem,5vw,4rem)] pt-[clamp(2rem,5vw,4rem)]" aria-live="polite">
      <h1 className="display max-w-[16ch] text-[clamp(2.25rem,5.4vw,5.25rem)]">{title(progress)}</h1>
      <div className="mt-[clamp(2rem,5vw,4rem)]" role="progressbar" aria-label="History received" aria-valuemin={0} aria-valuemax={100} aria-valuenow={sized ? Math.round(share * 100) : undefined}>
        <div className="relative flex h-14 items-end justify-between border-b border-rule-2">
          {MARKS.map((mark) => (
            <span key={mark} className={`w-px bg-rule-2 ${mark % 10 === 0 ? 'h-4' : mark % 5 === 0 ? 'h-2.5' : 'h-1.5'}`} />
          ))}
          <div className="absolute inset-y-0 left-0 bg-ink" style={{ width: `${share * 100}%` }} />
        </div>
        <div className="mt-3 flex items-baseline justify-between gap-6">
          <span className="num text-[clamp(1rem,1.5vw,1.375rem)] leading-none">{figures(progress)}</span>
          <span className="num text-sm text-ink-2">{elapsed.toFixed(1)} s</span>
        </div>
      </div>
      <div className="cols mt-[clamp(2rem,4vw,3.5rem)] gap-y-6">
        <p className="col-span-12 max-w-[34rem] leading-relaxed text-ink-2 md:col-span-7">
          {progress.step === 'looking' ? (
            <>
              Your browser is asking both venues whether <span className="num text-ink">{shortKey(wallet)}</span> has traded there. Where it has traded on both, Phoenix is shown first.
            </>
          ) : paged ? (
            <>
              Your browser is reading <span className="num text-ink">{shortKey(wallet)}</span> from Phoenix's public record a page at a time: fills, deposits and withdrawals,
              funding, then the account itself. It asks about once a second, which is as fast as the venue allows.
            </>
          ) : (
            <>
              Your browser is reading every fill of <span className="num text-ink">{shortKey(wallet)}</span> from Jupiter's public record, in one answer.{' '}
              {sized
                ? 'The track fills with what has arrived, measured against the size Jupiter gave.'
                : progress.step === 'asking'
                  ? 'Jupiter puts the whole answer together before it sends the first byte, so the track stays empty until then. A long history is several megabytes.'
                  : 'Jupiter did not say how large the answer is, so there is a count and no track.'}
            </>
          )}
        </p>
        <div className="col-span-12 md:col-span-5 md:text-right">
          <Button look="text" onClick={onStop}>
            Stop
          </Button>
        </div>
      </div>
    </section>
  )
}

interface Words {
  title: string
  body: ReactNode
  again: boolean
}

function words(fault: Fault, wallet: string, venue: Venue | null): Words {
  const who = <span className="num text-ink">{shortKey(wallet)}</span>
  const place = venue ? VENUE_NAME[venue] : 'The venue'
  const short = venue === 'phoenix' ? 'Phoenix' : venue === 'jupiter' ? 'Jupiter' : 'The venue'
  switch (fault.kind) {
    case 'empty':
      return venue === null
        ? {
            title: 'No perps history here.',
            body: (
              <>
                Neither Phoenix nor Jupiter Perps holds a fill for {who}. The address is a valid one, so it has either never traded perps on them or trades from another
                wallet.
              </>
            ),
            again: false,
          }
        : {
            title: `No ${place} history here.`,
            body: (
              <>
                {short}'s record holds no fills for {who}. The address is a valid one, so it has either never traded perps there or trades from another wallet.
              </>
            ),
            again: false,
          }
    case 'too-large':
      return {
        title: 'This history is too large to replay here.',
        body: (
          <>
            {fault.bytes !== null ? (
              <>
                Jupiter's answer for {who} is {megabytes(fault.bytes)}.
              </>
            ) : fault.fills !== null ? (
              <>
                {who} has {count(fault.fills)} fills, more than Jupiter sends in one answer.
              </>
            ) : (
              <>Jupiter's answer for {who} kept coming.</>
            )}{' '}
            The page stops at {megabytes(MAX_BYTES)}, so that it cannot stall a phone, and it will not replay part of a history: a cut history shows closes whose opens
            are missing.
          </>
        ),
        again: false,
      }
    case 'silent':
      return {
        title: `${short} did not answer.`,
        body: (
          <>
            Nothing came back for {QUIET_SECONDS} seconds, so the request for {who} was dropped. The record is public and sometimes slow.
          </>
        ),
        again: true,
      }
    case 'limited':
      return {
        title: `${short} is turning requests away.`,
        body: `It answered that this connection has asked too often.${fault.retryAfter !== null ? ` It asked for ${Math.ceil(fault.retryAfter)} seconds before the next try.` : ' Give it a minute.'}`,
        again: true,
      }
    case 'status':
      return { title: 'The history did not load.', body: `${short} answered with an error (HTTP ${fault.status}). Nothing was replayed.`, again: true }
    case 'unreachable':
      return { title: 'The history did not load.', body: `The request did not reach ${short === 'The venue' ? 'the venue' : short}, or the connection dropped part way. Nothing was replayed.`, again: true }
    case 'unreadable':
      return { title: 'The history could not be read.', body: `${short} answered, but not in the shape this page reads. Nothing was replayed.`, again: true }
  }
}

/** A history that could not be shown, and why. None of these is a refusal, so none is in the signal colour. */
export function Trouble({ wallet, venue, fault, onAgain, search }: { wallet: string; venue: Venue | null; fault: Fault; onAgain(): void; search(wallet: string): string }) {
  const { title, body, again } = words(fault, wallet, venue)
  return (
    <section className="rule mt-[clamp(2rem,5vw,4rem)] pt-[clamp(2rem,5vw,4rem)]" role="alert">
      <h1 className="display max-w-[16ch] text-[clamp(2.25rem,5.4vw,5.25rem)]">{title}</h1>
      <p className="mt-6 max-w-[34rem] text-[clamp(1rem,1.25vw,1.1875rem)] leading-relaxed text-ink-2">{body}</p>
      {again && (
        <Button className="mt-6" onClick={onAgain}>
          Try again
        </Button>
      )}
      <div className="mt-[clamp(3rem,6vw,5.5rem)]">
        <Examples current={wallet} search={search} />
      </div>
    </section>
  )
}
