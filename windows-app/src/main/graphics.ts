// "Use Software 3D": for computers whose graphics driver can't run the 3D view (some virtual
// machines, Remote Desktop, old or blocklisted drivers). Read before the app starts, because
// Chromium decides how to draw at launch.
import { readFileSync } from 'node:fs'
import { safeWrite } from './safeWrite'

export function readSoftware3D(file: string): boolean {
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { software3D?: unknown }).software3D === true
  } catch {
    return false
  }
}

export const writeSoftware3D = (file: string, software3D: boolean): Promise<void> => safeWrite(file, JSON.stringify({ software3D }))
