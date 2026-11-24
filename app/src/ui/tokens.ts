export type Rgb = readonly [number, number, number]

// the canvas cannot read the stylesheet, so these repeat the theme in index.css
export const BONE: Rgb = [232, 227, 214]
export const SIGNAL: Rgb = [255, 74, 28]
export const RISK: Rgb = [141, 179, 199]

export const rgba = ([r, g, b]: Rgb, alpha = 1): string => `rgba(${r}, ${g}, ${b}, ${alpha})`

export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
