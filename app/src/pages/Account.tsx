import { Suspense, lazy, useEffect } from 'react'
import { useChoice } from '@/chain/choice'
import { Bar } from './account/Bar'
import { Standby } from './account/Standby'

// the chain libraries are large, so they arrive behind the frame instead of in front of it
const load = () => import('./account/Live')
const Live = lazy(load)

/** The frame of the account page: which chain, and what the page is waiting for. */
export function Account() {
  const choice = useChoice()
  const { cluster } = choice
  // fetched while the local copy is still being looked for, not after
  useEffect(() => void load(), [])

  const waiting = (
    <>
      <Bar choice={choice} />
      <Standby cluster={cluster} ready={false} />
    </>
  )

  return (
    <div className="page">
      <Suspense fallback={waiting}>{cluster ? <Live cluster={cluster} choice={choice} /> : waiting}</Suspense>
    </div>
  )
}
