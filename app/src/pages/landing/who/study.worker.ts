import type { Study } from '@/data/shapes'
import { buildStudy, readHistory } from '@/data/study'
import type { Subject } from '@/data/subject'

/** The study read afresh, or null when the venue could not be read. The page then keeps what it was built with. */
export type Fresh = Study | null

addEventListener('message', (message: MessageEvent<Subject>) => {
  const subject = message.data
  // a venue that does not answer, or a history the engine declines, leaves the page with what it was built on
  readHistory(subject)
    .then((history) => postMessage(buildStudy(history, subject, new Date().toISOString()) satisfies Fresh))
    .catch(() => postMessage(null satisfies Fresh))
})
