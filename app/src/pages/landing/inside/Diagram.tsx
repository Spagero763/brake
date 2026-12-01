import type { CSSProperties, ReactNode } from 'react'
import { booksAt, type Flow, type Leg } from './flows'
import { along, ENDS, upTo, type Box, type ConnectorId, type Layout, type NodeId, type Point } from './layout'

/** How far through its run a leg hits the limit line, when it is one that is refused. */
const HIT = 0.45
/** Seconds a part stays lit after something reaches it, and how long of that it is struck solid. */
const LIT = 1.3
const STRUCK = 0.3
/** Seconds the path a mark took stays drawn behind it. */
const TRAIL = 0.9

const brake = (t: number) => 1 - (1 - t) ** 4

interface Travel {
  /** The path covered so far, from where the leg set out. */
  path: Point[]
  marks: Point[]
  hot: boolean
  /** 1 while travelling, falling to 0 once it has arrived. */
  fresh: number
}

/** Where a leg is at this moment. Money travels as three marks, an instruction or a read as one. */
function travel(leg: Leg, layout: Layout, time: number): Travel | null {
  const u = (time - leg.at) / leg.takes
  const after = time - leg.at - leg.takes
  if (u <= 0 || after > TRAIL) return null
  const drawn = layout.connectors[leg.on]
  const points = leg.back ? [...drawn].reverse() : drawn
  const shareAt = (v: number, lag: number) => {
    if (!leg.refused) return brake(Math.min(1, v))
    const reach = layout.limitOnMove - lag * 0.6
    return v < HIT ? (v / HIT) * reach : reach * (1 - brake(Math.min(1, (v - HIT) / (1 - HIT))))
  }
  const many = leg.kind === 'money' ? 3 : 1
  const marks: Point[] = []
  for (let i = 0; i < many; i++) {
    const v = u - i * 0.075
    if (v > 0 && v < 1) marks.push(along(points, shareAt(v, i * 0.075)))
  }
  return { path: upTo(points, shareAt(u, 0)), marks, hot: Boolean(leg.refused) && u >= HIT, fresh: after <= 0 ? 1 : 1 - after / TRAIL }
}

/** The knock a refusal gives the limit line: a few units out, then back, dying away. */
function knock(since: number): number {
  return since < 0 || since > 0.7 ? 0 : 10 * Math.exp(-6 * since) * Math.cos(20 * since)
}

/** How lately something reached each part: seconds since, for the parts a leg has arrived at or is leaving. */
function reached(flow: Flow, time: number): Partial<Record<NodeId, number>> {
  const found: Partial<Record<NodeId, number>> = {}
  const note = (node: NodeId, since: number) => {
    if (since >= 0 && since < LIT && (found[node] === undefined || since < found[node])) found[node] = since
  }
  for (const leg of flow.legs) {
    const [from, to] = leg.back ? [ENDS[leg.on][1], ENDS[leg.on][0]] : ENDS[leg.on]
    if (time >= leg.at && time < leg.at + leg.takes) note(from, STRUCK)
    // a refused leg never arrives: it comes back to where it set out
    note(leg.refused ? from : to, time - leg.at - leg.takes)
  }
  return found
}

const place = ([x, y, width, height]: Box, layout: Layout): CSSProperties => ({
  left: `${(x / layout.width) * 100}%`,
  top: `${(y / layout.height) * 100}%`,
  width: `${(width / layout.width) * 100}%`,
  height: `${(height / layout.height) * 100}%`,
})

interface NodeProps {
  id: NodeId
  layout: Layout
  title: string
  /** Seconds since something reached it, if lately. */
  since: number | undefined
  /** Something else is lit, so this one steps back. */
  quiet: boolean
  dashed?: boolean
  hot?: boolean
  children: ReactNode
}

