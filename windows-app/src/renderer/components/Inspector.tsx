// The right column, switching on what's selected (Inspector/*.swift).
import { useState } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import { WALL_THICKNESS_RANGE } from '../../shared/editor/store'
import {
  CABLE_TYPES, BODY_STYLES, CAMERA_MOUNTS, DOOR_KINDS, RECORDER_TYPES, WALL_KINDS,
  type CableRun, type CameraNode, type Door, type OfficeDevice, type RecorderNode, type WallSegment, type WallWindow,
} from '../../shared/model/types'
import { DEVICE_GROUPS, DEVICE_KINDS } from '../../shared/model/devices'
import {
  CAMERA_PRESETS, CHANNEL_PRESETS, DOOR_WIDTHS, FOCAL_LENGTH_PRESETS, RECORDER_PRESETS, RESOLUTION_PRESETS, SENSOR_PRESETS,
  applyCameraPreset, isValidIPv4, presetMatches, recorderPresetMatches,
} from '../../shared/model/defaults'
import {
  activeCameraCount, cameraByID, deviceByID, devicesWiredTo, recorderByID, routedLengthMeters, sumLengths, totalLengthMeters,
} from '../../shared/model/project'
import { cameraDORI, cameraFOV, DORI_LEVELS, DORI_PPM } from '../../shared/geometry/optics'
import { nearBlindRadius, occludesView } from '../../shared/geometry/coverage'
import { doorHeight, doorOccludes, doorSwings, wallLength } from '../../shared/geometry/door'
import { formatNumber } from '../../shared/export/format'
import { formatLength, formatSmall } from '../../shared/model/units'
import { CABLE_STYLE, DORI_COLORS, automaticWallColor, css } from '../colors'
import { GroupedSelect, LengthField, NumberField, Row, Section, Segmented, Select, Slider, TextField } from './fields'
import { ColorControl } from './Toolbar'
import { DevicePhotos, PhotoEditor } from './Photos'
import { Icon } from './Icon'
import { ExactDoorSection, ExactWallSection, ExactWindowSection } from './SmartMeasure'
import { Logins } from './Logins'
import { RackEquipment } from './RackEquipment'
import { CameraFeed } from './CameraFeed'

const same = <T extends string>(values: readonly T[]) => values.map((v) => [v, v] as const)
const deg = (value: number) => `${formatNumber(value, 1, 1)}°`

export function Inspector({ store }: { store: ProjectStore }) {
  const { selection, project } = store
  const find = <T extends { id: string }>(list: T[]) => list.find((i) => i.id === selection?.id)
  let content = null
  if (selection?.kind === 'camera') {
    const camera = find(project.cameras)
    content = camera && <Camera key={camera.id} store={store} camera={camera} />
  } else if (selection?.kind === 'recorder') {
    const recorder = find(project.recorders)
    content = recorder && <Recorder key={recorder.id} store={store} recorder={recorder} />
  } else if (selection?.kind === 'device') {
    const device = find(project.devices)
    content = device && <Device key={device.id} store={store} device={device} />
  } else if (selection?.kind === 'cable') {
    const cable = find(project.cableRuns)
    content = cable && <Cable key={cable.id} store={store} cable={cable} />
  } else if (selection?.kind === 'wall') {
    const wall = find(project.walls)
    content = store.selectedWallIDs.size > 1 ? <MultiWall store={store} /> : wall && <Wall key={wall.id} store={store} wall={wall} />
  } else if (selection?.kind === 'door') {
    const door = find(project.doors)
    content = door && <DoorEditor key={door.id} store={store} door={door} />
  } else if (selection?.kind === 'window') {
    const win = (project.windows ?? []).find((w) => w.id === selection.id)
    content = win && <WindowEditor key={win.id} store={store} window={win} />
  } else if (selection?.kind === 'photo') {
    const photo = find(project.photos)
    content = photo && <PhotoEditor key={photo.id} store={store} photo={photo} />
  }
  return (
    <aside className="inspector" aria-label="Inspector">
      {content || (
        <div className="empty"><h2>No Selection</h2><p>Select a camera, office device, recorder, cable, or wall on the canvas or in the sidebar.</p></div>
      )}
    </aside>
  )
}

const DeleteButton = ({ store, title }: { store: ProjectStore; title: string }) => (
  <button className="destructive" onClick={() => store.deleteSelection()}><Icon name="trash" size={14} /> {title}</button>
)

