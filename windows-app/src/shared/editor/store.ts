// Editor state for one open project. A port of Workspace/ProjectStore.swift (and the
// undo behaviour in ProjectDocument.swift). No DOM, so it's tested directly.
import { produce, type Draft } from 'immer'
import type {
  CameraMount, CableType, CanvasMode, DoorKind, OfficeDeviceKind, PhotoSubject, PlanColor, Point, Project, RecorderNode, SitePhoto, UUID, WallKind, WallSegment,
} from '../model/types'
import {
  DEFAULT_WALL_THICKNESS, DOOR_WIDTHS, defaultFloorName, emptyProject, isoDate, newCableRun, newCamera, newID, newRecorder, newWall,
} from '../model/defaults'
import { assignMissingFloors, defaultFloorID, floorByID, scopedToFloor } from '../model/floors'
import {
  cameraByID, deviceByID, recorderByID, recalibrateKeepingPixelPositions, sameSubject, snapCableEndpoints, subjectID, subjectKind,
} from '../model/project'
import { DEVICE_KINDS, newDevice } from '../model/devices'
import { unitSystem } from '../model/units'
import { distance, segmentDistance, snapToAngle, closestT, lerp } from '../geometry/coverage'
import { doorGeometry, wallLength } from '../geometry/door'
import { newViewport, setRotation, type Viewport } from '../geometry/viewport'
import { regionFor, type MapCamera } from '../geometry/mapview'
import { DEFAULT_BLUEPRINT_OPTIONS, type BlueprintOptions, type OrbitCamera } from '../geometry/blueprint'
import { FEET_PER_METER } from '../geometry/optics'
import { swiftRound } from '../geometry/swift'
import { describeChanges, isEmptyProject, type ActivityEntry } from '../model/activity'

export type CanvasTool = 'select' | 'camera' | 'device' | 'recorder' | 'cable' | 'wall' | 'door' | 'reference'
export const TOOL_TITLES: Record<CanvasTool, string> = {
  select: 'Select', camera: 'Add Camera', device: 'Add Office Device', recorder: 'Add DVR/NVR', cable: 'Route Cable', wall: 'Draw Wall',
  door: 'Add Door', reference: 'Reference Line',
}
export type NewCameraMount = 'Auto' | 'Ceiling' | 'Pole'
/** A camera or office device is the far end from the recorder. */
export type CableEndpoint = { kind: 'recorder' | 'camera' | 'device'; id: UUID } | { kind: 'point' }
export type SelectionKind = 'camera' | 'recorder' | 'device' | 'cable' | 'wall' | 'photo' | 'door'
export interface Selection { kind: SelectionKind; id: UUID }
export type LengthUnit = 'm' | 'ft'
export type ViewMode = 'plan' | 'blueprint' | 'split'
export const VIEW_TITLES: Record<ViewMode, string> = { plan: '2D Plan', blueprint: '3D Blueprint', split: 'Split View' }

export const WALL_THICKNESS_RANGE = [0.02, 1.0] as const
export const CEILING_DROP_ROD_METERS = 0.35
const UNDO_COALESCING_MS = 350
const UNDO_LIMIT = 200

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
const COLLECTIONS = {
  camera: 'cameras', recorder: 'recorders', device: 'devices', cable: 'cableRuns', wall: 'walls', photo: 'photos', door: 'doors',
} as const
export const isMovable = (s: Selection) => s.kind === 'camera' || s.kind === 'recorder' || s.kind === 'device' || s.kind === 'door'
export const contains = (p: Project, s: Selection): boolean =>
  (p[COLLECTIONS[s.kind]] as { id: UUID }[]).some((item) => item.id === s.id)

export class ProjectStore {
  project: Project
  private savedProject: Project
  private undoStack: Project[] = []
  private redoStack: Project[] = []
  private lastChange = -Infinity

  selection: Selection | null = null
  extraSelectedWallIDs = new Set<UUID>()
  tool: CanvasTool = 'select'
  viewMode: ViewMode = 'plan'
  blueprintOptions: BlueprintOptions = { ...DEFAULT_BLUEPRINT_OPTIONS }
  /** The 3D viewpoint, kept while switching views; null until the 3D view is first shown. */
  orbit: OrbitCamera | null = null
  /** Shows the selected camera's simulated view in the inspector. */
  showCameraFeed = false
  /** Road names over the satellite picture, as the Mac's Hybrid style. Not saved. */
  mapLabels = true
  cursorMeters: Point | null = null

  showCameraCallouts = true
  showDeviceCallouts = true
  showRecorderBadges = true
  showCoverage = true

  newWallKind: WallKind = 'Full Wall'
  newWallThickness = DEFAULT_WALL_THICKNESS
  newWallColor: PlanColor | undefined
  newCableType: CableType = 'Cat6'
  newCableColor: PlanColor | undefined
  newDoorKind: DoorKind = 'Door'
  newCameraMount: NewCameraMount = 'Auto'
  /** Kind of device the Add Office Device tool places. */
  newDeviceKind: OfficeDeviceKind = 'printer'

  pendingWallStart: Point | null = null
  private wallChainStart: Point | null = null
  pendingCableStart: CableEndpoint | null = null
  pendingCablePoints: Point[] = []
  referenceStart: Point | null = null
  referenceEnd: Point | null = null
  referenceLength = 10
  /** Starts in the app's display units (feet by default). */
  referenceUnit: LengthUnit = unitSystem() === 'feet' ? 'ft' : 'm'

  /** Pixel size of the loaded floor plan (PDF pages use their point size); null = none loaded. */
  floorPlanSize: { width: number; height: number } | null = null
  viewport: Viewport = newViewport()
  floorPlanNeedsFit = true

  currentFloorID: UUID | undefined
  pendingPhotoPinID: UUID | null = null

  private listeners = new Set<() => void>()
  version = 0

  // MARK: History

  /** Who changed this project and what they did, newest last. Kept outside `project` so undo
   *  never rewinds it; `projectForSaving` adds it back. */
  activity: ActivityEntry[] = []
  /** The signed-in person making changes (set from the license state). */
  editor: { name: string; employeeID: string } | null = null
  private activitySession: { id: UUID; employeeID: string; baseline: Project; first: boolean } | null = null
  private activityTimer: ReturnType<typeof setTimeout> | null = null
  static readonly ACTIVITY_PAUSE_MS = 20 * 60 * 1000
  static readonly ACTIVITY_LIMIT = 1000