function Node({ id, layout, title, since, quiet, dashed = false, hot = false, children }: NodeProps) {
  const struck = since !== undefined && since < STRUCK
  const edge = hot ? 'border-signal' : since !== undefined ? 'border-ink' : dashed ? 'border-rule-2 border-dashed' : 'border-ink'
  return (
    <div
      className={`absolute flex flex-col justify-center gap-[0.35em] border px-[0.9em] py-[0.5em] transition-[background-color,color,opacity] duration-150 ${edge} ${
        struck ? 'bg-ink text-ground [&_p]:text-ground' : dashed ? 'hatch-out bg-plate' : 'bg-plate'
      } ${since !== undefined ? 'outline outline-2 outline-ink' : ''} ${quiet ? 'opacity-55' : ''}`}
      style={place(layout.nodes[id], layout)}
    >
      <p className="display text-[1.35em] leading-none">{title}</p>
      {children}
    </div>
  )
}

const Sub = ({ children }: { children: ReactNode }) => <p className="text-[0.92em] leading-[1.25] text-ink-2 transition-colors duration-150">{children}</p>

/** A share of the limit as a bar. Shapes only, no figures. */
function Bar({ parts, label }: { parts: { share: number; look: string }[]; label: string }) {
  return (
    <div className="flex items-center gap-[0.6em]">
      <span className="relative flex h-[1em] min-w-0 flex-1 bg-well">
        {parts.map((part) => (
          <span key={part.look} className={`braked h-full ${part.look}`} style={{ width: `${part.share * 100}%`, transition: 'width 450ms var(--ease-brake)' }} />
        ))}
        <span className="absolute -right-px -top-[0.2em] h-[1.4em] w-[2px] bg-signal" />
      </span>
      <p className="shrink-0 text-[0.85em] leading-none text-ink-2 transition-colors duration-150">{label}</p>
    </div>
  )
}

interface DiagramProps {
  flow: Flow
  /** Seconds into the flow. */
  time: number
  layout: Layout
}

/**
 * The parts and what travels between them. Filled squares are USDC, an
 * outlined square is an instruction, a ring is the program reading an
 * account. The red line is the limit.
 */
