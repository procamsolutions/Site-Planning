// Colors used by the plan overlay (Canvas/PlanColorUI.swift and PlanOverlayView.swift).
import type { CableRun, CableType, CanvasMode, PlanColor, WallKind, WallSegment } from '../shared/model/types'
import type { DORILevel } from '../shared/geometry/optics'
import { COLORS, planColor } from '../shared/model/defaults'

export const css = (c: PlanColor): string =>
  `rgba(${Math.round(c.red * 255)}, ${Math.round(c.green * 255)}, ${Math.round(c.blue * 255)}, ${c.opacity})`

export const hex = (c: PlanColor): string =>
  '#' + [c.red, c.green, c.blue].map((v) => Math.round(Math.min(Math.max(v, 0), 1) * 255).toString(16).padStart(2, '0')).join('')

export const fromHex = (value: string): PlanColor => planColor(parseInt(value.slice(1), 16))

export const DORI_COLORS: Record<DORILevel, string> = {
  Identification: '#ff3b30', Recognition: '#ff9500', Observation: '#ffcc00', Detection: '#34c759',
}

export const CABLE_STYLE: Record<CableType, { color: string; dash: string }> = {
  Cat6: { color: '#007aff', dash: '10 5' }, Cat5e: { color: '#30b0c7', dash: '5 5' },
  'Coax RG59': { color: '#ff9500', dash: '14 4 3 4' }, Fiber: { color: '#af52de', dash: '1 5' },
}
export const cableColor = (run: CableRun): string => (run.color ? css(run.color) : CABLE_STYLE[run.cableType].color)

export function automaticWallColor(mode: CanvasMode, kind: WallKind): PlanColor {
  if (kind === 'Full Wall') return mode === 'floorPlan' ? COLORS.Charcoal : COLORS.White
  return kind === 'Doorway' ? planColor(0x0fa3c8) : COLORS.Green
}
export const wallColor = (wall: WallSegment, mode: CanvasMode): PlanColor => wall.color ?? automaticWallColor(mode, wall.kind)

export const halo = (c: PlanColor): string =>
  0.2126 * c.red + 0.7152 * c.green + 0.0722 * c.blue > 0.5 ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.75)'

export const NAMED_SWATCHES: [string, PlanColor][] = Object.entries(COLORS)
