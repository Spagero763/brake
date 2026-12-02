import { useCallback, useState } from 'react'
import type { Order } from '@/chain/actions'
import { useCluster } from '@/chain/cluster'
import { Refused, send, type Signer } from '@/chain/send'
import type { Account } from '@/chain/useAccount'

export interface OrderState {
  busy: boolean
  /** A program said no. This is the product working, not a fault. */
  refused: Refused | null
  /** Something else went wrong: no connection, a rejected signature. */
  failed: string | null
}

/** How the chain answered: it took the order, a program turned it down, or it never got an answer. */
export type Answered = 'landed' | 'refused' | 'failed'

const IDLE: OrderState = { busy: false, refused: null, failed: null }

/** Sends orders for one part of the page and keeps what the chain answered. */
export function useOrder(account: Account, signer: Signer | null) {
  const { connection } = useCluster()
  const [state, setState] = useState<OrderState>(IDLE)

  const run = useCallback(
    async (order: Order): Promise<Answered> => {
      if (!signer) return 'failed'
      setState({ ...IDLE, busy: true })
      try {
        await send(connection, signer, order.ixs, order.units)
        setState(IDLE)
        account.refresh()
        return 'landed'
      } catch (e) {
        if (e instanceof Refused) {
          setState({ ...IDLE, refused: e })
          account.note(`${e.by} refused a request: ${e.message}. Nothing moved.`, 'signal')
          return 'refused'
        }
        setState({ ...IDLE, failed: (e as Error).message })
        return 'failed'
      }
    },
    [account, connection, signer],
  )

  const clear = useCallback(() => setState(IDLE), [])
  return { ...state, run, clear }
}
