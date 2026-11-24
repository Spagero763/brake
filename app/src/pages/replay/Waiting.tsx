import { useEffect, useState, type ReactNode } from 'react'
import { count, megabytes, shortKey } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Examples } from './Ask'
import { MAX_BYTES, QUIET_SECONDS, type Fault } from './protocol'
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

const TITLE = {
  asking: 'Asking Jupiter for the history.',
  receiving: 'Reading the history.',
  replaying: 'Running it under the limit.',
}

function figures(progress: Progress): string {
  if (progress.step === 'asking') return 'Nothing received yet'
  if (progress.step === 'replaying') return `${count(progress.fills)} fills`
  return progress.total === null ? `${megabytes(progress.received)} received` : `${megabytes(progress.received)} of ${megabytes(progress.total)}`
}

/** The fetch as it really goes: bytes in against the size Jupiter gave. There is no bar until there is a size. */
export function Loading({ wallet, progress, onStop }: { wallet: string; progress: Progress; onStop(): void }) {
  const elapsed = useElapsed(progress.since)
  const share = progress.step === 'replaying' ? 1 : progress.step === 'receiving' && progress.total ? Math.min(1, progress.received / progress.total) : 0
  const sized = progress.step === 'replaying' || (progress.step === 'receiving' && progress.total !== null)

  return (
    <section className="rule mt-[clamp(2rem,5vw,4rem)] pt-[clamp(2rem,5vw,4rem)]" aria-live="polite">
      <h1 className="display max-w-[16ch] text-[clamp(2.25rem,5.4vw,5.25rem)]">{TITLE[progress.step]}</h1>
      <div className="mt-[clamp(2rem,5vw,4rem)]" role="progressbar" aria-label="History received" aria-valuemin={0} aria-valuemax={100} aria-valuenow={sized ? Math.round(share * 100) : undefined}>
        <div className="relative flex h-14 items-end justify-between border-b border-line-2">
          {MARKS.map((mark) => (
            <span key={mark} className={`w-px bg-line-2 ${mark % 10 === 0 ? 'h-4' : mark % 5 === 0 ? 'h-2.5' : 'h-1.5'}`} />
          ))}
          <div className="absolute inset-y-0 left-0 bg-bone" style={{ width: `${share * 100}%` }} />
        </div>
        <div className="mt-3 flex items-baseline justify-between gap-6">
          <span className="num text-[clamp(1rem,1.5vw,1.375rem)] leading-none">{figures(progress)}</span>
          <span className="num text-sm text-bone-2">{elapsed.toFixed(1)} s</span>
        </div>
      </div>
      <div className="cols mt-[clamp(2rem,4vw,3.5rem)] gap-y-6">
        <p className="col-span-12 max-w-[34rem] leading-relaxed text-bone-2 md:col-span-7">
          Your browser is reading every fill of <span className="num text-bone">{shortKey(wallet)}</span> from Jupiter's public record, in one answer.{' '}
          {sized
            ? 'The track fills with what has arrived, measured against the size Jupiter gave.'
            : progress.step === 'asking'
              ? 'Jupiter puts the whole answer together before it sends the first byte, so the track stays empty until then. A long history is several megabytes.'
              : 'Jupiter did not say how large the answer is, so there is a count and no track.'}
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

function words(fault: Fault, wallet: string): Words {
  const who = <span className="num text-bone">{shortKey(wallet)}</span>
  switch (fault.kind) {
    case 'empty':
      return {
        title: 'No Jupiter Perps history here.',
        body: (
          <>
            Jupiter's record holds no fills for {who}. The address is a valid one, so it has either never traded perps there or trades from another wallet.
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
        title: 'Jupiter did not answer.',
        body: (
          <>
            Nothing came back for {QUIET_SECONDS} seconds, so the request for {who} was dropped. The record is public and sometimes slow.
          </>
        ),
        again: true,
      }
    case 'limited':
      return {
        title: 'Jupiter is turning requests away.',
        body: `It answered that this connection has asked too often.${fault.retryAfter !== null ? ` It asked for ${Math.ceil(fault.retryAfter)} seconds before the next try.` : ' Give it a minute.'}`,
        again: true,
      }
    case 'status':
      return { title: 'The history did not load.', body: `Jupiter answered with an error (HTTP ${fault.status}). Nothing was replayed.`, again: true }
    case 'unreachable':
      return { title: 'The history did not load.', body: 'The request did not reach Jupiter, or the connection dropped part way. Nothing was replayed.', again: true }
    case 'unreadable':
      return { title: 'The history could not be read.', body: 'Jupiter answered, but not in the shape this page reads. Nothing was replayed.', again: true }
  }
}

/** A history that could not be shown, and why. None of these is a refusal, so none is in the signal colour. */
export function Trouble({ wallet, fault, onAgain, search }: { wallet: string; fault: Fault; onAgain(): void; search(wallet: string): string }) {
  const { title, body, again } = words(fault, wallet)
  return (
    <section className="rule mt-[clamp(2rem,5vw,4rem)] pt-[clamp(2rem,5vw,4rem)]" role="alert">
      <h1 className="display max-w-[16ch] text-[clamp(2.25rem,5.4vw,5.25rem)]">{title}</h1>
      <p className="mt-6 max-w-[34rem] text-[clamp(1rem,1.25vw,1.1875rem)] leading-relaxed text-bone-2">{body}</p>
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
