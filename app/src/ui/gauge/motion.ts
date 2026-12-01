import { Braked, Spring } from './spring'

export interface Reading {
  limit: number
  lost: number
  risk: number
  /** What a trade being considered would add. Zero for none. */
  ghost: number
  /** A looser limit waiting out its delay. */
  queued: number | null
  /** The program would turn the trade down. */
  refused: boolean
  /** Least value the whole track stands for. It never stands for less than the limit. */
  floor: number
  /** New risk is barred for now, whatever room there is. */
  locked?: boolean
  /** Counts blows to the limit line from outside the gauge. Each new value knocks it once. */
  knock?: number
}

export interface Frame {
  /** Value at the right end of the track. */
  scale: number
  limit: number
  lost: number
  risk: number
  ghostFrom: number
  ghostTo: number
  /** The full amount asked for, which is more than fits when it is clamped. */
  asked: number
  presence: number
  /** 0 is a trade that fits, 1 one the program refuses. */
  heat: number
  /** How hard the ghost is pressed against the limit, 0 to 1. */
  squeeze: number
  /** How far the limit line is knocked off its place, in pixels. */
  jolt: number
  queued: number | null
  /** How far the bars of a lock have swept from the limit line across the room, 0 to 1. */
  lock: number
}

/** Share of the track the ghost is held off the line once it has been pushed back. */
const STANDOFF = 0.012

const scaleOf = (r: Reading) => Math.max(r.limit, r.queued ?? 0, r.floor, 1e-9)

/**
 * How the gauge moves. Lengths arrive fast and stop dead. A trade that would
 * cross the limit runs into the line at speed, is caught there, bunches up
 * and is pushed back off it.
 */
export class GaugeMotion {
  private reading: Reading
  private readonly scale: Spring
  private readonly limit: Braked
  private readonly lost: Braked
  private readonly risk: Braked
  private readonly head: Spring
  private readonly presence = new Spring(0, 420)
  private readonly heat = new Spring(0, 380)
  private readonly squeeze = new Spring(0, 240, 0.5)
  private readonly jolt = new Spring(0, 620, 0.42)
  private readonly lock: Spring
  private asked = 0
  private caught = false

  /** `tempo` under 1 slows the lengths down, for a gauge that is watched and not worked. */
  constructor(reading: Reading, tempo = 1) {
    this.reading = reading
    this.scale = new Spring(scaleOf(reading), 300)
    this.limit = new Braked(reading.limit, tempo)
    this.lost = new Braked(reading.lost, tempo)
    this.risk = new Braked(reading.risk, tempo)
    this.lock = new Spring(0, 300 * tempo)
    this.head = new Spring(reading.lost + reading.risk, 640, 0.85)
    this.set(reading, true)
  }

  private get used(): number {
    return this.reading.lost + this.reading.risk
  }

  private get over(): number {
    return Math.max(0, this.used + this.reading.ghost - this.reading.limit)
  }

  private get pressure(): number {
    const { ghost } = this.reading
    return ghost > 0 && this.over > 0 ? Math.min(1, 0.4 + (0.6 * this.over) / ghost) : 0
  }

  set(reading: Reading, immediate: boolean) {
    const appearing = this.reading.ghost === 0 && reading.ghost > 0
    if (!immediate && reading.knock !== this.reading.knock) {
      this.jolt.velocity = 240
      this.squeeze.velocity = 12
    }
    this.reading = reading
    const unit = scaleOf(reading)
    this.scale.target = unit
    this.limit.set(reading.limit, unit)
    this.lost.set(reading.lost, unit)
    this.risk.set(reading.risk, unit)
    if (reading.ghost > 0) this.asked = reading.ghost
    if (appearing) this.head.snap(this.lost.value + this.risk.value)

    const clamped = this.over > 0
    if (!clamped || reading.ghost === 0) this.caught = false
    this.head.target = this.caught ? reading.limit - unit * STANDOFF : this.used + reading.ghost
    this.presence.target = reading.ghost > 0 ? 1 : 0
    this.heat.target = reading.ghost > 0 && reading.refused ? 1 : 0
    this.squeeze.target = this.pressure
    this.lock.target = reading.locked ? 1 : 0

    if (!immediate) return
    this.caught = clamped && reading.ghost > 0
    this.scale.snap(unit)
    this.limit.snap(reading.limit)
    this.lost.snap(reading.lost)
    this.risk.snap(reading.risk)
    this.head.snap(this.caught ? Math.max(this.used, reading.limit - unit * STANDOFF) : this.used + reading.ghost)
    this.presence.snap(this.presence.target)
    this.heat.snap(this.heat.target)
    this.squeeze.snap(this.pressure)
    this.jolt.snap(0)
    this.lock.snap(this.lock.target)
  }

  /** The moment the leading edge meets the line: it stops there and the line takes the blow. */
  private impact(unit: number) {
    const speed = this.head.velocity / unit
    this.caught = true
    this.head.value = this.limit.value
    this.head.velocity = -0.3 * this.head.velocity
    this.head.target = Math.max(this.used, this.reading.limit - unit * STANDOFF)
    this.jolt.velocity = Math.min(260, 60 + speed * 26)
    this.squeeze.velocity = 9
  }

  /** Advances by `dt` seconds. False once everything is at rest. */
  step(dt: number): boolean {
    const unit = this.scale.value
    const kick = unit * 0.4
    let active = this.scale.step(dt, unit)
    active = this.limit.step(dt, unit, kick) || active
    active = this.lost.step(dt, unit, kick) || active
    active = this.risk.step(dt, unit, kick) || active
    active = this.head.step(dt, unit) || active
    if (!this.caught && this.reading.ghost > 0 && this.over > 0 && this.head.value >= this.limit.value) this.impact(unit)
    active = this.presence.step(dt) || active
    active = this.heat.step(dt) || active
    active = this.squeeze.step(dt) || active
    active = this.jolt.step(dt, 100) || active
    active = this.lock.step(dt) || active
    return active
  }

  frame(): Frame {
    const from = this.lost.value + this.risk.value
    return {
      scale: this.scale.value,
      limit: this.limit.value,
      lost: this.lost.value,
      risk: this.risk.value,
      ghostFrom: from,
      ghostTo: Math.max(from, Math.min(this.head.value, this.limit.value)),
      asked: this.asked,
      presence: this.presence.value,
      heat: this.heat.value,
      squeeze: Math.max(0, Math.min(1.2, this.squeeze.value)),
      jolt: this.jolt.value,
      queued: this.reading.queued,
      lock: Math.max(0, Math.min(1, this.lock.value)),
    }
  }
}