function IPField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const valid = isValidIPv4(value)
  return (
    <Row label="IP Address">
      <input aria-label="IP Address" className="mono" type="text" value={value} placeholder="192.168.1.64"
        onChange={(e) => onChange(e.target.value)} />
      {value && <span className={valid ? 'ok' : 'warn'} title={valid ? 'Valid IPv4 address' : 'Not a valid IPv4 address'}>{valid ? '✓' : '⚠'}</span>}
    </Row>
  )
}

function Camera({ store, camera }: { store: ProjectStore; camera: CameraNode }) {
  const [tab, setTab] = useState<'optics' | 'network'>('optics')
  const edit = (recipe: (c: CameraNode) => void) => store.edit('cameras', camera.id, recipe)
  const fov = cameraFOV(camera)
  const dori = cameraDORI(camera)
  const range = camera.lensRangeMM
  const recorder = recorderByID(store.project, camera.assignedRecorderID)
  const runs = store.project.cableRuns.filter((r) => r.cameraID === camera.id)
  const withCurrent = <T extends { name: string }>(presets: T[], current: T) =>
    presets.some((p) => JSON.stringify(p) === JSON.stringify(current)) ? presets : [...presets, current]
  const sensors = withCurrent(SENSOR_PRESETS, camera.sensorFormat)
  const resolutions = withCurrent(RESOLUTION_PRESETS, camera.resolution)
  const indexOfCurrent = <T,>(list: T[], current: T) => String(list.findIndex((p) => JSON.stringify(p) === JSON.stringify(current)))

  return (
    <>
      <Segmented label="Section" value={tab} onChange={setTab}
        options={[['optics', 'Optics & Position', 'Optics & Position'], ['network', 'Network & Location', 'Network & Location']]} />
      <button aria-pressed={store.showCameraFeed} className={store.showCameraFeed ? 'primary' : undefined}
        title="Render the view from this camera’s exact position, yaw, tilt and field of view"
        onClick={() => store.set({ showCameraFeed: !store.showCameraFeed })}>
        <Icon name="camera" size={14} /> Preview Camera Feed
      </button>
      {store.showCameraFeed && <CameraFeed store={store} camera={camera} />}
      {tab === 'optics' ? (
        <>
          <Section title="Hardware Preset" footer="Presets fill in style, lens, sensor, resolution and IR range. All fields stay editable.">
            <Row label="Preset">
              <Select label="Preset" value={CAMERA_PRESETS.find((p) => presetMatches(p, camera))?.id ?? ''}
                options={[['', 'Custom'], ...CAMERA_PRESETS.map((p) => [p.id, p.name] as const)]}
                onChange={(id) => {
                  const preset = CAMERA_PRESETS.find((p) => p.id === id)
                  if (preset) edit((c) => applyCameraPreset(preset, c))
                }} />
            </Row>
          </Section>
          <Section title="Housing" footer="Cameras dropped near a wall mount on it (hold Alt to place freely).">
            <Row label="Style">
              <Segmented label="Style" value={camera.bodyStyle} options={BODY_STYLES.map((s) => [s, s] as const)}
                onChange={(v) => edit((c) => { c.bodyStyle = v })} />
            </Row>
            <Row label="Mount">
              <Segmented label="Mount" value={camera.mount} options={CAMERA_MOUNTS.map((s) => [s, s] as const)}
                onChange={(mount) => {
                  const height = store.ceilingMountHeight(camera.floorID)
                  edit((c) => {
                    c.mount = mount
                    // A ceiling mount hangs from the ceiling, so move the camera up to it.
                    if (mount === 'Ceiling') c.mountingHeightMeters = height
                  })
                }} />
            </Row>
            <Row label="3D Color">
              <ColorControl label="Camera Color" color={camera.color} automatic="#d9d9de"
                onChange={(v) => edit((c) => { if (v) c.color = v; else delete c.color })} />
            </Row>
          </Section>
          <Section title="Lens & Sensor">
            {range ? (
              <>
                <Row label="Varifocal Zoom" title={`Lens range ${range.minMM}–${range.maxMM} mm`}>
                  <Slider label="Varifocal Zoom" min={range.minMM} max={range.maxMM} step={0.1} value={camera.focalLengthMM}
                    onChange={(v) => edit((c) => { c.focalLengthMM = v })} />
                  <span className="unit">{formatNumber(camera.focalLengthMM, 1, 1)} mm</span>
                </Row>
                <button onClick={() => edit((c) => { delete c.lensRangeMM })}>Treat as Fixed Lens</button>
              </>
            ) : (
              <Row label="Focal Length">
                <Select label="Focal Length"
                  value={FOCAL_LENGTH_PRESETS.includes(camera.focalLengthMM) ? String(camera.focalLengthMM) : ''}
                  options={[...FOCAL_LENGTH_PRESETS.map((f) => [String(f), `${formatNumber(f, 1, 1)} mm`] as const), ['', 'Custom']]}
                  onChange={(v) => { if (v) edit((c) => { c.focalLengthMM = Number(v) }) }} />
              </Row>
            )}
            <NumberField label="Custom Focal" unit="mm" value={camera.focalLengthMM}
              onCommit={(v) => { if (v > 0) edit((c) => { c.focalLengthMM = v }) }} />
            <Row label="Sensor Size">
              <Select label="Sensor Size" value={indexOfCurrent(sensors, camera.sensorFormat)}
                options={sensors.map((s, i) => [String(i), s.name] as const)}
                onChange={(i) => edit((c) => { c.sensorFormat = { ...sensors[Number(i)] } })} />
            </Row>
            <Row label="Resolution">
              <Select label="Resolution" value={indexOfCurrent(resolutions, camera.resolution)}
                options={resolutions.map((r, i) => [String(i), r.name] as const)}
                onChange={(i) => edit((c) => { c.resolution = { ...resolutions[Number(i)] } })} />
            </Row>
          </Section>
          <Section title="Position">
            <LengthField label="X" meters={camera.position[0]} onCommit={(v) => edit((c) => { c.position[0] = v })} />
            <LengthField label="Y" meters={camera.position[1]} onCommit={(v) => edit((c) => { c.position[1] = v })} />
            <LengthField label="Mount Height" meters={camera.mountingHeightMeters}
              onCommit={(v) => edit((c) => { c.mountingHeightMeters = v })} />
            <Row label="Yaw">
              <Slider label="Yaw" min={-180} max={180} step={1} value={camera.panDegrees} onChange={(v) => edit((c) => { c.panDegrees = v })} />
              <span className="unit">{formatNumber(camera.panDegrees, 0, 0)}°</span>
            </Row>
            <Row label="Tilt">
              <Slider label="Tilt" min={0} max={90} step={1} value={camera.tiltDegrees} onChange={(v) => edit((c) => { c.tiltDegrees = v })} />
              <span className="unit">{formatNumber(camera.tiltDegrees, 0, 0)}°</span>
            </Row>
            <LengthField label="Max Range (IR)" digits={1} meters={camera.maxIRRangeMeters}
              onCommit={(v) => edit((c) => { c.maxIRRangeMeters = v })} />
          </Section>
          <Section title="Field of View">
            <Row label="Horizontal">{deg(fov.horizontalDegrees)}</Row>
            <Row label="Vertical">{deg(fov.verticalDegrees)}</Row>
            <Row label="Diagonal">{deg(fov.diagonalDegrees)}</Row>
            <Row label="Ground Blind Zone" title="Ground closer than this to the camera's base is below the bottom of the view">
              {formatLength(nearBlindRadius(camera.mountingHeightMeters, camera.tiltDegrees, fov.verticalDegrees))}
            </Row>
          </Section>
          <Section title="DORI Distances">
            {[...DORI_LEVELS].reverse().map((level) => (
              <Row key={level} title={`${level} requires ≥ ${formatNumber(DORI_PPM[level])} px/m`}
                label={<><i className="swatch" style={{ background: DORI_COLORS[level] }} />{level}</>}>
                {formatLength(dori[level])}
              </Row>
            ))}
            {camera.maxIRRangeMeters > 0 && camera.maxIRRangeMeters < dori.Detection && (
              <p className="hint">Cone is capped at the {formatLength(camera.maxIRRangeMeters)} max range.</p>
            )}
          </Section>
        </>
      ) : (
        <>
          <Section title="Identity">
            <TextField label="Camera Name" value={camera.name} onChange={(v) => edit((c) => { c.name = v })} />
            <TextField label="Coverage Area" placeholder="North Gate" value={camera.coverageAreaLabel}
              onChange={(v) => edit((c) => { c.coverageAreaLabel = v })} />
          </Section>
          <Section title="Network & Hardware">
            <IPField value={camera.ipAddress} onChange={(v) => edit((c) => { c.ipAddress = v })} />
            <TextField label="MAC Address" mono placeholder="00:11:22:33:44:55" value={camera.macAddress}
              onChange={(v) => edit((c) => { c.macAddress = v })} />
            <TextField label="Serial Number" value={camera.serialNumber} onChange={(v) => edit((c) => { c.serialNumber = v })} />
            <TextField label="Model Number" value={camera.modelNumber} onChange={(v) => edit((c) => { c.modelNumber = v })} />
          </Section>
          <Logins logins={camera.logins} edit={(recipe) => edit((c) => recipe(c.logins))} />
          <Section title="Recording">
            <Row label="Assigned NVR">
              <Select label="Assigned NVR" value={recorder?.id ?? ''}
                options={[['', 'None'], ...store.project.recorders.map((r) => {
                  const floor = store.floorLabel(r.floorID)
                  return [r.id, floor ? `${r.name} · ${floor}` : r.name] as const
                })]}
                onChange={(id) => edit((c) => { if (id) c.assignedRecorderID = id; else delete c.assignedRecorderID })} />
            </Row>
            {recorder && (
              <Row label="Channel">
                <Select label="Channel" value={String(camera.channelNumber ?? 0)}
                  options={[['0', 'None'], ...Array.from({ length: Math.max(1, recorder.totalChannels) }, (_, i) => [String(i + 1), `CH ${i + 1}`] as const)]}
                  onChange={(v) => edit((c) => { if (v === '0') delete c.channelNumber; else c.channelNumber = Number(v) })} />
              </Row>
            )}
          </Section>
          <Section title="Cable Run">
            {!runs.length && <p className="hint">Not wired — use Route Cable from a recorder to this camera.</p>}
            {runs.map((run) => (
              <button key={run.id} className="link" onClick={() => store.select({ kind: 'cable', id: run.id })}>
                <span>{run.cableType} from {recorderByID(store.project, run.recorderID)?.name ?? 'recorder'}</span>
                <span>{formatLength(totalLengthMeters(run))}</span>
              </button>
            ))}
          </Section>
        </>
      )}
      <DevicePhotos store={store} subject={{ camera: { _0: camera.id } }} />
      <DeleteButton store={store} title="Delete Camera" />
    </>
  )
}

