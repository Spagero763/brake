import { useAnimate, useInView, useReducedMotion, type AnimationOptions, type DOMKeyframesDefinition } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { EXAMPLE_GAIN, EXAMPLE_SHARE, SHARE_MOST, SHARE_STEP } from '@/data/funded'
import { usdNumber } from '@/lib/format'
import { BRAKE } from '@/lib/motion'
import { useWidth } from '@/lib/useWidth'
import { Roll } from '@/ui/Roll'

/** The lane from left to right, in hundredths of its width: the exchange, the vault, the trader's wallet. */
const PHOENIX = 16
const VAULT = 50
/** Pixels kept clear inside each part of the lane. */
const PAD = 10

const SAID = [
  'Cash comes home from Phoenix. The vault now holds more than it ever got back before.',
  'The program divides the rise where it stands.',
  "The trader's part is owed. No instruction can take the vault below it.",
  'Paid to the trader key. Either key can send the claim.',
]

function Purse({ name, note, value, look }: { name: string; note: string; value: number; look: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="label flex items-center gap-2">
        <span className={`size-2.5 ${look}`} aria-hidden />
        {name}
      </p>
      <p className="num text-[clamp(1.375rem,2.4vw,2rem)] leading-none">
        <Roll value={usdNumber(value)} />
      </p>
      <p className="text-[0.9375rem] leading-snug text-ink-2">{note}</p>
    </div>
  )
}

/**
 * A gain comes home to the vault and is cut in two where it stands. The
 * trader's part is set aside as owed and then paid out to the trader key;
 * the rest stays in the vault for the funder. At rest the lane shows the
 * outcome, and it plays the way there when it is first seen or asked to.
 */
