export type Point = [number, number]
export type Box = [x: number, y: number, width: number, height: number]

export type NodeId = 'owner' | 'anyone' | 'vault' | 'authority' | 'phoenix' | 'outside'
export type ConnectorId = 'ask' | 'pay' | 'settle' | 'sign' | 'order' | 'move' | 'read' | 'liquidate'

/** Where everything stands, in the units of the drawing. The same diagram has a wide and a tall arrangement. */
export interface Layout {
  width: number
  height: number
  nodes: Record<NodeId, Box>
  /** The outline of the program, around the vault and its authority. */
  program: Box
  /** The limit: a line between the authority and Phoenix. */
  limit: [Point, Point]
  connectors: Record<ConnectorId, Point[]>
  /** How far along `move` the limit line stands, 0 to 1. */
  limitOnMove: number
}

export const WIDE: Layout = {
  width: 1200,
  height: 500,
  nodes: {
    anyone: [20, 40, 200, 86],
    owner: [20, 236, 200, 114],
    vault: [350, 40, 370, 134],
    authority: [350, 228, 370, 112],
    phoenix: [880, 196, 300, 160],
    outside: [880, 396, 300, 100],
  },
  program: [320, 4, 430, 364],
  limit: [
    [800, 0],
    [800, 384],
  ],
  connectors: {
    settle: [
      [220, 83],
      [350, 83],
    ],
    ask: [
      [220, 268],
      [285, 268],
      [285, 142],
      [350, 142],
    ],
    pay: [
      [220, 316],
      [350, 316],
    ],
    sign: [
      [535, 174],
      [535, 228],
    ],
    order: [
      [720, 256],
      [880, 256],
    ],
    move: [
      [720, 308],
      [880, 308],
    ],
    read: [
      [1030, 196],
      [1030, 100],
      [720, 100],
    ],
    liquidate: [
      [1030, 396],
      [1030, 356],
    ],
  },
  limitOnMove: 0.5,
}

export const TALL: Layout = {
  width: 360,
  height: 930,
  nodes: {
    owner: [16, 16, 156, 104],
    anyone: [188, 16, 156, 104],
    vault: [28, 184, 304, 132],
    authority: [28, 362, 304, 112],
    phoenix: [28, 582, 304, 142],
    outside: [28, 786, 304, 128],
  },
  program: [8, 152, 344, 340],
  limit: [
    [0, 536],
    [360, 536],
  ],
  connectors: {
    ask: [
      [66, 120],
      [66, 184],
    ],
    pay: [
      [120, 120],
      [120, 138],
      [18, 138],
      [18, 418],
      [28, 418],
    ],
    settle: [
      [266, 120],
      [266, 184],
    ],
    sign: [
      [180, 316],
      [180, 362],
    ],
    order: [
      [120, 474],
      [120, 582],
    ],
    move: [
      [240, 474],
      [240, 582],
    ],
    read: [
      [332, 650],
      [346, 650],
      [346, 250],
      [332, 250],
    ],
    liquidate: [
      [180, 786],
      [180, 724],
    ],
  },
  limitOnMove: 0.574,
}

/** The point a share of the way along a line of straight runs. */
export function along(points: Point[], share: number): Point {
  const runs = points.slice(1).map((point, i) => Math.hypot(point[0] - points[i][0], point[1] - points[i][1]))
  let left = Math.max(0, Math.min(1, share)) * runs.reduce((sum, run) => sum + run, 0)
  for (let i = 0; i < runs.length; i++) {
    if (left <= runs[i] || i === runs.length - 1) {
      const t = runs[i] === 0 ? 0 : left / runs[i]
      return [points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t]
    }
    left -= runs[i]
  }
  return points[points.length - 1]
}

/** The part of a line of straight runs from its start up to a share of the way along. */
export function upTo(points: Point[], share: number): Point[] {
  const runs = points.slice(1).map((point, i) => Math.hypot(point[0] - points[i][0], point[1] - points[i][1]))
  let left = Math.max(0, Math.min(1, share)) * runs.reduce((sum, run) => sum + run, 0)
  const kept: Point[] = [points[0]]
  for (let i = 0; i < runs.length && left > 0; i++) {
    kept.push(left >= runs[i] ? points[i + 1] : along([points[i], points[i + 1]], left / runs[i]))
    left -= runs[i]
  }
  return kept
}

/** The two parts each connector joins, in the direction it is drawn. */
export const ENDS: Record<ConnectorId, [NodeId, NodeId]> = {
  ask: ['owner', 'vault'],
  pay: ['owner', 'authority'],
  settle: ['anyone', 'vault'],
  sign: ['vault', 'authority'],
  order: ['authority', 'phoenix'],
  move: ['authority', 'phoenix'],
  read: ['phoenix', 'vault'],
  liquidate: ['outside', 'phoenix'],
}