function Recorder({ store, recorder }: { store: ProjectStore; recorder: RecorderNode }) {
  const edit = (recipe: (r: RecorderNode) => void) => store.edit('recorders', recorder.id, recipe)
  const { project } = store
  const linked = project.cameras.filter((c) => c.assignedRecorderID === recorder.id)
    .sort((a, b) => (a.channelNumber ?? Number.MAX_SAFE_INTEGER) - (b.channelNumber ?? Number.MAX_SAFE_INTEGER))
  const runs = project.cableRuns.filter((r) => r.recorderID === recorder.id)
  const channels = CHANNEL_PRESETS.includes(recorder.totalChannels) ? CHANNEL_PRESETS : [...CHANNEL_PRESETS, recorder.totalChannels]
  const rotate = (by: number) => edit((r) => { r.rotationDegrees = ((r.rotationDegrees + by) % 360 + 360) % 360 })
  const active = activeCameraCount(project, recorder)

  return (
    <>
      <Section title="Hardware Preset" footer="Presets fill in type, channels and storage. All fields stay editable.">
        <Row label="Preset">
          <Select label="Preset" value={RECORDER_PRESETS.find((p) => recorderPresetMatches(p, recorder))?.id ?? ''}
            options={[['', 'Custom'], ...RECORDER_PRESETS.map((p) => [p.id, p.name] as const)]}
            onChange={(id) => {
              const preset = RECORDER_PRESETS.find((p) => p.id === id)
              if (preset) edit((r) => {
                r.recorderType = preset.recorderType
                r.totalChannels = preset.totalChannels
                r.storageCapacityTB = preset.storageCapacityTB
              })
            }} />
        </Row>
      </Section>
      <Section title="Recorder">
        <TextField label="Name" placeholder="Main Rack NVR" value={recorder.name} onChange={(v) => edit((r) => { r.name = v })} />
        <Row label="Type">
          <Segmented label="Type" value={recorder.recorderType} options={RECORDER_TYPES.map((t) => [t, t] as const)}
            onChange={(v) => edit((r) => { r.recorderType = v })} />
        </Row>
      </Section>
      <Section title="Placement">
        <LengthField label="X" meters={recorder.position[0]} onCommit={(v) => edit((r) => { r.position[0] = v })} />
        <LengthField label="Y" meters={recorder.position[1]} onCommit={(v) => edit((r) => { r.position[1] = v })} />
        <Row label="Rotation">
          {formatNumber(recorder.rotationDegrees, 0, 0)}°
          <button title="Rotate Left 90°" onClick={() => rotate(-90)}>↺</button>
          <button title="Rotate Right 90°" onClick={() => rotate(90)}>↻</button>
        </Row>
        <Slider label="Rotation" min={0} max={359} step={1} value={recorder.rotationDegrees}
          onChange={(v) => edit((r) => { r.rotationDegrees = v })} />
      </Section>
      <Section title="Capacity">
        <Row label="Channels">
          <Select label="Channels" value={String(recorder.totalChannels)} options={channels.map((c) => [String(c), `${c} Ch`] as const)}
            onChange={(v) => edit((r) => { r.totalChannels = Number(v) })} />
        </Row>
        <NumberField label="Storage" unit="TB" value={recorder.storageCapacityTB} onCommit={(v) => edit((r) => { r.storageCapacityTB = v })} />
        <Row label="Active Cameras">{linked.length}/{recorder.totalChannels} Ch</Row>
        {active > recorder.totalChannels && <p className="bad">Over capacity by {active - recorder.totalChannels} channels</p>}
      </Section>
      <Section title="Network & Hardware">
        <IPField value={recorder.ipAddress} onChange={(v) => edit((r) => { r.ipAddress = v })} />
        <TextField label="Serial Number" value={recorder.serialNumber} onChange={(v) => edit((r) => { r.serialNumber = v })} />
        <TextField label="Model Number" value={recorder.modelNumber} onChange={(v) => edit((r) => { r.modelNumber = v })} />
      </Section>
      <Logins logins={recorder.logins} edit={(recipe) => edit((r) => recipe(r.logins))} />
      <Section title="Connected Cameras">
        {!linked.length && <p className="hint">No cameras linked</p>}
        {linked.map((camera) => {
          const meters = sumLengths(runs.filter((r) => r.cameraID === camera.id))
          return (
            <button key={camera.id} className="link" onClick={() => store.select({ kind: 'camera', id: camera.id })}>
              <span>{camera.name}<small>{camera.channelNumber === undefined ? 'No channel' : `CH ${camera.channelNumber}`}</small></span>
              <span className={meters > 0 ? '' : 'warn'}>{meters > 0 ? formatLength(meters) : 'Not wired'}</span>
            </button>
          )
        })}
        <Row label="Total Cable"><b>{formatLength(sumLengths(runs))}</b></Row>
      </Section>
      <Section title="Connected Office Devices">
        {!devicesWiredTo(project, recorder.id).length && <p className="hint">No office devices wired</p>}
        {devicesWiredTo(project, recorder.id).map((device) => {
          const meters = sumLengths(runs.filter((r) => r.deviceID === device.id))
          return (
            <button key={device.id} className="link" onClick={() => store.select({ kind: 'device', id: device.id })}>
              <span>{device.name}<small>{DEVICE_KINDS[device.kind].title}</small></span>
              <span>{formatLength(meters)}</span>
            </button>
          )
        })}
      </Section>
      <RackEquipment store={store} recorder={recorder} />
      <DevicePhotos store={store} subject={{ recorder: { _0: recorder.id } }} />
      <DeleteButton store={store} title="Delete Recorder" />
    </>
  )
}

