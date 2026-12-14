import type { ProjectStore } from '../../shared/editor/store'
import { formatNumber } from '../../shared/export/format'
import { sumLengths } from '../../shared/model/project'
import { FEET_PER_METER } from '../../shared/geometry/optics'
import { Icon } from './Icon'

export function StatusBar({ store }: { store: ProjectStore }) {
  const { project, cursorMeters: cursor } = store
  const cable = sumLengths(project.cableRuns)
  const two = (v: number) => formatNumber(v, 2, 2)
  return (
    <footer className="status">
      <span className="cursor">{cursor ? `X ${two(cursor[0])} m   Y ${two(cursor[1])} m` : 'X — m   Y — m'}</span>
      <span><Icon name="camera" size={13} /> {project.cameras.length} cameras</span>
      <span><Icon name="recorder" size={13} /> {project.recorders.length} recorders</span>
      <span><Icon name="cable" size={13} /> {formatNumber(cable, 1, 1)} m ({formatNumber(cable * FEET_PER_METER, 0, 0)} ft) cable</span>
      <span className="spacer" />
      <span className="hint-text">{store.statusHint}</span>
      {project.canvasMode === 'floorPlan' && <span className="secondary">{formatNumber(project.pixelsPerMeter, 1, 1)} px/m</span>}
    </footer>
  )
}
