const REST = 1e-4

/** A damped spring. A ratio of 1 arrives without passing the target. */
export class Spring {
  value: number
  target: number
  velocity = 0
  private readonly stiffness: number
  private readonly damping: number

  constructor(value: number, stiffness: number, ratio = 1) {
    this.value = value
    this.target = value
    this.stiffness = stiffness
    this.damping = 2 * ratio * Math.sqrt(stiffness)
  }

  snap(value: number) {
    this.value = value
    this.target = value
    this.velocity = 0
  }

  /** Advances by `dt` seconds. `unit` is the size of one whole in this spring's units. False once at rest. */
  step(dt: number, unit = 1): boolean {
    const force = this.stiffness * (this.target - this.value) - this.damping * this.velocity
    this.velocity += force * dt
    this.value += this.velocity * dt
    if (Math.abs(this.velocity) < REST * unit * 10 && Math.abs(this.target - this.value) < REST * unit) {
      this.value = this.target
      this.velocity = 0
      return false
    }
    return true
  }
}

/**
 * A length that arrives fast, stops dead and gives a little before it
 * settles: the travel is one spring, the give after arrival another.
 */
export class Braked {
  private readonly travel: Spring
  private readonly give = new Spring(0, 900)
  private heading = 0

  constructor(value: number, tempo = 1) {
    this.travel = new Spring(value, 520 * tempo)
  }

  get target(): number {
    return this.travel.target
  }

  get value(): number {
    return this.travel.value + this.give.value
  }

  set(target: number, unit: number) {
    const change = target - this.travel.target
    if (Math.abs(change) > unit * 0.004) this.heading = Math.sign(change)
    this.travel.target = target
  }

  snap(value: number) {
    this.travel.snap(value)
    this.give.snap(0)
    this.heading = 0
  }

  /** `kick` is how hard the stop is felt, in units per second. */
  step(dt: number, unit: number, kick: number): boolean {
    const moving = this.travel.step(dt, unit)
    if (this.heading !== 0 && Math.abs(this.travel.target - this.travel.value) < unit * 0.003) {
      this.give.velocity = -this.heading * kick
      this.heading = 0
    }
    const giving = this.give.step(dt, unit)
    return moving || giving
  }
}
