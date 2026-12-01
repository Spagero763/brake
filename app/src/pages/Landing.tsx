import { Hero } from './landing/Hero'
import { Inside } from './landing/sections/Inside'
import { Proof } from './landing/sections/Proof'
import { Rules } from './landing/sections/Rules'
import { TryIt } from './landing/sections/TryIt'
import { TwoKeys } from './landing/sections/TwoKeys'
import { WhoLoses } from './landing/sections/WhoLoses'

export function Landing() {
  return (
    <>
      <Hero />
      <WhoLoses />
      <Rules />
      <TwoKeys />
      <Inside />
      <TryIt />
      <Proof />
    </>
  )
}
