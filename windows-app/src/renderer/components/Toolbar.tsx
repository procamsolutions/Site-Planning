// The window toolbar (ContentView.swift and Workspace/ToolControls.swift).
import { useState } from 'react'
import { TOOL_TITLES, VIEW_TITLES, type CanvasTool, type NewCameraMount, type ProjectStore, type ViewMode } from '../../shared/editor/store'
import { CABLE_TYPES, WALL_KINDS, DOOR_KINDS, type PlanColor } from '../../shared/model/types'
import { CABLE_STYLE, NAMED_SWATCHES, automaticWallColor, css, fromHex, hex } from '../colors'
import { GroupedSelect, Segmented, Select } from './fields'
import { DEVICE_GROUPS, DEVICE_KINDS } from '../../shared/model/devices'
import { UNIT_SYSTEMS, setUnitSystem, unitSystem, type UnitSystem } from '../../shared/model/units'

/** Remembered between launches, like the Mac's Display > Units. */
const UNITS_KEY = 'unitSystem'
export function loadUnitSystem(): void {
  const saved = window.localStorage.getItem(UNITS_KEY)
  if (saved === 'feet' || saved === 'meters') setUnitSystem(saved)
}
import { Icon } from './Icon'

const TOOLS = Object.keys(TOOL_TITLES) as CanvasTool[]
const VIEW_ICONS = { plan: 'plan', blueprint: 'cube', split: 'split' } as const
const options = <T extends string>(values: readonly T[]) => values.map((v) => [v, v] as const)

export function ColorControl({ label, color, automatic, automaticTitle = 'Automatic', onChange }: {
  label: string; color: PlanColor | undefined; automatic: string; automaticTitle?: string; onChange: (color: PlanColor | undefined) => void
}) {
  const named = color && NAMED_SWATCHES.find(([, swatch]) => hex(swatch) === hex(color))?.[0]
  const value = color ? named ?? 'Custom' : automaticTitle
  return (
    <span className="color-control">
      <Select label={label} value={value}
        options={[[automaticTitle, automaticTitle], ...NAMED_SWATCHES.map(([name]) => [name, name] as const),
          ...(value === 'Custom' ? [['Custom', 'Custom'] as const] : [])]}
        onChange={(name) => {
          if (name === automaticTitle) onChange(undefined)
          else if (name !== 'Custom') onChange({ ...NAMED_SWATCHES.find(([n]) => n === name)![1] })
        }} />
      <input type="color" aria-label={`${label} picker`} title="Choose any color"
        value={color ? hex(color) : toHex(automatic)} onChange={(e) => onChange(fromHex(e.target.value))} />
    </span>
  )
}

/** The color input only understands #rrggbb. */
function toHex(color: string): string {
  if (color.startsWith('#')) return color
  const [r, g, b] = color.match(/[\d.]+/g)!.map(Number)
  return hex({ red: r / 255, green: g / 255, blue: b / 255, opacity: 1 })
}

