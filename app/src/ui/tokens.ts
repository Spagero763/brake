export type Rgb = readonly [number, number, number]

// the canvas cannot read the stylesheet, so these repeat the theme in index.css
export const INK: Rgb = [23, 24, 26]
export const WELL: Rgb = [213, 210, 202]
export const SIGNAL: Rgb = [229, 25, 11]
export const WAIT: Rgb = [240, 165, 0]
export const RISK: Rgb = [45, 101, 135]
export const RISK_WASH: Rgb = [213, 226, 234]

export const rgba = ([r, g, b]: Rgb, alpha = 1): string => `rgba(${r}, ${g}, ${b}, ${alpha})`

export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
