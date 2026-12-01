import { Suspense, lazy } from 'react'
import { Route, Routes } from 'react-router-dom'
import { Account } from './pages/Account'
import { Landing } from './pages/Landing'
import { NotFound } from './pages/NotFound'
import { Shell } from './ui/Shell'

// the replay is only needed once someone asks for it
const Replay = lazy(() => import('./pages/Replay').then((page) => ({ default: page.Replay })))

// the frame of the replay page, there while its code arrives
const replayFrame = (
  <div className="page pb-10 pt-[clamp(1.5rem,5vh,4rem)]" role="status">
    <span className="label">Loading the replay</span>
  </div>
)

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Landing />} />
        <Route path="account" element={<Account />} />
        <Route
          path="replay"
          element={
            <Suspense fallback={replayFrame}>
              <Replay />
            </Suspense>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
