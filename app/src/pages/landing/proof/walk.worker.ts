import { walk, type Walk } from './walk'

export interface WalkAsk {
  number: number
  limit: number
  days: number
}

// the engine runs here so that a long walk never holds the page
addEventListener('message', (message: MessageEvent<WalkAsk>) => {
  const { number, limit, days } = message.data
  postMessage(walk(number, limit, days) satisfies Walk)
})
