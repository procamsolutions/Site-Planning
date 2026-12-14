// Swift behaviours that differ from the obvious JavaScript.

/** Swift's `.rounded()` rounds halves away from zero (`Math.round` rounds them up). */
export const swiftRound = (x: number): number => (x < 0 ? -Math.round(-x) : Math.round(x))
export const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi)