function Cable({ store, cable }: { store: ProjectStore; cable: CableRun }) {
  const edit = (recipe: (c: CableRun) => void) => store.edit('cableRuns', cable.id, recipe)
  const endName = (id: string | undefined, name: string | undefined, missing: string) => (id ? name ?? missing : 'Open end')
  return (
    <>
      <Section title="Route">
        <Row label="From">{endName(cable.recorderID, recorderByID(store.project, cable.recorderID)?.name, 'Missing recorder')}</Row>
        <Row label="To">{cable.deviceID
          ? endName(cable.deviceID, deviceByID(store.project, cable.deviceID)?.name, 'Missing device')
          : endName(cable.cameraID, cameraByID(store.project, cable.cameraID)?.name, 'Missing camera')}</Row>
        <Row label="Cable Type">
          <Select label="Cable Type" value={cable.cableType} options={same(CABLE_TYPES)} onChange={(v) => edit((c) => { c.cableType = v })} />
        </Row>
        <Row label="Color">
          <ColorControl label="Cable Color" color={cable.color} automatic={CABLE_STYLE[cable.cableType].color} automaticTitle="Type Color"
            onChange={(v) => edit((c) => { if (v) c.color = v; else delete c.color })} />
        </Row>
        <Row label="Bends">{Math.max(0, cable.waypoints.length - 2)}</Row>
        <button disabled={cable.waypoints.length <= 2}
          onClick={() => edit((c) => { c.waypoints = [c.waypoints[0], c.waypoints[c.waypoints.length - 1]] })}>Remove Bends</button>
      </Section>
      <Section title="Length">
        <LengthField label="Vertical Run" meters={cable.verticalRunMeters} onCommit={(v) => edit((c) => { c.verticalRunMeters = v })} />
        <NumberField label="Service Slack" unit="%" digits={1} value={cable.slackPercentage}
          onCommit={(v) => edit((c) => { c.slackPercentage = v })} />
        <Row label="Routed">{formatLength(routedLengthMeters(cable))}</Row>
        <Row label="Total"><b>{formatLength(totalLengthMeters(cable))}</b></Row>
      </Section>
      <DeleteButton store={store} title="Delete Cable" />
    </>
  )
}