  /** The model as it's written to the file: with its history. */
  projectForSaving(): Project {
    // A save right after an edit must include it, even if its summary hasn't been written yet.
    if (this.activityTimer) {
      clearTimeout(this.activityTimer)
      this.activityTimer = null
      this.updateActivityEntry()
    }
    const { activity, ...rest } = this.project
    void activity
    return this.activity.length ? { ...rest, activity: this.activity } : rest
  }

  /** Starts or continues the current history entry, and summarises it once editing pauses. */
  private noteActivity(before: Project): void {
    const editor = this.editor
    if (!editor) return
    const last = this.activity.at(-1)
    const paused = !!last && last.id === this.activitySession?.id && this.clock() - Date.parse(last.at) > ProjectStore.ACTIVITY_PAUSE_MS
    if (!this.activitySession || this.activitySession.employeeID !== editor.employeeID || paused) {
      this.activitySession = { id: newID(), employeeID: editor.employeeID, baseline: before, first: !this.activity.length && isEmptyProject(before) }
    }
    if (this.activityTimer) clearTimeout(this.activityTimer)
    this.activityTimer = setTimeout(() => { this.activityTimer = null; this.updateActivityEntry() }, 400)
  }

  /** Writes the current entry from the changes since it started, or removes it if they were undone. */
  updateActivityEntry(): void {
    const session = this.activitySession, editor = this.editor
    if (!session || !editor) return
    let summary = describeChanges(session.baseline, this.project)
    if (summary && session.first) summary = `Created the project. ${summary}`
    const at = isoDate(new Date(this.clock()))
    const index = this.activity.findIndex((e) => e.id === session.id)
    let next = this.activity
    if (index >= 0) {
      next = summary
        ? this.activity.map((e, i) => (i === index ? { ...e, summary, at, name: editor.name } : e))
        : this.activity.filter((_, i) => i !== index)
    } else if (summary) {
      next = [...this.activity, { id: session.id, at, employeeID: editor.employeeID, name: editor.name, summary }].slice(-ProjectStore.ACTIVITY_LIMIT)
    }
    if (next !== this.activity) {
      this.activity = next
      this.changed()
    }
  }

  constructor(project: Project = emptyProject(), private clock: () => number = () => Date.now()) {
    this.activity = project.activity ?? []
    this.project = produce(project, (p) => assignMissingFloors(p as Project))
    this.savedProject = this.project
    this.currentFloorID = defaultFloorID(this.project)
    this.viewport = newViewport((this.project.floorPlanRotationDegrees * Math.PI) / 180)
  }

  // MARK: Observation

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getVersion = (): number => this.version

  // The pointer moves far more often than anything else changes, so it has its own channel:
  // only what shows the cursor redraws, not the whole window.
  private cursorListeners = new Set<() => void>()
  private cursorVersion = 0
  subscribeCursor = (listener: () => void): (() => void) => {
    this.cursorListeners.add(listener)
    return () => this.cursorListeners.delete(listener)
  }
  getCursorVersion = (): number => this.cursorVersion

  /**
   * Something is being dragged on the plan. The 3D view waits until it's let go: rebuilding the
   * scene on every step is too slow on computers that draw 3D without a graphics card.
   */
  dragging = false
  setDragging(dragging: boolean): void {
    if (dragging === this.dragging) return
    this.dragging = dragging
    this.changed()
  }

  /** Where the pointer is over the plan (meters), or null when it's elsewhere. */
  setCursor(at: Point | null): void {
    const was = this.cursorMeters
    if (was === at || (was && at && was[0] === at[0] && was[1] === at[1])) return
    this.cursorMeters = at
    this.cursorVersion++
    for (const listener of this.cursorListeners) listener()
  }

  /** Call after changing anything that isn't the project. */
  changed(): void {
    this.version++
    for (const listener of this.listeners) listener()
  }

  set(values: Partial<Pick<ProjectStore,
    'showCameraCallouts' | 'showDeviceCallouts' | 'showRecorderBadges' | 'showCoverage' | 'newWallKind' | 'newWallColor' |
    'newCableType' | 'newCableColor' | 'newDoorKind' | 'newCameraMount' | 'newDeviceKind' | 'referenceLength' | 'referenceUnit' |
    'viewport' | 'floorPlanNeedsFit' | 'floorPlanSize' | 'mapCamera' | 'mapViewSize' | 'viewMode' | 'blueprintOptions' |
    'showCameraFeed' | 'mapLabels'>>): void {
    Object.assign(this, values)
    this.changed()
  }

  // MARK: Document state and undo

  get isDirty(): boolean { return this.project !== this.savedProject }
  get canUndo(): boolean { return this.undoStack.length > 0 }
  get canRedo(): boolean { return this.redoStack.length > 0 }

  /** For a project restored from a recovery copy: it has never been saved anywhere. */
  markUnsaved(): void {
    this.savedProject = { ...this.project }
    this.changed()
  }

  markSaved(saved: Project = this.project): void {
    this.savedProject = saved
    // The next edit must be its own undo step, so it can be undone back to the saved state.
    this.lastChange = -Infinity
    this.changed()
  }

  /**
   * The license has lapsed: projects can be opened, viewed and exported, not changed. Every
   * change goes through `update` and undo/redo, so refusing there covers every tool and field.
   */
  readOnly = false
  setReadOnly(readOnly: boolean): void {
    if (readOnly === this.readOnly) return
    this.readOnly = readOnly
    if (readOnly) this.cancelInProgressDrawing()
    this.changed()
  }

  /** Every change to the model goes through here. Rapid changes share one undo step. */
  update(recipe: (p: Draft<Project>) => void): void {
    if (this.readOnly) return
    const next = produce(this.project, recipe)
    if (next === this.project) return
    const now = this.clock()
    if (now - this.lastChange > UNDO_COALESCING_MS || !this.undoStack.length) {
      this.undoStack.push(this.project)
      if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift()
    }
    this.lastChange = now
    this.redoStack = []
    const before = this.project
    this.project = next
    this.noteActivity(before)
    this.changed()
  }

  undo(): void { this.restore(this.undoStack, this.redoStack) }
  redo(): void { this.restore(this.redoStack, this.undoStack) }