export function Diagram({ flow, time, layout }: DiagramProps) {
  const books = booksAt(flow, time)
  const lit = reached(flow, time)
  const anyLit = Object.keys(lit).length > 0
  const refusal = flow.legs.find((leg) => leg.refused)
  const sinceHit = refusal ? time - (refusal.at + refusal.takes * HIT) : -1
  const shake = knock(sinceHit)
  const upright = layout.limit[0][0] === layout.limit[1][0]
  const size = layout.width > 600 ? 21 : 13
  const [programX, programY, programWidth, programHeight] = layout.program
  const [from, to] = layout.limit
  const node = (id: NodeId) => ({ id, layout, since: lit[id], quiet: anyLit && lit[id] === undefined })

  return (
    <div
      className={`relative mx-auto w-full ${upright ? 'text-[clamp(0.75rem,calc(0.2rem+0.95cqw),1.0625rem)]' : 'text-[0.8125rem]'}`}
      style={{ aspectRatio: `${layout.width} / ${layout.height}`, maxWidth: upright ? undefined : '26rem' }}
    >
      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="absolute inset-0 size-full overflow-visible" aria-hidden>
        <rect x={programX} y={programY} width={programWidth} height={programHeight} fill="var(--color-ground)" stroke="var(--color-ink)" strokeWidth="1" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
        {(Object.keys(layout.connectors) as ConnectorId[]).map((id) => (
          <polyline
            key={id}
            points={layout.connectors[id].map((point) => point.join(',')).join(' ')}
            fill="none"
            stroke="var(--color-rule-2)"
            strokeWidth="1.25"
            strokeDasharray={id === 'read' || id === 'liquidate' ? '3 4' : undefined}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>

      <p
        className="absolute text-[0.92em] leading-none text-ink-2"
        style={{
          top: `calc(${(programY / layout.height) * 100}% + 0.6em)`,
          ...(upright ? { left: `calc(${(programX / layout.width) * 100}% + 0.7em)` } : { right: `calc(${(1 - (programX + programWidth) / layout.width) * 100}% + 0.7em)` }),
        }}
      >
        The Brake program
      </p>
      <p
        className="absolute whitespace-nowrap text-[0.92em] leading-none text-signal-ink"
        style={upright ? { left: `calc(${(from[0] / layout.width) * 100}% + 0.7em)`, top: '0.6em' } : { left: '0.4em', top: `calc(${(from[1] / layout.height) * 100}% - 1.5em)` }}
      >
        The limit is checked here
      </p>

      <Node {...node('owner')} title="Owner or funder">
        <Sub>A wallet. A funded account adds a trader key that can trade and nothing more.</Sub>
      </Node>
      <Node {...node('anyone')} title="Anyone">
        <Sub>May call settle. It only records what already happened.</Sub>
      </Node>
      <Node {...node('vault')} title="The vault">
        <Sub>The program's books for one account.</Sub>
        <Bar
          label={books.locked ? 'locked 24 h' : 'of the limit'}
          parts={[
            { share: books.lost, look: 'bg-ink outline outline-1 outline-plate' },
            { share: books.atRisk, look: 'hatch-risk bg-risk-wash' },
            { share: books.locked ? 1 - books.lost - books.atRisk : 0, look: 'hatch-wait bg-wait-wash' },
          ]}
        />
      </Node>
      <Node {...node('authority')} title="The authority address">
        <Sub>Owns the USDC and the Phoenix account. It has no key. Only the program signs for it.</Sub>
        <Bar label="USDC held" parts={[{ share: books.held, look: 'bg-ink-2 outline outline-1 outline-plate' }]} />
      </Node>
      <Node {...node('phoenix')} title="Phoenix trading account">
        <Sub>{books.position ? 'A position is open.' : 'No position.'} Phoenix can take what is inside and nothing else.</Sub>
        <Bar label="inside" parts={[{ share: books.inside, look: 'hatch-risk bg-risk-wash' }]} />
      </Node>
      <Node {...node('outside')} title="Outside the program's calls" dashed hot={lit.outside !== undefined}>
        <Sub>Liquidation by anyone. Funding, hour by hour. Collateral a stranger pushes in.</Sub>
      </Node>

      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
        <line
          x1={from[0] + (upright ? shake : 0)}
          y1={from[1] + (upright ? 0 : shake)}
          x2={to[0] + (upright ? shake : 0)}
          y2={to[1] + (upright ? 0 : shake)}
          stroke="var(--color-signal)"
          strokeWidth={sinceHit >= 0 && sinceHit < 0.7 ? 7 : 3}
          vectorEffect="non-scaling-stroke"
        />
        {flow.legs.map((leg, i) => {
          const run = travel(leg, layout, time)
          if (!run) return null
          const colour = run.hot ? 'var(--color-signal)' : 'var(--color-ink)'
          return (
            <g key={i}>
              <polyline
                points={run.path.map((point) => point.join(',')).join(' ')}
                fill="none"
                stroke={colour}
                strokeWidth="4"
                strokeDasharray={leg.kind === 'read' ? '5 5' : undefined}
                opacity={run.fresh}
                vectorEffect="non-scaling-stroke"
              />
              {run.marks.map(([x, y], j) =>
                leg.kind === 'read' ? (
                  <circle key={j} cx={x} cy={y} r={size * 0.6} fill="var(--color-plate)" stroke={colour} strokeWidth="3" />
                ) : (
                  <rect key={j} x={x - size / 2} y={y - size / 2} width={size} height={size} fill={leg.kind === 'money' ? colour : 'var(--color-plate)'} stroke={colour} strokeWidth="3" />
                ),
              )}
            </g>
          )
        })}
      </svg>

      {sinceHit >= 0 && (
        <p
          className="absolute whitespace-nowrap bg-signal px-[0.6em] py-[0.35em] text-[0.95em] font-medium leading-none text-plate"
          style={
            upright
              ? { left: `calc(${(from[0] / layout.width) * 100}% + 0.7em)`, top: `calc(${(layout.nodes.phoenix[1] / layout.height) * 100}% - 2.6em)` }
              : { right: '0.4em', top: `calc(${(from[1] / layout.height) * 100}% + 0.6em)` }
          }
        >
          Refused. Nothing moved.
        </p>
      )}
    </div>
  )
}
