// Where windows open: the last size and place, fitted to the screen as it is now, so a window
// never opens partly off screen or taller than a laptop display. Free of Electron, so tested.
import { readFileSync } from 'node:fs'
import { safeWrite } from './safeWrite'

export interface Rect { x: number; y: number; width: number; height: number }
export interface WindowState { bounds?: Rect; maximized?: boolean }

export const DEFAULT_SIZE = { width: 1400, height: 900 }
export const MIN_SIZE = { width: 1000, height: 640 }
/** Each new window opens this far down and right of the last, so none hides another. */
export const CASCADE = 28

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

/** The smallest a window may be on this screen: the usual minimum, or the whole screen if smaller. */
export const minimumFor = (area: Rect) => ({ width: Math.min(MIN_SIZE.width, area.width), height: Math.min(MIN_SIZE.height, area.height) })

/** The remembered (or default) size and place, moved and shrunk to lie wholly inside `area`. */
export function fitBounds(wanted: Partial<Rect> | undefined, area: Rect, offset = 0): Rect {
  const min = minimumFor(area)
  const width = Math.round(clamp(wanted?.width ?? DEFAULT_SIZE.width, min.width, area.width))
  const height = Math.round(clamp(wanted?.height ?? DEFAULT_SIZE.height, min.height, area.height))
  const placed = typeof wanted?.x === 'number' && typeof wanted?.y === 'number'
  const x = (placed ? wanted.x! : area.x + (area.width - width) / 2) + offset
  const y = (placed ? wanted.y! : area.y + (area.height - height) / 2) + offset
  return {
    x: Math.round(clamp(x, area.x, area.x + area.width - width)),
    y: Math.round(clamp(y, area.y, area.y + area.height - height)),
    width, height,
  }
}

const isRect = (r: unknown): r is Rect =>
  !!r && typeof r === 'object' && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((r as Record<string, unknown>)[k]))

export function readWindowState(file: string): WindowState {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { bounds?: unknown; maximized?: unknown }
    return { bounds: isRect(raw.bounds) ? raw.bounds : undefined, maximized: raw.maximized === true }
  } catch {
    return {}
  }
}

export const writeWindowState = (file: string, state: WindowState): Promise<void> => safeWrite(file, JSON.stringify(state))