/** A length slider; the label shows it in the chosen units (small sizes in inches with feet). */
function SliderRow({ title, value, min, max, step, onChange, small = false }: {
  title: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; small?: boolean
}) {
  return (
    <div>
      <Row label={title}>{small ? formatSmall(value) : formatLength(value, 2)}</Row>
      <Slider label={title} value={value} min={min} max={max} step={step} onChange={onChange} />
    </div>
  )
}

function Wall({ store, wall }: { store: ProjectStore; wall: WallSegment }) {
  const edit = (recipe: (w: WallSegment) => void) => store.edit('walls', wall.id, recipe)
  const point = (label: string, key: 'start' | 'end', axis: 0 | 1) => (
    <LengthField label={label} meters={wall[key][axis]} onCommit={(v) => edit((w) => { w[key][axis] = v })} />
  )
  return (
    <>
      <ExactWallSection store={store} wall={wall} />
      <Section title="Type">
        <Row label="Wall Type"><Select label="Wall Type" value={wall.kind} options={same(WALL_KINDS)} onChange={(v) => edit((w) => { w.kind = v })} /></Row>
        <p className="hint">{occludesView(wall) ? 'Blocks camera coverage.' : 'Cameras see through or over it.'}</p>
        <Row label="Color">
          <ColorControl label="Wall Color" color={wall.color} automatic={css(automaticWallColor(store.project.canvasMode, wall.kind))}
            onChange={(v) => edit((w) => { if (v) w.color = v; else delete w.color })} />
        </Row>
      </Section>
      <Section title="Endpoints">
        {point('Start X', 'start', 0)}{point('Start Y', 'start', 1)}{point('End X', 'end', 0)}{point('End Y', 'end', 1)}
        <Row label="Length">{formatLength(wallLength(wall), 2)}</Row>
      </Section>
      <Section title="Dimensions" footer="Shift-click more walls to adjust them together.">
        <SliderRow title="Thickness" value={wall.thicknessMeters} min={WALL_THICKNESS_RANGE[0]} max={WALL_THICKNESS_RANGE[1]} step={0.01}
          small onChange={(v) => edit((w) => { w.thicknessMeters = v })} />
        <SliderRow title="Height" value={wall.heightMeters} min={0.5} max={10} step={0.05} onChange={(v) => edit((w) => { w.heightMeters = v })} />
      </Section>
      <button onClick={() => store.selectAllWalls()}>Select All Walls on This Floor</button>
      <DeleteButton store={store} title="Delete Wall" />
    </>
  )
}

