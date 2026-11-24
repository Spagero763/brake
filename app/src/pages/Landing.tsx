import { Calls } from './landing/Calls'
import { Cannot } from './landing/Cannot'
import { Hero } from './landing/Hero'
import { Measured } from './landing/Measured'
import { Rules } from './landing/Rules'
import { SecondKey } from './landing/SecondKey'

export function Landing() {
  return (
    <>
      <Hero />
      <Rules />
      <SecondKey />
      <Measured />
      <Cannot />
      <Calls />
    </>
  )
}
