import { useEffect, useState } from 'react'
import snapshot from '@/data/generated/study.json'
import type { Study } from '@/data/shapes'
import { SUBJECT } from '@/data/subject'
import type { Fresh } from './study.worker'

const BUILT = snapshot as unknown as Study

/**
 * The case study's figures. They start as the dated snapshot the site was
 * built with. Once the section is near, a worker reads the wallet again and
 * the figures of that reading take their place. If the venue does not answer,
 * the snapshot stays.
 */
export function useStudy(near: boolean): Study {
  const [study, setStudy] = useState(BUILT)
  useEffect(() => {
    if (!near) return
    const worker = new Worker(new URL('./study.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (message: MessageEvent<Fresh>) => {
      if (message.data) setStudy(message.data)
      worker.terminate()
    }
    worker.postMessage(SUBJECT)
    return () => worker.terminate()
  }, [near])
  return study
}