  private restore(from: Project[], to: Project[]): void {
    if (this.readOnly) return
    const state = from.pop()
    if (!state) return
    to.push(this.project)
    const before = this.project
    this.project = state
    this.noteActivity(before)
    this.lastChange = -Infinity
    if (!floorByID(this.project, this.currentFloorID)) this.currentFloorID = defaultFloorID(this.project)
    this.viewport = { ...this.viewport, rotation: (this.project.floorPlanRotationDegrees * Math.PI) / 180 }
    if (this.selection && !contains(this.project, this.selection)) this.select(null)
    this.cancelInProgressDrawing()
  }

  // MARK: Selection and tools

  select(selection: Selection | null): void {
    this.selection = selection
    if (selection?.kind !== 'wall') this.extraSelectedWallIDs = new Set()
    this.changed()
  }

  isSelected(kind: SelectionKind, id: UUID): boolean { return this.selection?.kind === kind && this.selection.id === id }

  get selectedWallIDs(): Set<UUID> {
    return this.selection?.kind === 'wall' ? new Set([...this.extraSelectedWallIDs, this.selection.id]) : new Set()
  }

  setTool(tool: CanvasTool): void {
    this.tool = tool
    this.cancelInProgressDrawing()
  }

  setCurrentFloor(id: UUID | undefined): void {
    if (id === this.currentFloorID) return
    this.currentFloorID = id
    this.cancelInProgressDrawing()
    if (this.selection && this.selection.kind !== 'photo' && !contains(this.floorProject, this.selection)) this.select(null)
    this.extraSelectedWallIDs = new Set()
    this.changed()
  }

  setFloorPlanRotation(degrees: number, pivot: Point): void {
    let normalized = degrees % 360
    if (normalized > 180) normalized -= 360
    else if (normalized <= -180) normalized += 360
    this.viewport = setRotation(this.viewport, (normalized * Math.PI) / 180, pivot)
    this.update((p) => { p.floorPlanRotationDegrees = normalized })
    this.changed()
  }

  // MARK: Derived state

  private scopeCache: { project: Project; floorID: UUID | undefined; value: Project } | null = null

  /** Only what's on the current floor, for drawing it. */
  get floorProject(): Project {
    const cache = this.scopeCache
    if (cache?.project === this.project && cache.floorID === this.currentFloorID) return cache.value
    const value = scopedToFloor(this.project, this.currentFloorID)
    this.scopeCache = { project: this.project, floorID: this.currentFloorID, value }
    return value
  }

  get otherFloorsWalls(): WallSegment[] {
    const fallback = defaultFloorID(this.project)
    return this.project.walls.filter((w) => (w.floorID ?? fallback) !== this.currentFloorID)
  }

  get otherFloorsDevices() {
    const fallback = defaultFloorID(this.project)
    const elsewhere = (item: { floorID?: UUID }) => (item.floorID ?? fallback) !== this.currentFloorID
    return {
      cameras: this.project.cameras.filter(elsewhere),
      recorders: this.project.recorders.filter(elsewhere),
      devices: this.project.devices.filter(elsewhere),
    }
  }

  /**
   * Placement needs a meter grid: a loaded floor plan, or a satellite map (locked or not — the
   * grid is anchored to the map's geography, so items stay put as the map moves).
   */
  get canPlaceItems(): boolean {
    return this.project.canvasMode === 'floorPlan' ? !!this.floorPlanSize : !!this.project.mapOrigin || !!this.mapCamera
  }

  /** Anchors the satellite map's meter grid at the view centre before the first item is placed. */
  anchorMapIfNeeded(): void {
    if (this.project.canvasMode !== 'map' || this.project.mapOrigin || !this.mapCamera) return
    const region = regionFor(this.mapCamera, this.mapViewSize)
    this.update((p) => { p.mapOrigin = { latitude: region.centerLatitude, longitude: region.centerLongitude } })
  }

  // MARK: Satellite map

  /** Frozen pan and zoom, so items can be placed at true scale. Not saved, as on the Mac. */
  isMapLocked = false
  /** What the map shows and how large it is on screen; null until it has been drawn. */
  mapCamera: MapCamera | null = null
  mapViewSize = { width: 0, height: 0 }

  lockMap(): void {
    if (!this.mapCamera) return
    const region = regionFor(this.mapCamera, this.mapViewSize)
    this.update((p) => {
      p.mapRegion = { ...p.mapRegion, ...region }
      p.mapOrigin ??= { latitude: region.centerLatitude, longitude: region.centerLongitude }
    })
    this.isMapLocked = true
    this.changed()
  }

  unlockMap(): void {
    this.isMapLocked = false
    this.changed()
  }

  /** Moves the meter grid's origin to the centre of the visible map. */
  reanchorMapOrigin(): void {
    if (!this.mapCamera || this.isMapLocked) return
    const region = regionFor(this.mapCamera, this.mapViewSize)
    this.update((p) => { p.mapOrigin = { ...p.mapOrigin, latitude: region.centerLatitude, longitude: region.centerLongitude } })
  }

  setCanvasMode(mode: CanvasMode): void {
    if (mode === this.project.canvasMode) return
    this.isMapLocked = false
    this.cancelInProgressDrawing()
    this.update((p) => { p.canvasMode = mode })
  }

  get referenceLengthMeters(): number | null {
    return this.referenceStart && this.referenceEnd ? distance(this.referenceStart, this.referenceEnd) : null
  }

  get canApplyCalibration(): boolean {
    return this.project.canvasMode === 'floorPlan' && (this.referenceLengthMeters ?? 0) > 0 && this.referenceLength > 0
  }

  get isRoutingCable(): boolean { return !!this.pendingCableStart }

  floorLabel(floorID: UUID | undefined): string | null {
    if (this.project.floors.length <= 1) return null
    return floorByID(this.project, floorID ?? defaultFloorID(this.project))?.name ?? null
  }