export function Toolbar({ store, onImport, onExport, onToggleInspector }: {
  store: ProjectStore; onImport: () => void; onExport: () => void; onToggleInspector: () => void
}) {
  const [displayOpen, setDisplayOpen] = useState(false)
  const toggle = (label: string, key: 'showCoverage' | 'showCameraCallouts' | 'showDeviceCallouts' | 'showRecorderBadges') => (
    <label><input type="checkbox" checked={store[key]} onChange={(e) => store.set({ [key]: e.target.checked })} /> {label}</label>
  )
  return (
    <header className="toolbar">
      <Segmented<ViewMode> label="View" value={store.viewMode} onChange={(viewMode) => store.set({ viewMode })}
        options={(['plan', 'blueprint', 'split'] as const).map((mode) => [mode, <Icon name={VIEW_ICONS[mode]} />, VIEW_TITLES[mode]] as const)} />
      <div className="divider" />
      <Segmented label="Tool" value={store.tool} onChange={(tool) => store.setTool(tool)}
        options={TOOLS.map((tool) => [tool, <Icon name={tool} />, TOOL_TITLES[tool]] as const)} />
      <div className="tool-options">
        {store.tool === 'wall' && (
          <>
            <Select label="Wall Type" value={store.newWallKind} options={options(WALL_KINDS)} onChange={(v) => store.set({ newWallKind: v })} />
            <ColorControl label="Wall Color" color={store.newWallColor} onChange={(v) => store.set({ newWallColor: v })}
              automatic={css(automaticWallColor(store.project.canvasMode, store.newWallKind))} />
          </>
        )}
        {store.tool === 'camera' && (
          <Segmented<NewCameraMount> label="Mount" value={store.newCameraMount} onChange={(v) => store.set({ newCameraMount: v })}
            options={[['Auto', 'Auto', 'Auto: on a wall when placed near one, otherwise on a pole'], ['Ceiling', 'Ceiling'], ['Pole', 'Pole']]} />
        )}
        {store.tool === 'device' && (
          <GroupedSelect label="Device Type" value={store.newDeviceKind} onChange={(v) => store.set({ newDeviceKind: v })}
            groups={DEVICE_GROUPS.map(([title, kinds]) => [title, kinds.map((k) => [k, DEVICE_KINDS[k].title] as const)])} />
        )}
        {store.tool === 'door' && (
          <Select label="Door Type" value={store.placesWindow ? 'Window' : store.newDoorKind} options={options([...DOOR_KINDS, 'Window'] as const)}
            onChange={(v) => (v === 'Window' ? store.set({ placesWindow: true }) : store.set({ newDoorKind: v, placesWindow: false }))} />
        )}
        {store.tool === 'cable' && (
          <>
            <Select label="Cable Type" value={store.newCableType} options={options(CABLE_TYPES)} onChange={(v) => store.set({ newCableType: v })} />
            <ColorControl label="Cable Color" color={store.newCableColor} automatic={CABLE_STYLE[store.newCableType].color}
              automaticTitle="Type Color" onChange={(v) => store.set({ newCableColor: v })} />
          </>
        )}
      </div>
      <div className="spacer" />
      <div className="menu-holder">
        <button title="Show or hide coverage cones, callouts and badges, and choose feet or meters" aria-label="Display"
          aria-expanded={displayOpen} onClick={() => setDisplayOpen(!displayOpen)}><Icon name="eye" /></button>
        {displayOpen && (
          <div className="popover" onMouseLeave={() => setDisplayOpen(false)}>
            {toggle('Coverage Cones', 'showCoverage')}
            {toggle('Camera Callouts', 'showCameraCallouts')}
            {toggle('Device Callouts', 'showDeviceCallouts')}
            {toggle('Recorder Badges', 'showRecorderBadges')}
            <hr />
            <label>Units{' '}
              <Select<UnitSystem> label="Units" value={unitSystem()} options={UNIT_SYSTEMS}
                onChange={(system) => {
                  setUnitSystem(system)
                  window.localStorage.setItem(UNITS_KEY, system)
                  store.changed()
                }} />
            </label>
          </div>
        )}
      </div>
      <button title="Export Installation Package (Ctrl+Shift+E)" aria-label="Export Installation Package" onClick={onExport}><Icon name="export" /></button>
      <button title="Import Floor Plan" aria-label="Import Floor Plan" onClick={onImport}><Icon name="import" /></button>
      <button title="Smart Measure: exact dimensions and optional measuring devices" aria-label="Smart Measure" aria-pressed={store.smart.isActive}
        className={store.smart.isActive ? 'on' : undefined} onClick={() => store.smart.setActive(!store.smart.isActive)}><Icon name="ruler" /></button>
      <button title="Toggle Inspector" aria-label="Toggle Inspector" onClick={onToggleInspector}><Icon name="inspector" /></button>
    </header>
  )
}