function MultiWall({ store }: { store: ProjectStore }) {
  const ids = store.selectedWallIDs
  const walls = store.project.walls.filter((w) => ids.has(w.id))
  return (
    <>
      <Section title="Selection">
        <Row label="Walls">{walls.length}</Row>
        <Row label="Total Length">{formatLength(walls.reduce((sum, w) => sum + wallLength(w), 0), 2)}</Row>
      </Section>
      <Section title="Dimensions" footer={`Changes apply to all ${walls.length} selected walls. Shift-click a wall to add or remove it.`}>
        <SliderRow title="Thickness" value={walls[0]?.thicknessMeters ?? 0} min={WALL_THICKNESS_RANGE[0]} max={WALL_THICKNESS_RANGE[1]}
          step={0.01} small onChange={(v) => store.setSelectedWalls('thicknessMeters', v)} />
        <SliderRow title="Height" value={walls[0]?.heightMeters ?? 0} min={0.5} max={10} step={0.05}
          onChange={(v) => store.setSelectedWalls('heightMeters', v)} />
      </Section>
      <button onClick={() => store.selectAllWalls()}>Select All Walls on This Floor</button>
      <DeleteButton store={store} title={`Delete ${walls.length} Walls`} />
    </>
  )
}

function DoorEditor({ store, door }: { store: ProjectStore; door: Door }) {
  const edit = (recipe: (d: Door) => void) => store.edit('doors', door.id, recipe)
  const wall = store.project.walls.find((w) => w.id === door.wallID)
  const length = wall ? wallLength(wall) : 0
  const half = Math.min(door.widthMeters, length) / 2
  return (
    <>
      <ExactDoorSection store={store} door={door} heightMeters={doorHeight(door)} />
      <Section title="Door">
        <Row label="Type">
          <Select label="Type" value={door.kind} options={same(DOOR_KINDS)} onChange={(kind) => edit((d) => {
            // Switching type adopts that type's standard width.
            if (d.widthMeters === DOOR_WIDTHS[d.kind]) d.widthMeters = DOOR_WIDTHS[kind]
            d.kind = kind
          })} />
        </Row>
        <p className="hint">{doorOccludes(door.kind) ? 'Drawn closed: blocks camera coverage.' : 'Cameras see through the opening.'}</p>
      </Section>
      {doorSwings(door.kind) && (
        <Section title="Swing" footer="The arc on the plan shows which way the door opens.">
          <Row label="Opens">
            <Segmented label="Opens" value={door.opensLeft ? 'left' : 'right'}
              options={[['left', 'Left Side', 'Left Side'], ['right', 'Right Side', 'Right Side']]}
              onChange={(v) => edit((d) => { d.opensLeft = v === 'left' })} />
          </Row>
          {door.kind === 'Door' && (
            <Row label="Hinge">
              <Segmented label="Hinge" value={door.hingeAtStart ? 'start' : 'end'}
                options={[['start', 'Start End', 'Start End'], ['end', 'Far End', 'Far End']]}
                onChange={(v) => edit((d) => { d.hingeAtStart = v === 'start' })} />
            </Row>
          )}
        </Section>
      )}
      <Section title="Position & Size">
        {wall && (
          <SliderRow title="From Wall Start" value={door.centerOffsetMeters} min={half} max={Math.max(half, length - half)} step={0.05}
            onChange={(v) => edit((d) => { d.centerOffsetMeters = v })} />
        )}
        <SliderRow title="Width" value={door.widthMeters} min={0.5} max={Math.max(0.6, Math.min(wall ? length : 6, 6))} step={0.05}
          onChange={(width) => edit((d) => {
            d.widthMeters = width
            if (!wall) return
            const keep = Math.min(width, length) / 2
            d.centerOffsetMeters = Math.min(Math.max(d.centerOffsetMeters, keep), Math.max(keep, length - keep))
          })} />
        <SliderRow title="Height" value={doorHeight(door)} min={1.5} max={Math.max(1.6, Math.min(wall?.heightMeters ?? 4, 6))} step={0.05}
          onChange={(v) => edit((d) => { d.heightMeters = v })} />
        {wall && <button onClick={() => store.select({ kind: 'wall', id: wall.id })}>Select Wall</button>}
      </Section>
      <DeleteButton store={store} title="Delete Door" />
    </>
  )
}

