import { AnimatePresence, motion, useAnimate, useReducedMotion } from 'motion/react'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { usdNumber } from '@/lib/format'
import { BRAKE } from '@/lib/motion'
import { plain } from '@/lib/reasons'
import { useWidth } from '@/lib/useWidth'
import { EDGE } from './gauge/draw'
import { REACH, trackHeight, useGaugeCanvas, type GaugeSize } from './gauge/useGaugeCanvas'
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

/** Something sent to the chain, played on the track as a block the size of what it asked for. */
export interface Strike {
  /** A new number plays the block once. */
  id: number
  amount: number
  /** It ran into the limit line and was thrown back. Otherwise it seats against what is there. */
  refused: boolean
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
  /** The usual readouts, none, or readouts of the caller's own. */
  legend?: boolean | ReactNode
  /** Sits under the track at its start, opposite the refusal. */
  note?: ReactNode
  /** Keeps room under the track for a refusal to arrive into. Off where none can. */
  reserve?: boolean
  /** New risk is barred for now: amber bars sweep the room that is left. */
  locked?: boolean
  strike?: Strike | null
  /** Where the money at risk is, in the order it lies along the track. Drawn as divisions of the hatch. */
  parts?: number[]
  /** What lies past the limit line, on a track that reaches further than the limit. */
  beyond?: ReactNode
  /** Under 1 slows the lengths down, for a gauge that is watched from a distance. */
  tempo?: number
  /** Read out in place of the usual summary. */
  label?: string
}

/**
 * Room kept under the track so a refusal arriving does not move the page. On a phone the form
 * that asks sits below the gauge, and a band kept empty there reads as a hole in the page.
 */
const BELOW = { hero: 'min-h-[11rem] sm:min-h-[7rem]', full: 'sm:min-h-[7rem]', mini: '' }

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
 * limit is caught at the line, and the line says why. One that was sent runs
 * the track as a block: it seats, or it meets the line and is thrown back.
 */
export function Gauge({
  limit,
  lost,
  risk,
  ghost = 0,
  queued = null,
  refusal = null,
  scale = 0,
  size = 'full',
  legend = true,
  note,
  reserve = true,
  locked = false,
  strike = null,
  parts,
  beyond,
  tempo = 1,
  label,
}: GaugeProps) {
  const [knock, setKnock] = useState(0)
  const canvas = useGaugeCanvas({ limit, lost, risk, ghost, queued, refused: refusal !== null, floor: scale, locked, knock }, size, tempo)
  const [frame, width] = useWidth<HTMLDivElement>()
  const [block, animate] = useAnimate<HTMLDivElement>()
  const still = useReducedMotion()
  const room = Math.max(0, limit - lost - risk)
  const waiting = queued !== null && queued > limit
  // the refusal hangs from the limit line wherever the line stands; left of the middle it hangs on the line's far side
  const whole = Math.max(limit, queued ?? 0, scale, 1e-9)
  const stands = limit / whole
  const inward = stands < 0.6
  const hang: CSSProperties = inward
    ? { marginLeft: `calc((100% - ${EDGE}px) * ${stands} - 1px)`, transformOrigin: 'left center' }
    : { marginRight: `calc((100% - ${EDGE}px) * ${1 - stands} + ${EDGE - 1}px)`, transformOrigin: 'right center' }
  const summary = `Lost ${usdNumber(lost)}, at risk ${usdNumber(risk)}, room ${usdNumber(room)} of a limit of ${usdNumber(limit)} in seven days.`
  const span = Math.max(0, width - EDGE)
  const at = (value: number) => (value / whole) * span
  const line = at(limit)

  useEffect(() => {
    const node = block.current
    if (!strike || !node || span === 0 || still) return
    const red = node.firstElementChild!
    // wide enough to be seen, never so wide that it has nowhere to run
    const wide = Math.max(16, Math.min(at(strike.amount), line * 0.6))
    const stop = line - wide
    let live = true
    node.style.width = `${wide}px`

    const run = async () => {
      // set back at once: the last block was left where it was thrown, and would otherwise straighten up on its way in
      void animate(red, { opacity: 0 }, { duration: 0 })
      await animate(node, { x: -wide - 24, y: 0, rotate: 0, scale: 1, scaleX: 1, opacity: 1 }, { duration: 0 })
      if (!live) return
      if (!strike.refused) {
        const seat = Math.min(at(lost + risk), stop)
        await animate(node, { x: [-wide - 24, seat, seat], scaleX: [1, 0.96, 1] }, { duration: 0.55, times: [0, 0.55, 1], ease: [BRAKE, 'easeOut'] })
        // the track takes the block into the money at risk, so the copy on top of it goes
        return void animate(node, { opacity: [1, 1, 0] }, { duration: 0.35, times: [0, 0.5, 1] })
      }
      await animate(node, { x: [-wide - 24, stop] }, { duration: 0.36, ease: 'linear' })
      if (!live) return
      setKnock((count) => count + 1)
      void animate(red, { opacity: 1 }, { duration: 0.08 })
      await animate(node, { x: [stop, stop - 14, stop - 5], scaleX: [0.88, 1.02, 1] }, { duration: 0.4, ease: 'easeOut' })
      if (!live) return
      void animate(node, { x: [stop - 5, stop - 96, stop - 150], y: [0, -40, -14], rotate: [0, -9, -18], opacity: [1, 1, 0] }, { duration: 0.6, times: [0, 0.5, 1], ease: 'easeOut' })
    }
    void run()
    return () => {
      live = false
    }
    // a strike is played once, from where the books stood when it arrived
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strike?.id, span === 0])

  // where one venue's money ends and the next one's begins
  const seams: number[] = []
  let reached = lost
  for (const part of parts?.slice(0, -1) ?? []) {
    reached += part
    if (part > 0 && reached < lost + risk - whole * 0.004) seams.push(reached)
  }

  return (
    <div role="img" aria-label={label ?? (refusal ? `${summary} Refused: ${refusal.message}.` : summary)}>
      {legend === true ? (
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
      ) : (
        legend
      )}
      <div ref={frame} className="relative">
        <canvas ref={canvas} className="block w-full" />
        <div className="pointer-events-none absolute left-0" style={{ top: REACH[size], height: trackHeight(size, width), width: span }} aria-hidden>
          {seams.map((seam, i) => (
            <span key={i} className="braked absolute inset-y-0 w-[2px] bg-risk" style={{ left: at(seam), transition: 'left 420ms var(--ease-brake)' }} />
          ))}
          {beyond && span > 0 && (
            <div className="hatch-out braked absolute inset-y-0 flex items-center overflow-hidden border-y border-rule" style={{ left: line + 5, right: 0, transition: 'left 420ms var(--ease-brake)' }}>
              {beyond}
            </div>
          )}
          <div ref={block} className="hatch-risk absolute left-0 top-0 h-full origin-right bg-risk-wash opacity-0 outline outline-[1.5px] -outline-offset-1 outline-risk">
            <div className="hatch-refused absolute inset-0 bg-signal-wash opacity-0 outline outline-2 -outline-offset-1 outline-signal" />
          </div>
        </div>
      </div>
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
