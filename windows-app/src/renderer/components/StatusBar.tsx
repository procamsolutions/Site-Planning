import type { ProjectStore } from '../../shared/editor/store'
import { formatNumber } from '../../shared/export/format'
import { sumLengths } from '../../shared/model/project'
import { FEET_PER_METER } from '../../shared/geometry/optics'
import { formatCoordinate, lengthSymbol } from '../../shared/model/units'
import { Icon } from './Icon'
import { useCursor } from '../useStore'

/** Redraws on its own as the pointer moves, without the rest of the window. */
function CursorReadout({ store }: { store: ProjectStore }) {
  const cursor = useCursor(store)
  return <span className="cursor">{cursor ? `X ${formatCoordinate(cursor[0])}   Y ${formatCoordinate(cursor[1])}` : `X — ${lengthSymbol()}   Y — ${lengthSymbol()}`}</span>
}

export function StatusBar({ store }: { store: ProjectStore }) {
  const { project } = store
  const cable = sumLengths(project.cableRuns)
  return (
    <footer className="status">
      <CursorReadout store={store} />
      <span><Icon name="camera" size={13} /> {project.cameras.length} cameras</span>
      <span><Icon name="device" size={13} /> {project.devices.length} devices</span>
      <span><Icon name="recorder" size={13} /> {project.recorders.length} recorders</span>
      <span><Icon name="cable" size={13} /> {formatNumber(cable, 1, 1)} m ({formatNumber(cable * FEET_PER_METER, 0, 0)} ft) cable</span>
      <span className="spacer" />
      <span className="hint-text">{store.statusHint}</span>
      {project.canvasMode === 'floorPlan' && <span className="secondary">{formatNumber(project.pixelsPerMeter, 1, 1)} px/m</span>}
    </footer>
  )
}
