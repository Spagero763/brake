import { Suspense, lazy } from 'react'
import { Route, Routes } from 'react-router-dom'
import { Landing } from './pages/Landing'
import { Shell } from './ui/Shell'

// the chain libraries are only needed once someone opens the account
const Account = lazy(() => import('./pages/Account').then((page) => ({ default: page.Account })))
// and the replay only once someone asks for it
const Replay = lazy(() => import('./pages/Replay').then((page) => ({ default: page.Replay })))

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Landing />} />
        <Route
          path="account"
          element={
            <Suspense fallback={null}>
              <Account />
            </Suspense>
          }
        />
        <Route
          path="replay"
          element={
            <Suspense fallback={null}>
              <Replay />
            </Suspense>
          }
        />
      </Route>
    </Routes>
  )
}
