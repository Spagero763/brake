import type { Cluster } from '@/chain/cluster'

type Stage = 'done' | 'now' | 'next'

const TONE: Record<Stage, string> = { done: 'text-bone-2', now: 'text-bone', next: 'text-bone-3' }

function Step({ label, stage, children }: { label: string; stage: Stage; children: string }) {
  return (
    <div className={`rule flex items-baseline justify-between gap-6 py-3 ${TONE[stage]}`}>
      <dt className="text-[0.9375rem]">{label}</dt>
      <dd className="num text-right text-sm">{children}</dd>
    </div>
  )
}

interface StandbyProps {
  /** Null while the page is still finding out which chain to read. */
  cluster: Cluster | null
  /** Whether the code that reads the chain has arrived. */
  ready: boolean
  /** The chain was asked and did not answer. */
  down?: boolean
}

/** The account page before the chain has answered: what it is waiting for, in the order it waits. */
export function Standby({ cluster, ready, down = false }: StandbyProps) {
  const asking = cluster !== null && ready
  return (
    <div className="cols gap-y-12 py-[clamp(2.5rem,7vw,6rem)]" role="status">
      <div className="col-span-12 lg:col-span-7">
        <h1 className="display max-w-[11ch] text-[clamp(2.75rem,7.4vw,7.5rem)]">{down && cluster ? `${cluster.name} is not answering.` : 'Reading the chain.'}</h1>
        <p className="mt-6 max-w-[30rem] leading-relaxed text-bone-2">
          {down && cluster
            ? cluster.id === 'local'
              ? 'The local copy is not running. Start it, or choose Devnet above. The page asks again every two seconds.'
              : 'The public endpoint turns requests away at times. The page asks again every two seconds.'
            : 'Nothing is signed or sent while this loads. The page finds a chain to read, then looks for your key and its account.'}
        </p>
      </div>
      <dl className="col-span-12 self-end lg:col-span-4 lg:col-start-9">
        <Step label="Chain" stage={cluster === null ? 'now' : 'done'}>
          {cluster ? cluster.name : 'Looking for the local copy'}
        </Step>
        <Step label="Code that reads it" stage={ready ? 'done' : 'now'}>
          {ready ? 'Loaded' : 'Loading'}
        </Step>
        <Step label="Account" stage={asking ? 'now' : 'next'}>
          {!asking ? 'Next' : down ? 'No answer yet' : `Asking ${cluster.name}`}
        </Step>
      </dl>
    </div>
  )
}