/** Editor for a window in a wall (WindowInspector in CableAndWallInspectors.swift). */
function WindowEditor({ store, window }: { store: ProjectStore; window: WallWindow }) {
  const edit = (recipe: (w: WallWindow) => void) => store.edit('windows', window.id, recipe)
  const wall = store.project.walls.find((w) => w.id === window.wallID)
  const length = wall ? wallLength(wall) : 0
  const wallHeight = wall?.heightMeters ?? 3
  const half = Math.min(window.widthMeters, length) / 2
  return (
    <>
      <ExactWindowSection store={store} window={window} />
      <Section title="Position & Size" footer="Windows block camera coverage, like the wall around them.">
        {wall && (
          <SliderRow title="From Wall Start" value={window.centerOffsetMeters} min={half} max={Math.max(half, length - half)} step={0.05}
            onChange={(v) => edit((w) => { w.centerOffsetMeters = v })} />
        )}
        <SliderRow title="Width" value={window.widthMeters} min={0.3} max={Math.max(0.4, Math.min(wall ? length : 6, 6))} step={0.05}
          onChange={(width) => edit((w) => {
            w.widthMeters = width
            if (!wall) return
            const keep = Math.min(width, length) / 2
            w.centerOffsetMeters = Math.min(Math.max(w.centerOffsetMeters, keep), Math.max(keep, length - keep))
          })} />
        <SliderRow title="Sill Height" value={window.sillHeightMeters} min={0} max={Math.max(0.1, wallHeight - 0.3)} step={0.05}
          onChange={(sill) => edit((w) => {
            w.sillHeightMeters = sill
            // The window stays below the top of its wall.
            w.heightMeters = Math.min(w.heightMeters, Math.max(wallHeight - sill, 0.2))
          })} />
        <SliderRow title="Height" value={window.heightMeters} min={0.2} max={Math.max(0.3, wallHeight - window.sillHeightMeters)} step={0.05}
          onChange={(v) => edit((w) => { w.heightMeters = v })} />
        {wall && <button onClick={() => store.select({ kind: 'wall', id: wall.id })}>Select Wall</button>}
      </Section>
      <DeleteButton store={store} title="Delete Window" />
    </>
  )
}