export function Split() {
  const [scope, animate] = useAnimate<HTMLDivElement>()
  const [lane, width] = useWidth<HTMLDivElement>()
  const seen = useInView(scope, { once: true, amount: 0.5 })
  const still = useReducedMotion()
  const [share, setShare] = useState(EXAMPLE_SHARE)
  const [runs, setRuns] = useState(0)
  // what the readouts and the sentence show while it plays; null once it has settled
  const [playing, setPlaying] = useState<{ phase: number; trader: number; funder: number } | null>(null)
  const first = useRef(true)

  const toTrader = (EXAMPLE_GAIN * share) / 100
  const toFunder = EXAMPLE_GAIN - toTrader
  const bar = `(${VAULT}% - ${PAD * 2}px)`
  // the paid part carries its figure only where it is wide enough to hold one
  const roomy = (((width * VAULT) / 100 - PAD * 2) * share) / 100 >= 60

  useEffect(() => {
    if (!seen || still || width === 0) return
    let live = true
    const whole = (width * VAULT) / 100 - PAD * 2
    const owed = (whole * share) / 100
    const start = (width * PHOENIX) / 100 + PAD
    // the owed part rests at the far end of the wallet and starts where the cut left it
    const back = start + whole - owed - (width - PAD - owed)

    // a run that is cut short stops its own animations, or they would fight the next run for the same parts
    const running: { stop: () => void }[] = []
    const go = (parts: string, to: DOMKeyframesDefinition, how?: AnimationOptions) => {
      const controls = animate(parts, to, how)
      running.push(controls)
      return controls
    }

    const run = async () => {
      setPlaying({ phase: 0, trader: 0, funder: 0 })
      void go('[data-cut], [data-funder], [data-owed], [data-paid]', { opacity: 0 }, { duration: 0 })
      void go('[data-owed]', { x: back }, { duration: 0 })
      await go('[data-gain]', { opacity: [0, 1, 1], x: [-(start + whole), 0, 0], scaleX: [1, 0.97, 1] }, { duration: 0.7, times: [0, 0.6, 1], ease: [BRAKE, 'easeOut'], delay: first.current ? 0.35 : 0.1 })
      first.current = false
      if (!live) return

      setPlaying({ phase: 1, trader: 0, funder: 0 })
      await go('[data-cut]', { opacity: [0, 1], scaleY: [0, 1] }, { duration: 0.28, ease: BRAKE, delay: 0.35 })
      if (!live) return
      void go('[data-gain]', { opacity: 0 }, { duration: 0.01 })
      void go('[data-funder], [data-owed]', { opacity: 1 }, { duration: 0.01 })
      setPlaying({ phase: 2, trader: 0, funder: toFunder })
      await go('[data-owed]', { x: [back, back + 12, back + 8] }, { duration: 0.4, times: [0, 0.6, 1], ease: [BRAKE, 'easeOut'], delay: 0.2 })
      if (!live) return

      void go('[data-cut]', { opacity: 0 }, { duration: 0.2, delay: 0.75 })
      await go('[data-owed]', { x: [back + 8, 0, 0], scaleX: [1, 0.95, 1] }, { duration: 0.75, times: [0, 0.6, 1], ease: [BRAKE, 'easeOut'], delay: 0.8 })
      if (!live) return
      void go('[data-paid]', { opacity: 1 }, { duration: 0.15 })
      setPlaying(null)
    }
    void run()
    return () => {
      live = false
      for (const controls of running) controls.stop()
    }
    // replayed when the share is moved, the button is pressed or the lane changes size
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, still, share, runs, width])

  const phase = playing ? playing.phase : SAID.length - 1

  return (
    <div ref={scope} className="border border-rule bg-plate p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
        <label className="flex min-w-[15rem] flex-1 flex-col gap-2 sm:max-w-[24rem]">
          <span className="label flex items-baseline justify-between">
            <span>Trader&apos;s share of the gain, an example</span>
            <span className="num text-[1.0625rem] text-ink">{share}%</span>
          </span>
          <input
            type="range"
            min={0}
            max={SHARE_MOST}
            step={SHARE_STEP}
            value={share}
            onChange={(event) => setShare(Number(event.target.value))}
            className="h-6 w-full cursor-ew-resize accent-ink"
          />
        </label>
        <button
          type="button"
          onClick={() => setRuns((count) => count + 1)}
          className="inline-flex h-10 items-center rounded-[2px] border border-ink px-4 text-[0.9375rem] font-medium transition-colors duration-100 hover:bg-ink hover:text-ground"
        >
          Play it again
        </button>
      </div>

      <div className="mt-6" aria-hidden>
        <div className="grid text-[0.8125rem] leading-tight text-ink-2" style={{ gridTemplateColumns: `${PHOENIX}% ${VAULT}% 1fr` }}>
          <span className="pr-2">Phoenix</span>
          <span className="px-2.5">The vault</span>
          <span className="px-2.5 text-right">The trader&apos;s wallet</span>
        </div>
      </div>
      <div
        ref={lane}
        className="relative mt-1.5 h-[4.5rem] overflow-hidden border border-rule-2"
        role="img"
        aria-label={`An example gain of ${usdNumber(EXAMPLE_GAIN)} comes home to the vault. ${usdNumber(toTrader)} is owed and paid to the trader key, ${usdNumber(toFunder)} stays in the vault for the funder.`}
      >
        <span className="hatch-out absolute inset-y-0 left-0 border-r border-rule-2" style={{ width: `${PHOENIX}%` }} />
        <span className="absolute inset-y-0 bg-well" style={{ left: `${PHOENIX}%`, width: `${VAULT}%` }} />
        <span className="absolute inset-y-0 border-l border-rule-2" style={{ left: `${PHOENIX + VAULT}%` }} />

        <div
          data-funder
          className="num absolute inset-y-2.5 flex items-center overflow-hidden bg-ink px-2.5 text-[0.8125rem] text-ground"
          style={{ left: `calc(${PHOENIX}% + ${PAD}px)`, width: `calc(${bar} * ${1 - share / 100})` }}
        >
          {usdNumber(toFunder)}
        </div>
        <div
          data-owed
          className="hatch-wait absolute inset-y-2.5 origin-right bg-wait-wash outline outline-[1.5px] -outline-offset-1 outline-wait"
          style={{ right: PAD, width: `calc(${bar} * ${share / 100})` }}
        >
          <span data-paid className="num absolute inset-0 grid place-items-center overflow-hidden bg-plate text-[0.8125rem] outline outline-[1.5px] -outline-offset-1 outline-ink">
            {roomy && usdNumber(toTrader)}
          </span>
        </div>
        <div
          data-gain
          className="absolute inset-y-2.5 grid origin-right place-items-center border-[1.5px] border-ink bg-ground opacity-0"
          style={{ left: `calc(${PHOENIX}% + ${PAD}px)`, width: `calc(${bar})` }}
        >
          <span className="num text-[0.9375rem]">{usdNumber(EXAMPLE_GAIN)} home</span>
        </div>
        <span data-cut className="absolute inset-y-0 w-[3px] origin-top bg-signal opacity-0" style={{ left: `calc(${PHOENIX}% + ${PAD}px + ${bar} * ${1 - share / 100} - 1.5px)` }} />
      </div>

      <p className="mt-3 flex min-h-[2.75rem] items-start gap-2.5 leading-snug sm:min-h-[1.5rem]">
        <span className={`mt-[0.4375rem] size-2.5 shrink-0 ${phase === 2 ? 'bg-wait' : phase === 1 ? 'bg-signal' : 'bg-ink'}`} aria-hidden />
        <span>{SAID[phase]}</span>
      </p>

      <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-6 border-t border-rule pt-5">
        <Purse name="Stays in the vault" note="The funder's. The trader key cannot take it out." value={playing ? playing.funder : toFunder} look="bg-ink" />
        <Purse
          name="Paid to the trader key"
          note="Owed first, then claimed. The funder cannot hold it back."
          value={playing ? playing.trader : toTrader}
          look="bg-plate outline outline-[1.5px] -outline-offset-1 outline-ink"
        />
      </div>
    </div>
  )
}