  get statusHint(): string {
    if (this.pendingPhotoPinID) return 'Click the plan where the photo was taken · Esc to cancel'
    switch (this.tool) {
      case 'select': return 'Click to select · drag to move · drag the handle to rotate'
      case 'camera':
        return this.newCameraMount === 'Ceiling'
          ? 'Click to place a ceiling camera'
          : 'Click to place a camera · near a wall it mounts on the wall (Alt to place freely)'
      case 'device': return `Click to place a ${DEVICE_KINDS[this.newDeviceKind].title.toLowerCase()} · choose the device type in the tool options`
      case 'recorder': return 'Click to place a DVR/NVR'
      case 'wall':
        return this.pendingWallStart
          ? 'Click to continue · hold Shift to snap to 45° · Enter or Esc to finish'
          : `Click to start a ${this.newWallKind.toLowerCase()}`
      case 'cable':
        if (!this.pendingCableStart) return 'Click a camera, device, recorder, or anywhere on the plan to start a cable'
        if (this.pendingCableStart.kind === 'recorder') return 'Click to add bends (Shift 45°) · click a camera or device to finish · Enter or click the last point to end here · Esc cancels'
        if (this.pendingCableStart.kind !== 'point') return 'Click to add bends (Shift 45°) · click a recorder to finish · Enter or click the last point to end here · Esc cancels'
        return 'Click to add bends (Shift 45°) · click a camera, device or recorder to attach · Enter or click the last point to end here · Esc cancels'
      case 'door': return `Click on a wall to add a ${this.newDoorKind.toLowerCase()} · drag it along the wall · flip its swing in the inspector`
      case 'reference':
        return !this.referenceStart || this.referenceEnd ? 'Click the first reference point' : 'Click the second reference point'
    }
  }

  // MARK: Canvas interaction

  get draftAnchor(): Point | null {
    if (this.tool === 'wall') return this.pendingWallStart
    if (this.tool === 'cable' && this.pendingCableStart) return this.pendingCablePoints.at(-1) ?? null
    return null
  }

  snappedDraftPoint(point: Point, snap: boolean, joinRadius = 0): Point {
    let result = point
    const anchor = this.draftAnchor
    if (snap && anchor) result = snapToAngle(point, anchor)
    if (this.tool === 'wall' && joinRadius > 0) result = this.wallJoinPoint(result, joinRadius) ?? result
    return result
  }

  /** Nearest wall endpoint within `radius` meters, else the nearest point along a wall. */
  private wallJoinPoint(point: Point, radius: number): Point | null {
    const walls = this.floorProject.walls
    let endpoint: Point | null = null
    for (const candidate of walls.flatMap((w) => [w.start, w.end])) {
      if (!endpoint || distance(candidate, point) < distance(endpoint, point)) endpoint = candidate
    }
    if (endpoint && distance(endpoint, point) <= radius) return endpoint
    let best: { point: Point; distance: number } | null = null
    for (const wall of walls) {
      if (wallLength(wall) <= 0) continue
      const foot = lerp(wall.start, wall.end, closestT(point, wall.start, wall.end))
      const d = distance(foot, point)
      if (d <= radius && d < (best?.distance ?? Infinity)) best = { point: foot, distance: d }
    }
    return best?.point ?? null
  }

  /** A click on empty canvas at `rawPoint` (meters). */
  handleCanvasClick(rawPoint: Point, snapAngle = false, joinRadius = 0): void {
    if (this.pendingPhotoPinID) {
      if (this.canPlaceItems) {
        this.anchorMapIfNeeded()
        this.pin(this.pendingPhotoPinID, rawPoint)
      }
      return
    }
    if (!(this.tool === 'select' || this.tool === 'reference' || this.canPlaceItems)) return
    if (this.tool !== 'select') this.anchorMapIfNeeded()
    const point = this.snappedDraftPoint(rawPoint, snapAngle, joinRadius)
    switch (this.tool) {
      case 'select': this.select(null); break
      case 'camera': this.addCamera(point, joinRadius); break
      case 'device': this.addDevice(point); break
      case 'recorder': this.addRecorder(point); break
      case 'wall': this.addWallPoint(point); break
      case 'cable': {
        const last = this.pendingCablePoints.at(-1)
        if (!this.pendingCableStart || !last) {
          this.pendingCableStart = { kind: 'point' }
          this.pendingCablePoints = [point]
        } else if (distance(point, last) <= Math.max(joinRadius, 0.01)) {
          // Clicking the last point again (a double-click) ends the cable there.
          this.finishOpenCable()
        } else this.pendingCablePoints = [...this.pendingCablePoints, point]
        this.changed()
        break
      }
      case 'door': this.addDoor(rawPoint, joinRadius); break
      case 'reference':
        if (!this.referenceStart || this.referenceEnd) {
          this.referenceStart = point
          this.referenceEnd = null
        } else this.referenceEnd = point
        this.changed()
        break
    }
  }

