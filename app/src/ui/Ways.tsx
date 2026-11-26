import { accountCall, useLocalCopy } from '@/chain/local'
import { LinkButton } from './Button'

/** The two ways in. The account leads where a local copy answers. Elsewhere the replay does, since it needs nothing running. */
export function Ways() {
  const away = useLocalCopy() === 'down'
  const account = (
    <LinkButton key="account" to="/account" look={away ? 'line' : 'solid'}>
      {accountCall(away)}
    </LinkButton>
  )
  const history = (
    <LinkButton key="replay" to="/replay" look={away ? 'solid' : 'line'}>
      Replay a wallet
    </LinkButton>
  )
  return away ? [history, account] : [account, history]
}
