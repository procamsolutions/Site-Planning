import { newFloor } from '../../src/shared/model/defaults'
import type { Project } from '../../src/shared/model/types'

/** An empty floor-plan project. */
export function blankProject(): Project {
  return {
    name: 'Test', canvasMode: 'floorPlan', pixelsPerMeter: 50, floorPlanRotationDegrees: 0,
    cameras: [], recorders: [], devices: [], cableRuns: [], walls: [], floors: [newFloor(0)], photos: [], doors: [],
  }
}