  private addWallPoint(point: Point): void {
    const start = this.pendingWallStart
    if (!start) {
      this.pendingWallStart = point
      this.wallChainStart = point
      this.changed()
      return
    }
    const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1]
    if (same(start, point)) return
    const wall = newWall(start, point, {
      kind: this.newWallKind, thicknessMeters: this.newWallThickness,
      ...(this.newWallColor ? { color: this.newWallColor } : {}), floorID: this.currentFloorID,
    })
    // Closing the shape back on its first corner ends the chain.
    if (this.wallChainStart && same(point, this.wallChainStart)) {
      this.pendingWallStart = null
      this.wallChainStart = null
    } else this.pendingWallStart = point
    this.update((p) => { p.walls.push(wall) })
  }

  nearestWall(point: Point, radius: number): { wall: WallSegment; offset: number } | null {
    let best: { wall: WallSegment; offset: number; distance: number } | null = null
    for (const wall of this.floorProject.walls) {
      const length = wallLength(wall)
      if (length <= 0) continue
      const t = closestT(point, wall.start, wall.end)
      const d = Math.max(0, distance(point, lerp(wall.start, wall.end, t)) - wall.thicknessMeters / 2)
      if (d <= radius && d < (best?.distance ?? Infinity)) best = { wall, offset: t * length, distance: d }
    }
    return best && { wall: best.wall, offset: best.offset }
  }

  /** What a click at `point` lands on: a device, door, cable or wall of the current floor. */
  itemAt(point: Point, deviceRadius: number, lineRadius: number): Selection | null {
    const plan = this.floorProject
    const nearest = <T>(list: T[], measure: (item: T) => number, limit: (item: T) => number): T | null => {
      let best: { item: T; d: number } | null = null
      for (const item of list) {
        const d = measure(item)
        if (d <= limit(item) && d < (best?.d ?? Infinity)) best = { item, d }
      }
      return best?.item ?? null
    }
    const device = nearest<Selection & { position: Point }>(
      [...plan.cameras.map((c) => ({ kind: 'camera' as const, id: c.id, position: c.position })),
        ...plan.recorders.map((r) => ({ kind: 'recorder' as const, id: r.id, position: r.position })),
        ...plan.devices.map((d) => ({ kind: 'device' as const, id: d.id, position: d.position }))],
      (item) => distance(item.position, point), () => deviceRadius)
    if (device) return { kind: device.kind, id: device.id }

    const doorCenter = (door: Project['doors'][number]) => {
      const wall = plan.walls.find((w) => w.id === door.wallID)
      const g = wall && doorGeometry(door, wall)
      return g ? distance(lerp(g.jambStart, g.jambEnd, 0.5), point) : Infinity
    }
    const door = nearest(plan.doors, doorCenter, (d) => Math.max(deviceRadius, d.widthMeters / 2))
    if (door) return { kind: 'door', id: door.id }

    const cable = nearest(plan.cableRuns,
      (run) => Math.min(Infinity, ...run.waypoints.slice(1).map((b, i) => segmentDistance(point, run.waypoints[i], b))),
      () => lineRadius)
    if (cable) return { kind: 'cable', id: cable.id }
    const wall = this.nearestWall(point, lineRadius)
    return wall && { kind: 'wall', id: wall.wall.id }
  }

  addDoor(point: Point, radius: number): boolean {
    const hit = this.nearestWall(point, Math.max(radius, 0.05))
    if (!hit) return false
    const length = wallLength(hit.wall)
    const width = Math.min(DOOR_WIDTHS[this.newDoorKind], length)
    const door = {
      id: newID(), wallID: hit.wall.id, kind: this.newDoorKind, widthMeters: width,
      centerOffsetMeters: clamp(hit.offset, width / 2, length - width / 2), hingeAtStart: true, opensLeft: true,
    }
    this.update((p) => { p.doors.push(door) })
    this.select({ kind: 'door', id: door.id })
    return true
  }

  handleItemClick(item: Selection, extending = false): void {
    if (this.tool === 'cable') return this.handleCableEndpointClick(item)
    if (extending && item.kind === 'wall' && this.selection?.kind === 'wall') {
      const extra = new Set(this.extraSelectedWallIDs)
      if (item.id === this.selection.id) {
        const next = [...extra][0]
        if (next) {
          extra.delete(next)
          this.selection = { kind: 'wall', id: next }
        }
      } else if (!extra.delete(item.id)) extra.add(item.id)
      this.extraSelectedWallIDs = extra
      this.changed()
      return
    }
    this.extraSelectedWallIDs = new Set()
    this.select(item)
  }

  selectAllWalls(): void {
    const [first, ...rest] = this.floorProject.walls.map((w) => w.id)
    if (!first) return
    this.selection = { kind: 'wall', id: first }
    this.extraSelectedWallIDs = new Set(rest)
    this.changed()
  }

  /** The 3D toolbar's wall thickness: the current floor's walls if they match, else the one for new walls. */
  get currentFloorWallThickness(): number {
    const values = new Set(this.floorProject.walls.map((w) => w.thicknessMeters))
    return values.size === 1 ? [...values][0] : this.newWallThickness
  }

  /** Sets every wall on the current floor, and new walls, to `meters` thick. */
  setWallThickness(meters: number): void {
    const thickness = clamp(meters, ...WALL_THICKNESS_RANGE)
    this.newWallThickness = thickness
    const ids = new Set(this.floorProject.walls.map((w) => w.id))
    if (ids.size) this.update((p) => { for (const wall of p.walls) if (ids.has(wall.id)) wall.thicknessMeters = thickness })
    this.changed()
  }

  setSelectedWalls(key: 'thicknessMeters' | 'heightMeters', value: number): void {
    const ids = this.selectedWallIDs
    this.update((p) => { for (const wall of p.walls) if (ids.has(wall.id)) wall[key] = value })
  }

  /**
   * Route Cable works in either direction: a camera, office device or recorder starts it, and the
   * other end (a recorder, or a camera or device) finishes it. Clicking the same end restarts.
   */
  private handleCableEndpointClick(item: Selection): void {
    const start = this.pendingCableStart?.kind
    if (item.kind === 'recorder' && (start === 'camera' || start === 'device' || start === 'point')) {
      return this.finishCable({ kind: 'recorder', id: item.id })
    }
    if ((item.kind === 'camera' || item.kind === 'device') && (start === 'recorder' || start === 'point')) {
      return this.finishCable({ kind: item.kind, id: item.id })
    }
    if (item.kind !== 'recorder' && item.kind !== 'camera' && item.kind !== 'device') return
    const device = item.kind === 'recorder' ? recorderByID(this.project, item.id)
      : item.kind === 'camera' ? cameraByID(this.project, item.id) : deviceByID(this.project, item.id)
    if (!device) return
    this.pendingCableStart = { kind: item.kind, id: item.id }
    this.pendingCablePoints = [device.position]
    this.changed()
  }

  /** Starts a new cable from a bend of an existing run, sharing the pathway back. */
  startCableFromJunction(cableID: UUID, waypointIndex: number): void {
    const run = this.project.cableRuns.find((r) => r.id === cableID)
    if (this.tool !== 'cable' || !run || waypointIndex < 0 || waypointIndex >= run.waypoints.length) return
    this.pendingCableStart = run.recorderID ? { kind: 'recorder', id: run.recorderID } : { kind: 'point' }
    this.pendingCablePoints = run.waypoints.slice(0, waypointIndex + 1)
    this.changed()
  }

  aimCamera(cameraID: UUID, target: Point, snapDegrees?: number): void {
    this.update((p) => {
      const camera = p.cameras.find((c) => c.id === cameraID)
      if (!camera || (camera.position[0] === target[0] && camera.position[1] === target[1])) return
      let degrees = (Math.atan2(target[1] - camera.position[1], target[0] - camera.position[0]) * 180) / Math.PI
      if (snapDegrees && snapDegrees > 0) degrees = swiftRound(degrees / snapDegrees) * snapDegrees
      camera.panDegrees = degrees === -180 ? 180 : degrees
    })
  }

  cancelInProgressDrawing(): void {
    this.pendingPhotoPinID = null
    this.pendingWallStart = null
    this.wallChainStart = null
    this.pendingCableStart = null
    this.pendingCablePoints = []
    this.changed()
  }

  clearReferenceLine(): void {
    this.referenceStart = null
    this.referenceEnd = null
    this.changed()
  }

  /** Enter: ends the wall chain, or the cable at its last point. */
  finishDrawing(): boolean {
    if (this.tool === 'wall' && this.pendingWallStart) {
      this.finishWallChain()
      return true
    }
    if (!this.isRoutingCable) return false
    this.finishOpenCable()
    return true
  }

  finishWallChain(): void {
    this.pendingWallStart = null
    this.wallChainStart = null
    this.changed()
  }

  finishOpenCable(): void {
    if (this.pendingCableStart && this.pendingCablePoints.length >= 2) this.finishCable(null)
  }

  /**
   * Waypoints are stored recorder → camera (or office device), whichever end was clicked first:
   * an attached recorder is always the first point and an attached camera or device the last.
   */
  private finishCable(end: CableEndpoint | null): void {
    let recorderID: UUID | undefined, cameraID: UUID | undefined, deviceID: UUID | undefined
    for (const endpoint of [this.pendingCableStart, end]) {
      if (endpoint?.kind === 'recorder') recorderID = endpoint.id
      else if (endpoint?.kind === 'camera') cameraID = endpoint.id
      else if (endpoint?.kind === 'device') deviceID = endpoint.id
    }
    const startedAtFarEnd = this.pendingCableStart?.kind === 'camera' || this.pendingCableStart?.kind === 'device'
    const finishedAtRecorder = end?.kind === 'recorder'
    const recorder = recorderByID(this.project, recorderID)
    const camera = cameraByID(this.project, cameraID)
    // A cable ends at one device: a camera, or else an office device.
    const device = camera ? undefined : deviceByID(this.project, deviceID)
    const farEnd = camera?.position ?? device?.position

    const waypoints = [...this.pendingCablePoints]
    if (startedAtFarEnd || finishedAtRecorder) waypoints.reverse()
    if (finishedAtRecorder && recorder) waypoints.unshift(recorder.position)
    if (end && !finishedAtRecorder && farEnd) waypoints.push(farEnd)
    if (waypoints.length < 2) return

    const floorID = camera?.floorID ?? device?.floorID ?? this.currentFloorID
    const run = newCableRun({
      ...(recorder ? { recorderID: recorder.id } : {}), ...(camera ? { cameraID: camera.id } : {}),
      ...(device ? { deviceID: device.id } : {}),
      waypoints: waypoints.map((w) => [w[0], w[1]] as Point), cableType: this.newCableType,
      verticalRunMeters: camera?.mountingHeightMeters ?? device?.mountingHeightMeters ?? 0,
      ...(this.newCableColor ? { color: this.newCableColor } : {}), ...(floorID ? { floorID } : {}),
    })
    const channel = recorder && camera && camera.assignedRecorderID !== recorder.id ? this.nextFreeChannel(recorder) : null
    this.update((p) => {
      // A camera or device has one home-run cable; routing it again replaces the old route.
      if (camera) p.cableRuns = p.cableRuns.filter((r) => r.cameraID !== camera.id)
      if (device) p.cableRuns = p.cableRuns.filter((r) => r.deviceID !== device.id)
      p.cableRuns.push(run)
      if (recorder && camera && camera.assignedRecorderID !== recorder.id) {
        const target = p.cameras.find((c) => c.id === camera.id)!
        target.assignedRecorderID = recorder.id
        if (channel === null) delete target.channelNumber
        else target.channelNumber = channel
      }
    })
    this.cancelInProgressDrawing()
    this.select({ kind: 'cable', id: run.id })
  }

  nextFreeChannel(recorder: RecorderNode): number | null {
    const used = new Set(this.project.cameras.filter((c) => c.assignedRecorderID === recorder.id).map((c) => c.channelNumber))
    for (let channel = 1; channel <= Math.max(1, recorder.totalChannels); channel++) if (!used.has(channel)) return channel
    return null
  }

  // MARK: Editing

  addCamera(point: Point, wallSnapRadius = 0): void {
    const camera = newCamera(`Camera ${this.project.cameras.length + 1}`, point)
    if (this.currentFloorID) camera.floorID = this.currentFloorID
    if (this.newCameraMount === 'Ceiling') {
      camera.mount = 'Ceiling'
      camera.bodyStyle = 'Dome'
      camera.mountingHeightMeters = this.ceilingMountHeight(this.currentFloorID)
    }
    const mount = this.newCameraMount === 'Auto' ? this.wallMount(point, wallSnapRadius) : null
    if (mount) {
      camera.position = mount.position
      camera.mount = 'Wall'
      camera.panDegrees = mount.facingDegrees
      camera.mountingHeightMeters = wallMountHeight(camera.mountingHeightMeters, mount.wallHeight)
    }
    this.update((p) => { p.cameras.push(camera) })
    this.select({ kind: 'camera', id: camera.id })
  }

  /** Where a camera near `point` would mount on a full wall: off the face, facing away. */
  wallMount(point: Point, radius: number): { position: Point; facingDegrees: number; wallHeight: number } | null {
    if (radius <= 0) return null
    let best: { position: Point; facingDegrees: number; wallHeight: number; distance: number } | null = null
    for (const wall of this.floorProject.walls) {
      if (wall.kind !== 'Full Wall') continue
      const length = wallLength(wall)
      if (length <= 0) continue
      const foot = lerp(wall.start, wall.end, closestT(point, wall.start, wall.end))
      const half = wall.thicknessMeters / 2
      const d = Math.max(0, distance(point, foot) - half)
      if (d > radius || d >= (best?.distance ?? Infinity)) continue
      let normal: Point = [-(wall.end[1] - wall.start[1]) / length, (wall.end[0] - wall.start[0]) / length]
      if ((point[0] - foot[0]) * normal[0] + (point[1] - foot[1]) * normal[1] < 0) normal = [-normal[0], -normal[1]]
      const offset = half + 0.18
      best = {
        position: [foot[0] + normal[0] * offset, foot[1] + normal[1] * offset],
        facingDegrees: (Math.atan2(normal[1], normal[0]) * 180) / Math.PI, wallHeight: wall.heightMeters, distance: d,
      }
    }
    return best
  }

  ceilingMountHeight(floorID: UUID | undefined): number {
    const heights = scopedToFloor(this.project, floorID).walls.map((w) => w.heightMeters)
    return Math.max((heights.length ? Math.max(...heights) : 2.8) - CEILING_DROP_ROD_METERS, 0.5)
  }

  /** Adds an office device of `newDeviceKind`, numbered among devices of that kind. */
  addDevice(point: Point): void {
    const kind = this.newDeviceKind
    const number = this.project.devices.filter((d) => d.kind === kind).length + 1
    const device = newDevice(`${DEVICE_KINDS[kind].shortName} ${number}`, kind, point)
    if (this.currentFloorID) device.floorID = this.currentFloorID
    this.update((p) => { p.devices.push(device) })
    this.select({ kind: 'device', id: device.id })
  }

  addRecorder(point: Point): void {
    const recorder = newRecorder(`NVR ${this.project.recorders.length + 1}`, point)
    if (this.currentFloorID) recorder.floorID = this.currentFloorID
    this.update((p) => { p.recorders.push(recorder) })
    this.select({ kind: 'recorder', id: recorder.id })
  }

  move(item: Selection, point: Point, wallSnapRadius = 0): void {
    const mount = item.kind === 'camera' ? this.wallMount(point, wallSnapRadius) : null
    this.update((p) => {
      if (item.kind === 'camera') {
        const camera = p.cameras.find((c) => c.id === item.id)
        if (!camera) return
        if (camera.mount !== 'Ceiling' && mount) {
          camera.position = mount.position
          if (camera.mount === 'Pole') camera.mount = 'Wall'
          if ((camera.mount as CameraMount) === 'Wall') {
            camera.mountingHeightMeters = wallMountHeight(camera.mountingHeightMeters, mount.wallHeight)
          }
          const facing = (mount.facingDegrees * Math.PI) / 180, pan = (camera.panDegrees * Math.PI) / 180
          if (Math.cos(pan - facing) < 0) camera.panDegrees = mount.facingDegrees
        } else {
          camera.position = point
          if (camera.mount === 'Wall' && wallSnapRadius > 0) camera.mount = 'Pole'
        }
      } else if (item.kind === 'recorder') {
        const recorder = p.recorders.find((r) => r.id === item.id)
        if (!recorder) return
        recorder.position = point
      } else if (item.kind === 'device') {
        const device = p.devices.find((d) => d.id === item.id)
        if (!device) return
        device.position = point
      } else if (item.kind === 'photo') {
        const photo = p.photos.find((ph) => ph.id === item.id)
        if (photo) photo.position = point
        return
      } else if (item.kind === 'door') {
        const door = p.doors.find((d) => d.id === item.id)
        const wall = door && p.walls.find((w) => w.id === door.wallID)
        if (!door || !wall || wallLength(wall as WallSegment) <= 0) return
        const length = wallLength(wall as WallSegment)
        const dx = wall.end[0] - wall.start[0], dy = wall.end[1] - wall.start[1]
        const t = ((point[0] - wall.start[0]) * dx + (point[1] - wall.start[1]) * dy) / (dx * dx + dy * dy)
        door.centerOffsetMeters = clamp(t * length, door.widthMeters / 2, length - door.widthMeters / 2)
        return
      } else return
      snapCableEndpoints(p as Project)
    })
  }

  moveCableWaypoint(cableID: UUID, index: number, point: Point): void {
    this.update((p) => {
      const run = p.cableRuns.find((r) => r.id === cableID)
      if (run && index >= 0 && index < run.waypoints.length) run.waypoints[index] = point
    })
  }

  /** Inspector edits: change one item, then keep cable ends on their devices. */
  edit<K extends 'cameras' | 'recorders' | 'devices' | 'cableRuns' | 'walls' | 'doors' | 'photos'>(
    collection: K, id: UUID, recipe: (item: Draft<Project[K][number]>) => void,
  ): void {
    this.update((p) => {
      const item = (p[collection] as Draft<Project[K][number]>[]).find((i) => (i as { id: UUID }).id === id)
      if (!item) return
      recipe(item)
      snapCableEndpoints(p as Project)
    })
  }

  deleteSelection(): void {
    const selection = this.selection
    if (!selection) return
    const wallIDs = this.selectedWallIDs
    const { id } = selection
    this.update((p) => {
      switch (selection.kind) {
        case 'camera':
          p.cameras = p.cameras.filter((c) => c.id !== id)
          p.cableRuns = p.cableRuns.filter((c) => c.cameraID !== id)
          unlinkPhotos(p as Project, { camera: { _0: id } })
          break
        case 'recorder':
          p.recorders = p.recorders.filter((r) => r.id !== id)
          p.cableRuns = p.cableRuns.filter((c) => c.recorderID !== id)
          unlinkPhotos(p as Project, { recorder: { _0: id } })
          for (const camera of p.cameras) {
            if (camera.assignedRecorderID !== id) continue
            delete camera.assignedRecorderID
            delete camera.channelNumber
          }
          break
        case 'device':
          p.devices = p.devices.filter((d) => d.id !== id)
          p.cableRuns = p.cableRuns.filter((c) => c.deviceID !== id)
          unlinkPhotos(p as Project, { device: { _0: id } })
          // Rack patch-panel links go; their typed details stay.
          for (const recorder of p.recorders) {
            for (const rack of recorder.rackDevices) for (const port of rack.ports) if (port.deviceID === id) delete port.deviceID
          }
          break
        case 'cable': p.cableRuns = p.cableRuns.filter((c) => c.id !== id); break
        case 'wall':
          p.walls = p.walls.filter((w) => !wallIDs.has(w.id))
          p.doors = p.doors.filter((d) => !wallIDs.has(d.wallID))
          if (p.windows) p.windows = p.windows.filter((w) => !wallIDs.has(w.wallID))
          break
        case 'photo': p.photos = p.photos.filter((ph) => ph.id !== id); break
        case 'door': p.doors = p.doors.filter((d) => d.id !== id); break
      }
    })
    this.select(null)
  }

  // MARK: Calibration and floor plan

  applyCalibration(): void {
    const measured = this.referenceLengthMeters
    if (!this.canApplyCalibration || measured === null) return
    const pixelDistance = measured * this.project.pixelsPerMeter
    const real = this.referenceUnit === 'm' ? this.referenceLength : this.referenceLength / FEET_PER_METER
    this.update((p) => recalibrateKeepingPixelPositions(p as Project, pixelDistance, real))
    this.clearReferenceLine()
    this.setTool('select')
  }

  /** `data` is the file's bytes as base64, stored unchanged as the Apple app does. */
  importFloorPlan(data: string, size: { width: number; height: number }): void {
    this.floorPlanSize = size
    this.floorPlanNeedsFit = true
    this.update((p) => {
      p.floorPlanImageData = data
      p.canvasMode = 'floorPlan'
    })
    this.changed()
  }

  // MARK: Floors

  addFloor(below: boolean): void {
    const levels = this.project.floors.map((f) => f.level)
    const level = below ? Math.min(0, Math.min(0, ...levels)) - 1 : Math.max(0, ...levels) + 1
    const floor = { id: newID(), name: defaultFloorName(level), level, heightMeters: 3.5 }
    const copies = this.floorProject.walls.map((w) => ({ ...w, id: newID(), floorID: floor.id }))
    this.update((p) => {
      p.floors.push(floor)
      p.walls.push(...copies)
    })
    this.setCurrentFloor(floor.id)
  }

  deleteFloor(floorID: UUID): void {
    if (this.project.floors.length <= 1 || !floorByID(this.project, floorID)) return
    const scoped = scopedToFloor(this.project, floorID)
    const ids = (list: { id: UUID }[]) => new Set(list.map((i) => i.id))
    const cameras = ids(scoped.cameras), recorders = ids(scoped.recorders), walls = ids(scoped.walls), cables = ids(scoped.cableRuns)
    const devices = ids(scoped.devices)
    this.update((p) => {
      p.floors = p.floors.filter((f) => f.id !== floorID)
      p.walls = p.walls.filter((w) => !walls.has(w.id))
      p.doors = p.doors.filter((d) => !walls.has(d.wallID))
      if (p.windows) p.windows = p.windows.filter((w) => !walls.has(w.wallID))
      p.cameras = p.cameras.filter((c) => !cameras.has(c.id))
      p.recorders = p.recorders.filter((r) => !recorders.has(r.id))
      p.devices = p.devices.filter((d) => !devices.has(d.id))
      // Cables to or from a removed device go too, wherever they were drawn.
      p.cableRuns = p.cableRuns.filter((c) =>
        !cables.has(c.id) && !(c.cameraID && cameras.has(c.cameraID)) && !(c.recorderID && recorders.has(c.recorderID))
        && !(c.deviceID && devices.has(c.deviceID)))
      for (const camera of p.cameras) {
        if (!camera.assignedRecorderID || !recorders.has(camera.assignedRecorderID)) continue
        delete camera.assignedRecorderID
        delete camera.channelNumber
      }
      // Photos are kept: pins on the floor are removed, links to removed devices cleared.
      for (const photo of p.photos) {
        if (photo.floorID === floorID) {
          delete photo.position
          delete photo.floorID
        }
        const s = photo.subject
        if (s && { camera: cameras, recorder: recorders, device: devices }[subjectKind(s)].has(subjectID(s))) delete photo.subject
      }
    })
    if (this.currentFloorID === floorID) this.setCurrentFloor(defaultFloorID(this.project))
  }

  setFloorHeight(floorID: UUID, meters: number): void {
    if (!(meters > 0)) return
    const fallback = defaultFloorID(this.project)
    this.update((p) => {
      const floor = p.floors.find((f) => f.id === floorID)
      if (!floor) return
      floor.heightMeters = meters
      for (const wall of p.walls) if (wall.kind === 'Full Wall' && (wall.floorID ?? fallback) === floorID) wall.heightMeters = meters
    })
  }

  renameFloor(floorID: UUID, name: string): void {
    this.update((p) => {
      const floor = p.floors.find((f) => f.id === floorID)
      if (floor) floor.name = name
    })
  }

  // MARK: Site photos

  /** `images` are normalized JPEGs as base64. The last one added is selected. */
  addPhotos(images: string[], subject?: PhotoSubject): void {
    if (!images.length) return
    const addedAt = isoDate()
    const added = images.map((imageData) => ({
      id: newID(), imageData, caption: '', addedAt, ...(subject ? { subject: structuredClone(subject) } : {}),
    }))
    this.update((p) => { p.photos.push(...added) })
    this.select({ kind: 'photo', id: added[added.length - 1].id })
  }

  /** The device new photos are linked to: the selected camera, recorder or office device, if any. */
  get selectedPhotoSubject(): PhotoSubject | undefined {
    if (this.selection?.kind === 'camera') return { camera: { _0: this.selection.id } }
    if (this.selection?.kind === 'recorder') return { recorder: { _0: this.selection.id } }
    if (this.selection?.kind === 'device') return { device: { _0: this.selection.id } }
    return undefined
  }

  /** Waits for a canvas click to pin the photo there. */
  beginPinning(photoID: UUID): void {
    this.setTool('select')
    this.pendingPhotoPinID = photoID
    this.select({ kind: 'photo', id: photoID })
  }

  unpin(photoID: UUID): void {
    this.update((p) => {
      const photo = p.photos.find((ph) => ph.id === photoID)
      if (!photo) return
      delete photo.position
      delete photo.floorID
    })
  }

  /** Switches to the device's floor and selects it. */
  reveal(subject: PhotoSubject): void {
    const kind = subjectKind(subject)
    const device = this.subjectItem(subject)
    if (!device) return
    this.setCurrentFloor(device.floorID ?? defaultFloorID(this.project))
    this.select({ kind, id: device.id })
  }

  /** One-line description of a photo's link and pin, e.g. "NVR 1 · Ground Floor". */
  photoSummary(photo: SitePhoto): string {
    const parts: string[] = []
    const s = photo.subject
    if (s) {
      const fallback = { camera: 'Camera', recorder: 'Recorder', device: 'Device' }[subjectKind(s)]
      parts.push(this.subjectItem(s)?.name ?? fallback)
    }
    if (photo.position) parts.push(floorByID(this.project, photo.floorID)?.name ?? 'Pinned')
    return parts.join(' · ') || 'Not linked or pinned'
  }

  private subjectItem(s: PhotoSubject) {
    const id = subjectID(s)
    return { camera: cameraByID, recorder: recorderByID, device: deviceByID }[subjectKind(s)](this.project, id)
  }

  pin(photoID: UUID, point: Point): void {
    const floorID = this.currentFloorID
    this.pendingPhotoPinID = null
    this.update((p) => {
      const photo = p.photos.find((ph) => ph.id === photoID)
      if (!photo) return
      photo.position = point
      if (floorID) photo.floorID = floorID
    })
    this.select({ kind: 'photo', id: photoID })
  }
}

/** A wall-mounted camera must sit below the top of its wall. */
const wallMountHeight = (height: number, wallHeight: number) => Math.min(height, Math.max(wallHeight - 0.3, 0.5))

function unlinkPhotos(p: Project, subject: PhotoSubject): void {
  for (const photo of p.photos) if (sameSubject(photo.subject, subject)) delete photo.subject
}