/** Editor for a printer, IP phone, access point or other office device (OfficeDeviceInspector.swift). */
function Device({ store, device }: { store: ProjectStore; device: OfficeDevice }) {
  const edit = (recipe: (d: OfficeDevice) => void) => store.edit('devices', device.id, recipe)
  const runs = store.project.cableRuns.filter((r) => r.deviceID === device.id)
  return (
    <>
      <Section title="Device">
        <TextField label="Name" placeholder="Front Desk Printer" value={device.name} onChange={(v) => edit((d) => { d.name = v })} />
        <Row label="Type">
          <GroupedSelect label="Type" value={device.kind}
            groups={DEVICE_GROUPS.map(([title, kinds]) => [title, kinds.map((k) => [k, DEVICE_KINDS[k].title] as const)])}
            onChange={(kind) => edit((d) => {
              // Keep a typed height; only follow the type's default while it's untouched.
              if (d.mountingHeightMeters === DEVICE_KINDS[d.kind].height) d.mountingHeightMeters = DEVICE_KINDS[kind].height
              d.kind = kind
            })} />
        </Row>
        {device.kind === 'other' && (
          <TextField label="Custom Type" placeholder="Time Clock, Badge Printer…" value={device.customKindName}
            onChange={(v) => edit((d) => { d.customKindName = v })} />
        )}
        <TextField label="Location" placeholder="Reception" value={device.locationLabel}
          onChange={(v) => edit((d) => { d.locationLabel = v })} />
      </Section>
      <Section title="Placement">
        <LengthField label="X" meters={device.position[0]} onCommit={(v) => edit((d) => { d.position[0] = v })} />
        <LengthField label="Y" meters={device.position[1]} onCommit={(v) => edit((d) => { d.position[1] = v })} />
        <LengthField label="Mount Height" meters={device.mountingHeightMeters}
          onCommit={(v) => edit((d) => { d.mountingHeightMeters = v })} />
      </Section>
      <Section title="Network & Hardware">
        <IPField value={device.ipAddress} onChange={(v) => edit((d) => { d.ipAddress = v })} />
        <TextField label="MAC Address" mono placeholder="00:11:22:33:44:55" value={device.macAddress}
          onChange={(v) => edit((d) => { d.macAddress = v })} />
        <TextField label="Serial Number" value={device.serialNumber} onChange={(v) => edit((d) => { d.serialNumber = v })} />
        <TextField label="Model Number" value={device.modelNumber} onChange={(v) => edit((d) => { d.modelNumber = v })} />
        <TextField label="Wall Jack" placeholder="D-104" value={device.jackLabel} onChange={(v) => edit((d) => { d.jackLabel = v })} />
      </Section>
      <Logins logins={device.logins} edit={(recipe) => edit((d) => recipe(d.logins))} />
      <Section title="Cable Run">
        {!runs.length && <p className="hint">Not wired — use Route Cable from a recorder to this device.</p>}
        {runs.map((run) => (
          <button key={run.id} className="link" onClick={() => store.select({ kind: 'cable', id: run.id })}>
            <span>{run.cableType} from {recorderByID(store.project, run.recorderID)?.name ?? 'open end'}</span>
            <span>{formatLength(totalLengthMeters(run))}</span>
          </button>
        ))}
      </Section>
      <Section title="Notes">
        <textarea aria-label="Notes" rows={3} placeholder="Toner model, extension number, VLAN…" value={device.notes}
          onChange={(e) => edit((d) => { d.notes = e.target.value })} />
      </Section>
      <DevicePhotos store={store} subject={{ device: { _0: device.id } }} />
      <DeleteButton store={store} title="Delete Device" />
    </>
  )
}
