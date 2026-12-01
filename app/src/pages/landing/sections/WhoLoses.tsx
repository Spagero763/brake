import { AnimatePresence, motion, useInView, useMotionValueEvent, useScroll } from 'motion/react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Study } from '@/data/shapes'
import { SUBJECT } from '@/data/subject'
import { count, dollars, signed, usdNumber, utcDay, utcDayMonth } from '@/lib/format'
import { arrive } from '@/lib/motion'
import { Address } from '@/ui/Address'
import { draw, prepare, STAGES, type Readout } from '../who/draw'
import { useStudy } from '../who/useStudy'

/** What a liquidation does on the venue the history comes from, and what its fee figure leaves out. */
/** What differs by venue in how the chart is read. */
const VENUE = {
  jupiter: {
    mark: 'Every mark is money put into a position',
    taller: 'The taller the mark, the more went in.',
    liquidation: 'On this venue it takes everything the position still held.',
    fees: 'Fees are the venue’s own and leave out swap and network fees.',
  },
  phoenix: {
    mark: 'Every mark is an order that opened or added to a position',
    taller: 'The taller the mark, the larger the order.',
    liquidation: 'On this venue it closes the position at market and leaves what remains, so the account is locked, not emptied.',
    fees: 'Fees are the exchange’s own, with funding. Where a trade went through a wallet app, that app’s fee is not in the public record, so fees are understated.',
  },
}

interface Stage {
  name: string
  title: string
  body: ReactNode
  /** The figure beside the text, read off the chart as it draws. Absent where a table says more. */
  figure?: { read: (shown: Readout) => string; label: string }
}

function stages(study: Study): Stage[] {
  const liquidations = study.liquidations.length
  const soon = study.liquidations.filter((liquidation) => liquidation[1] === 1).length
  const refused = study.refusedBy.limit + study.refusedBy.lock + study.refusedBy.leverage
  const { net, fees } = study.real
  return [
    {
      name: 'Trades',
      title: `One wallet, ${count(study.opens.length)} trades`,
      body: `${VENUE[SUBJECT.venue].mark} on ${SUBJECT.venueName}, from ${utcDay(study.first)} to ${utcDay(study.last)}. ${VENUE[SUBJECT.venue].taller}`,
      figure: { read: (shown) => count(shown.opens), label: 'opens and adds' },
    },
    {
      name: 'Liquidations',
      title: `Liquidated ${count(liquidations)} times`,
      body: `A mark below the line is a liquidation. ${VENUE[SUBJECT.venue].liquidation}`,
      figure: { read: (shown) => count(shown.liquidations), label: 'liquidations' },
    },
    {
      name: 'Within the hour',
      title: 'Back within the hour',
      body: `After ${count(soon)} of the ${count(liquidations)} liquidations, the same wallet opened a new position inside an hour. That is what happened. It says nothing about why.`,
      figure: { read: (shown) => `${count(shown.soon)} of ${count(liquidations)}`, label: 'followed by a new position within the hour' },
    },
    {
      name: 'Seven days',
      title: 'What a week could cost',
      body: `Counted the way the account counts: every loss booked in the last seven days, with no gain set against it. Over the whole history this wallet paid ${usdNumber(fees)} in fees and ended ${usdNumber(Math.abs(net))} ${net < 0 ? 'down' : 'up'}.`,
      figure: { read: (shown) => usdNumber(shown.worst), label: 'most counted as lost at one time, so far' },
    },
    {
      name: 'Under a limit',
      title: `The same history under a ${dollars(study.limit)} limit`,
      body: `The engine refuses ${count(refused)} of these orders, ${count(study.refusedBy.limit)} at the limit and ${count(study.refusedBy.lock)} during a lock, and counts them as never made. ${count(study.refusedGains.count)} of the ${count(refused)} would have won, so the result under a limit is partly luck of the path. The limit caps what can be lost in a week. It does not make a trader profitable.`,
    },
  ]
}

/** As it went against under the limit, for the two figures the last stage is about. */
function Compared({ study }: { study: Study }) {
  const rows = [
    { name: 'Result after fees', real: study.real.net, held: study.replayed.net },
    { name: 'Worst seven days', real: study.real.worstSevenDays, held: study.replayed.worstSevenDays },
  ]
  // gains count in this figure and not in the limit, so on some histories it runs past the limit
  const past = Math.abs(study.replayed.worstSevenDays) > study.limit
  return (
    <div className="max-w-[26rem] text-left lg:ml-auto">
      <table className="w-full text-left text-[0.9375rem]">
        <thead>
          <tr className="label">
            <th className="pb-1.5 font-normal" />
            <th className="pb-1.5 text-right font-normal">As it went</th>
            <th className="pb-1.5 text-right font-normal">Under the limit</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name} className="border-t border-rule">
              <th className="whitespace-nowrap py-1.5 pr-3 font-normal text-ink-2">{row.name}</th>
              <td className="num whitespace-nowrap py-1.5 text-right text-ink-2">{signed(row.real)}</td>
              <td className="num whitespace-nowrap py-1.5 pl-3 text-right text-[1.0625rem]">{signed(row.held)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {past && (
        <p className="mt-2 border-t border-rule pt-2 text-[0.8125rem] leading-snug text-ink-2">
          Past the {dollars(study.limit)} limit by gains that were won and then given back by positions already open. The limit is on the money put in.
        </p>
      )}
    </div>
  )
}

