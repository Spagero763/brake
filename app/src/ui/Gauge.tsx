import { AnimatePresence, motion } from 'motion/react'
import type { CSSProperties, ReactNode } from 'react'
import { usdNumber } from '@/lib/format'
import { BRAKE } from '@/lib/motion'
import { plain } from '@/lib/reasons'
import { EDGE } from './gauge/draw'
import { useGaugeCanvas, type GaugeSize } from './gauge/useGaugeCanvas'
import { Roll } from './Roll'

export interface GaugeRefusal {
  name: string
  code: number
  message: string
  /** The figures behind the refusal. */
  detail?: string
  /** "Refused" unless it is only foreseen. */
  verdict?: string
}

export interface GaugeProps {
  limit: number
  lost: number
  risk: number
  /** What a trade being considered would add to the money at risk. */
  ghost?: number
  /** A looser limit waiting out its delay. The track grows to show where it will be. */
  queued?: number | null
  refusal?: GaugeRefusal | null
  /** Holds the track to a fixed value so the limit line can be seen to move along it. */
  scale?: number
  size?: GaugeSize
  legend?: boolean
  /** Sits under the track at its start, opposite the refusal. */
  note?: ReactNode
  /** Keeps room under the track for a refusal to arrive into. Off where none can. */
  reserve?: boolean
}

/** Room kept under the track so a refusal arriving does not move the page. */
const BELOW = { hero: 'min-h-[11rem] sm:min-h-[7rem]', full: 'min-h-[8.5rem] sm:min-h-[7rem]', mini: '' }

const SWATCH = {
  lost: 'bg-ink',
  risk: 'hatch-risk outline outline-1 -outline-offset-1 outline-risk',
  room: 'outline outline-1 -outline-offset-1 outline-rule-2',
  limit: '!w-0.5 bg-signal',
}

function Key({ kind, label, value }: { kind: keyof typeof SWATCH; label: string; value: number }) {
  return (
    <div className={`flex min-w-[5.75rem] flex-col gap-1.5 sm:min-w-[7rem] ${kind === 'limit' ? 'text-signal' : ''}`}>
      <dt className={`label flex items-center gap-2 ${kind === 'limit' ? '!text-signal' : ''}`}>
        <span className={`size-2.5 ${SWATCH[kind]}`} aria-hidden />
        {label}
      </dt>
      <dd className="num text-[clamp(1rem,1.5vw,1.375rem)] leading-none">
        <Roll value={usdNumber(value)} />
      </dd>
    </div>
  )
}

/**
 * The limit as one long track. Lost is solid, at risk is hatched, room is
 * empty. A trade being considered shows as a ghost; one that would cross the
 * limit is caught at the line, and the line says why.
 */
export function Gauge({ limit, lost, risk, ghost = 0, queued = null, refusal = null, scale = 0, size = 'full', legend = true, note, reserve = true }: GaugeProps) {
  const canvas = useGaugeCanvas({ limit, lost, risk, ghost, queued, refused: refusal !== null, floor: scale }, size)
  const room = Math.max(0, limit - lost - risk)
  const waiting = queued !== null && queued > limit
  // the refusal hangs from the limit line wherever the line stands; left of the middle it hangs on the line's far side
  const stands = limit / Math.max(limit, queued ?? 0, scale, 1e-9)
  const inward = stands < 0.6
  const hang: CSSProperties = inward
    ? { marginLeft: `calc((100% - ${EDGE}px) * ${stands} - 1px)`, transformOrigin: 'left center' }
    : { marginRight: `calc((100% - ${EDGE}px) * ${1 - stands} + ${EDGE - 1}px)`, transformOrigin: 'right center' }
  const summary = `Lost ${usdNumber(lost)}, at risk ${usdNumber(risk)}, room ${usdNumber(room)} of a limit of ${usdNumber(limit)} in seven days.`

  return (
    <div role="img" aria-label={refusal ? `${summary} Refused: ${refusal.message}.` : summary}>
      {legend && (
        <div className="flex items-end justify-between gap-6 pb-3" style={{ paddingRight: EDGE - 2 }}>
          <dl className="flex flex-wrap gap-x-[clamp(1.25rem,4vw,3.5rem)] gap-y-3">
            <Key kind="lost" label="Lost" value={lost} />
            <Key kind="risk" label="At risk" value={risk} />
            <Key kind="room" label="Room" value={room} />
            {waiting && <Key kind="limit" label="Limit" value={limit} />}
          </dl>
          {/* the corner names whatever stands at the end of the track */}
          <div className={`flex flex-col items-end gap-1.5 ${waiting ? 'text-ink-2' : 'text-signal'}`}>
            <span className={`label whitespace-nowrap ${waiting ? '' : '!text-signal'}`}>{waiting ? 'Queued limit' : 'Limit, 7 days'}</span>
            <span className="num text-[clamp(1rem,1.5vw,1.375rem)] leading-none">
              <Roll value={usdNumber(waiting ? queued : limit)} />
            </span>
          </div>
        </div>
      )}
      <canvas ref={canvas} className="block w-full" />
      <div className={`flex flex-col gap-x-8 gap-y-3 ${inward ? '' : 'sm:flex-row sm:items-start sm:justify-between'} ${reserve ? BELOW[size] : ''}`}>
        <div className={`order-2 min-w-0 pt-2 empty:hidden ${inward ? '' : 'sm:order-1'}`}>{note}</div>
        <AnimatePresence>
          {refusal && (
            <motion.div
              key={refusal.name}
              className={`order-1 max-w-[24rem] shrink-0 border-signal pt-1 ${inward ? 'border-l-2 pl-3' : 'ml-auto border-r-2 pr-3 text-right sm:order-2'}`}
              style={hang}
              initial={{ opacity: 0, x: -18 }}
              animate={{ opacity: [0, 1, 1], x: [-18, 0, 0], scaleX: [1, 0.975, 1] }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={{ duration: 0.44, times: [0, 0.5, 1], ease: [BRAKE, 'easeOut'], delay: 0.1 }}
            >
              <p className="label !text-signal-ink">
                {refusal.verdict ?? 'Refused'}: {plain(refusal.name) ?? refusal.name}
              </p>
              <p className="mt-1.5 text-balance text-[0.9375rem] leading-snug text-ink first-letter:uppercase">{refusal.message}.</p>
              {refusal.detail && <p className="num mt-1.5 text-xs text-ink-2">{refusal.detail}</p>}
              <p className="num mt-1.5 text-[0.6875rem] text-ink-3">
                Brake / {refusal.name} {refusal.code}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}
