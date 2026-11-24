import type { ReactNode } from 'react'
import { Fault, Refusal } from '@/ui/Refusal'
import type { OrderState } from './useOrder'

/** What the chain said to the last order from this part of the page, if it said no. */
export function Answer({ order, children = 'Nothing moved.' }: { order: OrderState; children?: ReactNode }) {
  return (
    <>
      {order.refused && (
        <Refusal verdict="Refused" by={order.refused.by} name={order.refused.name} code={order.refused.code} message={order.refused.message}>
          {children}
        </Refusal>
      )}
      <Fault message={order.failed} />
    </>
  )
}