/** How much of the first stage has played by the time the chart pins. */
const LEAD = 0.3

const KEY = [
  { from: 0, mark: 'h-3 w-[2px] bg-ink', text: SUBJECT.venue === 'phoenix' ? 'an opening order' : 'money put in' },
  { from: 1, mark: 'h-2 w-[2px] translate-y-1 bg-ink', text: 'liquidation' },
  { from: 2, mark: 'h-3 w-[3px] translate-y-1 bg-wait', text: 'back within the hour' },
  { from: 3, mark: 'size-3 bg-ink', text: 'losses counted in seven days' },
  { from: 4, mark: 'h-3 w-[2px] bg-signal', text: 'refused under the limit' },
]

/** The years the history runs through, each set where it begins on the time axis. */
function years(study: Study): { left: number; text: string }[] {
  const span = study.last - study.first
  const out = [{ left: 0, text: String(new Date(study.first * 1_000).getUTCFullYear()) }]
  for (let year = new Date(study.first * 1_000).getUTCFullYear() + 1; ; year++) {
    const starts = Date.UTC(year, 0, 1) / 1_000
    if (starts >= study.last) return out
    out.push({ left: ((starts - study.first) / span) * 100, text: String(year) })
  }
}

export function WhoLoses() {
  const tall = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const figure = useRef<HTMLSpanElement>(null)
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  const at = useRef(0)
  const near = useInView(tall, { once: true, amount: 0.05 })
  const study = useStudy(near)
  const data = useMemo(() => prepare(study), [study])
  const told = useMemo(() => stages(study), [study])
  const [stage, setStage] = useState(0)

  const paint = useCallback(() => {
    const node = canvas.current
    const ctx = node?.getContext('2d')
    if (!node || !ctx || node.clientWidth === 0) return
    const ratio = window.devicePixelRatio || 1
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    const shown = draw(ctx, node.clientWidth, node.clientHeight, data, at.current)
    const reading = told[Math.floor(at.current)].figure
    if (figure.current && reading) figure.current.textContent = reading.read(shown)
    bars.current.forEach((bar, i) => {
      if (bar) bar.style.transform = `scaleX(${Math.max(0, Math.min(1, at.current - i))})`
    })
  }, [data, told])

  // the first marks are already drawing while the chart rides up to where it pins, so it never arrives empty
  const entering = useScroll({ target: tall, offset: ['start end', 'start start'] }).scrollYProgress
  const pinned = useScroll({ target: tall, offset: ['start start', 'end end'] }).scrollYProgress
  const move = () => {
    const through = pinned.get() * STAGES
    const next = through <= 0 ? entering.get() * LEAD : through < 1 ? LEAD + (1 - LEAD) * through : through
    at.current = Math.max(0, Math.min(STAGES - 0.0001, next))
    setStage(Math.floor(at.current))
    paint()
  }
  useMotionValueEvent(entering, 'change', move)
  useMotionValueEvent(pinned, 'change', move)

  useLayoutEffect(() => {
    const node = canvas.current
    if (!node) return
    const fit = () => {
      const ratio = window.devicePixelRatio || 1
      node.width = Math.round(node.clientWidth * ratio)
      node.height = Math.round(node.clientHeight * ratio)
      paint()
    }
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => observer.disconnect()
  }, [paint, stage])

  const now = told[stage]
  const read = utcDayMonth(Date.parse(study.readAt) / 1_000)

  return (
    <section id="who" className="border-b border-rule">
      <div className="page pt-[clamp(3.5rem,9vh,7rem)]">
        <header className="cols relative gap-y-4 border-t border-ink pt-5">
          <span className="absolute -top-px right-0 h-4 w-[3px] bg-signal" aria-hidden />
          <h2 className="display col-span-12 text-[clamp(2.25rem,4.8vw,4.5rem)] lg:col-span-7">Who loses without it</h2>
          <p className="col-span-12 max-w-[34rem] self-end text-[1.125rem] leading-normal text-ink-2 lg:col-span-5 lg:col-start-8">
            One real wallet, read from the public record. Scroll through its trades, its liquidations, how soon it came back, and the same history under a limit.
          </p>
        </header>
      </div>

      <div ref={tall} style={{ height: 'calc(425vh + 100svh - var(--header))' }}>
        <div className="sticky top-(--header) flex h-[calc(100svh-var(--header))] flex-col">
          <div className="page flex min-h-0 flex-1 flex-col pb-4 pt-[clamp(1rem,3vh,2rem)]">
            <div className="cols h-[23.5rem] shrink-0 content-between gap-y-3 pb-3 sm:h-[17.5rem] lg:h-[10.5rem] lg:content-start lg:pb-0">
              <div className="col-span-12 lg:col-span-7">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div key={stage} className="origin-left" {...arrive(-18)}>
                    <h3 className="display text-[clamp(1.875rem,3.6vw,3.25rem)]">{now.title}</h3>
                    <p className="mt-2.5 max-w-[44rem] text-[0.9375rem] leading-normal text-ink-2 sm:text-[1.0625rem]">{now.body}</p>
                  </motion.div>
                </AnimatePresence>
              </div>
              <div className="col-span-12 lg:col-span-5 lg:col-start-8 lg:text-right">
                {now.figure ? (
                  <p className="flex items-baseline gap-3 lg:flex-col lg:items-end lg:gap-1.5">
                    {/* written by the chart as it draws, so the figure and the marks never disagree */}
                    <span ref={figure} className="num whitespace-nowrap text-[clamp(2.25rem,4.6vw,4rem)] leading-none" />
                    <span className="label">{now.figure.label}</span>
                  </p>
                ) : (
                  <Compared study={study} />
                )}
              </div>
            </div>

            <div className="flex min-h-[8rem] flex-1 flex-col border border-rule bg-plate px-3 pt-3 sm:px-5 sm:pt-5">
              <div className="relative min-h-0 flex-1">
                <canvas
                  ref={canvas}
                  className="absolute inset-0 size-full"
                  role="img"
                  aria-label={`${now.title}. ${typeof now.body === 'string' ? now.body : ''}`}
                />
              </div>
              <div className="relative h-6 border-t border-rule-2" aria-hidden>
                {years(study).map((year) => (
                  <span key={year.text} className="num absolute top-1 border-l border-rule-2 pl-1.5 text-[0.6875rem] leading-none text-ink-3" style={{ left: `${year.left}%` }}>
                    {year.text}
                  </span>
                ))}
              </div>
            </div>

            <ul className="flex h-[4.5rem] shrink-0 flex-wrap content-start gap-x-5 gap-y-0.5 pt-2.5 text-[0.8125rem] text-ink-2 sm:h-9" aria-hidden>
              {KEY.map((item) => (
                <li key={item.text} className={`flex items-center gap-2 transition-opacity duration-200 ${stage >= item.from ? '' : 'opacity-0'}`}>
                  <span className={`shrink-0 ${item.mark}`} />
                  {item.text}
                </li>
              ))}
            </ul>

            <ol className="flex shrink-0 gap-1.5">
              {told.map((part, i) => (
                <li key={part.name} className="min-w-0 flex-1">
                  <span className={`relative block h-1.5 bg-well ${i === STAGES - 1 ? 'border-r-[3px] border-signal' : ''}`}>
                    <span
                      ref={(node) => {
                        bars.current[i] = node
                      }}
                      className="absolute inset-0 origin-left bg-ink"
                      style={{ transform: 'scaleX(0)' }}
                    />
                  </span>
                  <span className={`mt-1.5 block truncate text-[0.8125rem] max-sm:hidden ${i === stage ? 'text-ink' : 'text-ink-3'}`}>{part.name}</span>
                </li>
              ))}
            </ol>

            <p className="shrink-0 pt-3 text-[0.8125rem] leading-relaxed text-ink-3">
              Wallet <Address value={study.wallet} name="Wallet" /> on {SUBJECT.venueName}. Read from the venue&rsquo;s public history on {read} and run through Brake&rsquo;s own
              replay engine.
            </p>
          </div>
        </div>
      </div>

      <div className="page cols gap-y-6 pb-[clamp(3rem,8vh,6rem)] pt-8 text-[0.9375rem] leading-relaxed text-ink-2">
        <p className="col-span-12 border-t border-rule pt-4 md:col-span-6">
          This is one wallet, chosen because it was liquidated again and again. The limit was picked after seeing the history. In the account it is set before the trades,
          and loosening it takes 72 hours. The worst seven days is the lowest result over seven days in a row, gains included, so it can pass the limit by what was won and
          given back. {VENUE[SUBJECT.venue].fees}
          {study.deposits && ` Of ${usdNumber(study.deposits.paid)} this wallet paid in, the limit kept ${usdNumber(study.deposits.keptOut)} out of the exchange.`}
        </p>
        <p className="col-span-12 border-t border-rule pt-4 md:col-span-6">
          Measured on Phoenix over the 180 days to 30 Nov. In a random draw of 317 accounts, 77.9% lost money after fees, the median paid $2.10 in fees and ended $2.97
          down, 28.4% were liquidated at least once, and 19.6% of their 296 liquidations were followed by a new position within the hour. Among 100 active takers: 73.0%
          lost, median fees $22.74, median result $25.25 down, 58.0% liquidated, 37.2% of 607 liquidations followed within the hour. A wallet is not a person, and these are
          realised results only.
        </p>
      </div>
    </section>
  )
}
