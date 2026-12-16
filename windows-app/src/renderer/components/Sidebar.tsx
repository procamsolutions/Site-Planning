// Project setup and the inventory tree (Workspace/SidebarView.swift).
import type { ProjectStore, SelectionKind } from '../../shared/editor/store'
import type { ReactNode } from 'react'
import { floorByID, floorsTopDown, storeyHeight } from '../../shared/model/floors'
import { activeCameraCount } from '../../shared/model/project'
import { isValidIPv4 } from '../../shared/model/defaults'
import { formatNumber } from '../../shared/export/format'
import { deviceKindTitle } from '../../shared/model/devices'
import { FEET_PER_METER_EXACT, formatLength, fromDisplay, lengthSymbol, toDisplay, unitSystem } from '../../shared/model/units'
import { NumberInput, Row, Segmented, Select } from './fields'
import { Icon, type IconName } from './Icon'
import { AddPhotosButton, PhotoImage } from './Photos'

export function Sidebar({ store, onImport }: { store: ProjectStore; onImport: () => void }) {
  const { project } = store
  const plan = store.floorProject
  const floor = floorByID(project, store.currentFloorID)
  const measured = store.referenceLengthMeters

  const item = (kind: SelectionKind, id: string, icon: IconName | ReactNode, title: string, lines: ReactNode, trailing?: ReactNode) => (
    <li key={id}>
      <button className={`item${store.isSelected(kind, id) ? ' selected' : ''}`} onClick={() => store.select({ kind, id })}>
        {typeof icon === 'string' ? <Icon name={icon as IconName} /> : icon}
        <span className="text"><span>{title}</span>{lines}</span>
        {trailing}
      </button>
    </li>
  )

  return (
    <nav className="sidebar" aria-label="Project">
      <h2>Project Setup</h2>
      <div className="stack">
        <Segmented label="Background" value={project.canvasMode} onChange={(mode) => store.setCanvasMode(mode)}
          options={[['map', 'Satellite', 'Satellite'], ['floorPlan', 'Floor Plan', 'Floor Plan']]} />
        {project.canvasMode === 'floorPlan'
          ? <button onClick={onImport}><Icon name="import" size={14} /> Import Floor Plan…</button>
          : (
            <>
              <label className="toggle">
                <input type="checkbox" checked={store.isMapLocked} disabled={!store.mapCamera}
                  onChange={(e) => (e.target.checked ? store.lockMap() : store.unlockMap())} /> Lock Map & Calibrate
              </label>
              <button title="Moves the plan's 0,0 origin to the center of the visible map"
                disabled={store.isMapLocked || !store.mapCamera} onClick={() => store.reanchorMapOrigin()}>
                Re-anchor Plan to Map Center
              </button>
            </>
          )}
      </div>

      <h2>Floors</h2>
      <div className="stack">
        <Select label="Floor" value={store.currentFloorID ?? ''} options={floorsTopDown(project).map((f) => [f.id, f.name] as const)}
          onChange={(id) => store.setCurrentFloor(id)} />
        {floor && (
          <>
            <input aria-label="Floor Name" type="text" placeholder="Floor name" value={floor.name}
              onChange={(e) => store.renameFloor(floor.id, e.target.value)} />
            <Row label="Floor Height">
              <NumberInput key={floor.id} label="Floor Height" value={toDisplay(storeyHeight(project, floor))}
                onCommit={(v) => store.setFloorHeight(floor.id, fromDisplay(v))} />
              <span className="unit">{lengthSymbol()}</span>
            </Row>
          </>
        )}
        <div className="buttons">
          <button title="New floors start with a copy of this floor's walls" onClick={() => store.addFloor(false)}>Add Floor Above</button>
          <button title="New floors start with a copy of this floor's walls" onClick={() => store.addFloor(true)}>Add Basement</button>
          <button aria-label="Delete Floor" title="Delete this floor and everything on it" disabled={project.floors.length < 2}
            onClick={() => {
              if (floor && confirm(`Delete “${floor.name}”?\n\nIts walls, cameras, office devices, recorders and cables are removed. Photos are kept but unpinned.`)) {
                store.deleteFloor(floor.id)
              }
            }}><Icon name="trash" size={14} /></button>
        </div>
      </div>

      <h2>Scale Calibration</h2>
      <div className="stack">
        <button onClick={() => { store.setTool('reference'); store.clearReferenceLine() }}>
          <Icon name="reference" size={14} /> Draw Reference Line
        </button>
        {measured !== null && <Row label="Line on canvas">{formatLength(measured, 2)}</Row>}
        {project.canvasMode === 'floorPlan' ? (
          <>
            <Row label="Known length">
              <NumberInput label="Known length" value={store.referenceLength} onCommit={(v) => store.set({ referenceLength: v })} />
              <Select label="Unit" value={store.referenceUnit} options={[['m', 'm'], ['ft', 'ft']]}
                onChange={(v) => store.set({ referenceUnit: v })} />
            </Row>
            <div className="buttons">
              <button disabled={!store.canApplyCalibration} onClick={() => store.requestCalibration()}>Apply Scale</button>
              <span className="spacer" />
              <span className="secondary" title="Current floor-plan scale">{unitSystem() === 'feet'
                ? `${formatNumber(project.pixelsPerMeter / FEET_PER_METER_EXACT, 1, 1)} px/ft`
                : `${formatNumber(project.pixelsPerMeter, 1, 1)} px/m`}</span>
            </div>
            {store.calibrationWarningCount !== null && (
              <div className="smart-note warn" role="alertdialog" aria-label="Calibration rescales verified dimensions">
                <strong>Calibration rescales {store.calibrationWarningCount} verified {store.calibrationWarningCount === 1 ? 'dimension' : 'dimensions'}</strong>
                <p className="hint">Locked lengths are rescaled with the plan, and verified readings become ordinary measurements. You can undo this.</p>
                <button className="primary" onClick={() => store.applyCalibration()}>Rescale and Continue</button>{' '}
                <button onClick={() => store.cancelCalibration()}>Cancel</button>
              </div>
            )}
          </>
        ) : <p className="hint">Use the reference line to check a known distance.</p>}
      </div>

      <h2>Recorders</h2>
      <ul>
        {!plan.recorders.length && <li className="secondary none">No recorders on this floor</li>}
        {plan.recorders.map((r) => {
          const active = activeCameraCount(project, r)
          return item('recorder', r.id, 'recorder', r.name, <small>{r.recorderType}</small>,
            <span className={`channels ${active > r.totalChannels ? 'over' : active === r.totalChannels ? 'full' : ''}`}>{active}/{r.totalChannels} Ch</span>)
        })}
      </ul>

      <h2>Cameras</h2>
      <ul>
        {!plan.cameras.length && <li className="secondary none">No cameras on this floor</li>}
        {plan.cameras.map((c) => item('camera', c.id, 'camera', c.name, (
          <>
            {c.coverageAreaLabel && <small>{c.coverageAreaLabel}</small>}
            <small className={`mono${c.ipAddress && !isValidIPv4(c.ipAddress) ? ' bad' : ''}`}>{c.ipAddress || 'No IP'}</small>
          </>
        )))}
      </ul>

      <h2>Office Devices</h2>
      <ul>
        {!plan.devices.length && <li className="secondary none">No office devices on this floor</li>}
        {plan.devices.map((d) => item('device', d.id, d.kind, d.name, (
          <>
            <small>{d.locationLabel ? `${deviceKindTitle(d)} · ${d.locationLabel}` : deviceKindTitle(d)}</small>
            <small className={`mono${d.ipAddress && !isValidIPv4(d.ipAddress) ? ' bad' : ''}`}>{d.ipAddress || 'No IP'}</small>
          </>
        )))}
      </ul>

      <h2>Site Photos</h2>
      <div className="stack">
        <AddPhotosButton subject={store.selectedPhotoSubject} />
        <p className="hint">Photos added while a camera, device or recorder is selected are linked to it.</p>
      </div>
      <ul>
        {[...project.photos].reverse().map((photo) => item('photo', photo.id, <PhotoImage data={photo.imageData} className="thumb" />,
          photo.caption || 'Untitled Photo', <small>{store.photoSummary(photo)}</small>))}
      </ul>
    </nav>
  )
}
