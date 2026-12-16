// Smart Measure: exact dimensions in the inspector, the optional workspace panel, and the dimension
// labels on the canvas (Inspector/SmartMeasureViews.swift and Canvas/SmartMeasureLayer.swift on the Mac).
import { useState, type ReactNode } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import type { DimensionState } from '../../shared/editor/smartMeasure'
import type { MeasurementTarget } from '../../shared/model/measure'
import type { Door, Point, WallSegment, WallWindow } from '../../shared/model/types'
import type { Anchor } from '../../shared/geometry/smart/engine'
import { formatMicrometers } from '../../shared/measure/parse'
import { wallLength } from '../../shared/geometry/door'
import { Row, Section, Select } from './fields'
import { Icon } from './Icon'

const target = (kind: string, ids: string[]): MeasurementTarget => ({ kind, ids, points: [] })
const display = (store: ProjectStore, meters: number) => formatMicrometers(Math.round(meters * 1e6), store.smart.unit)

/** A typed exact value for one architectural property. Return sends it through the same pipeline as
 *  a device reading. */
export function SmartValueField({ store, label, meters, target: t }: { store: ProjectStore; label: string; meters: number; target: MeasurementTarget }) {
  const [text, setText] = useState('')
  const send = () => {
    const value = text
    if (!value.trim()) return
    setText('')
    store.smart.submit(value, t)
  }
  return (
    <Row label={label}>
      <input aria-label={`${label}, exact value`} className="number" type="text" value={text} placeholder={display(store, meters)}
        title="Type a length such as 12' 4 1/2&quot;, 148.5&quot; or 3.77 m, then press Enter"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') send(); if (e.key === 'Escape') setText('') }} />
    </Row>
  )
}

/** The outcome of the last typed or captured value: what happened, or why it was refused. */
export function SmartFeedback({ store }: { store: ProjectStore }) {
  const { smart } = store
  const d = smart.diagnosis
  return (
    <>
      {smart.pending && (
        <div className="smart-note" role="status">
          <div>{smart.pending.summary}</div>
          <button className="primary" onClick={() => smart.applyPending()}>Apply</button>{' '}
          <button onClick={() => smart.cancelPending()}>Not Now</button>
        </div>
      )}
      {d && (
        <div className="smart-note warn" role="alert">
          <div><Icon name="warning" /> {d.message}</div>
          {d.conflictingConstraintIDs.map((id) => (
            <div key={id}><button onClick={() => smart.removeRule(id)}>Remove “{smart.describeRule(id)}”</button></div>
          ))}
          <div>
            {d.resolutions.includes('replaceExisting') && <button onClick={() => smart.retryReplacingExisting()}>Replace Existing Value</button>}{' '}
            <button onClick={() => { smart.diagnosis = undefined; store.changed() }}>Dismiss</button>
          </div>
          {smart.lastRefused && <p className="hint">Your reading was kept in the inbox.</p>}
        </div>
      )}
      {!d && !smart.pending && smart.notice && <p className="hint" role="status">{smart.notice}</p>}
    </>
  )
}

const ANCHORS: [Anchor, string][] = [['auto', 'Automatic'], ['start', 'Start'], ['end', 'End'], ['center', 'Center']]

/** Exact length, thickness and ceiling height for a selected wall. */
export function ExactWallSection({ store, wall }: { store: ProjectStore; wall: WallSegment }) {
  const { smart } = store
  const room = smart.room(wall.id)
  const toggle = (label: string, key: 'lockValue' | 'markVerified') => (
    <label className="check"><input type="checkbox" checked={smart[key]} onChange={(e) => { smart[key] = e.target.checked; store.changed() }} /> {label}</label>
  )
  return (
    <Section title="Exact Dimensions"
      footer={`Type a length like 12' 4 1/2", 148.5" or 3.77 m and press Enter. Connected walls follow. Doors keep their size and their distance from the wall's start.`}>
      <SmartValueField store={store} label="Length" meters={wallLength(wall)} target={target('wallLength', [wall.id])} />
      <Row label="Keep Fixed">
        <Select label="Keep Fixed" value={smart.anchor} options={ANCHORS} onChange={(v) => { smart.anchor = v; store.changed() }} />
      </Row>
      {toggle('Lock this length', 'lockValue')}
      {toggle('Mark as verified', 'markVerified')}
      <SmartValueField store={store} label="Thickness" meters={wall.thicknessMeters} target={target('wallThickness', [wall.id])} />
      <SmartValueField store={store} label="Ceiling Height" meters={wall.heightMeters} target={target('ceilingHeight', room?.wallIDs ?? [wall.id])} />
      {smart.isLocked(wall.id) && <button onClick={() => smart.unlock(wall.id)}>Unlock This Length</button>}
      {smart.hasRectangle(wall.id)
        ? <button onClick={() => smart.removeRectangle(wall.id)}>Stop Keeping This Room Rectangular</button>
        : room && room.corners.length === 4 && <button onClick={() => smart.keepRectangular(wall.id)}>Keep This Room Rectangular</button>}
      {!store.smart.isActive && <SmartFeedback store={store} />}
    </Section>
  )
}

/** Exact width, height and position for a door. */
export function ExactDoorSection({ store, door, heightMeters }: { store: ProjectStore; door: Door; heightMeters: number }) {
  return (
    <Section title="Exact Dimensions">
      <SmartValueField store={store} label="Width" meters={door.widthMeters} target={target('openingWidth', [door.id])} />
      <SmartValueField store={store} label="Height" meters={heightMeters} target={target('openingHeight', [door.id])} />
      <SmartValueField store={store} label="Center From Wall Start" meters={door.centerOffsetMeters} target={target('openingOffset', [door.id])} />
      {!store.smart.isActive && <SmartFeedback store={store} />}
    </Section>
  )
}

/** Exact width, height, sill and position for a window. */
export function ExactWindowSection({ store, window }: { store: ProjectStore; window: WallWindow }) {
  return (
    <Section title="Exact Dimensions">
      <SmartValueField store={store} label="Width" meters={window.widthMeters} target={target('openingWidth', [window.id])} />
      <SmartValueField store={store} label="Height" meters={window.heightMeters} target={target('openingHeight', [window.id])} />
      <SmartValueField store={store} label="Sill Height" meters={window.sillHeightMeters} target={target('sillHeight', [window.id])} />
      <SmartValueField store={store} label="Center From Wall Start" meters={window.centerOffsetMeters} target={target('openingOffset', [window.id])} />
      {!store.smart.isActive && <SmartFeedback store={store} />}
    </Section>
  )
}

/** What a survey can be given for the selected wall, door or window, beyond the generated checklist. */
export function customItemChoices(store: ProjectStore): { label: string; target: MeasurementTarget }[] {
  const s = store.selection
  if (!s) return []
  if (s.kind === 'wall') {
    return [['Length', 'wallLength'], ['Thickness', 'wallThickness'], ['Height', 'ceilingHeight']].map(([what, kind]) => ({ label: `${what} of selected wall`, target: target(kind, [s.id]) }))
  }
  if (s.kind === 'door') return [['Width', 'openingWidth'], ['Height', 'openingHeight'], ['Position', 'openingOffset']].map(([what, kind]) => ({ label: `${what} of selected door`, target: target(kind, [s.id]) }))
  if (s.kind === 'window') return [['Width', 'openingWidth'], ['Height', 'openingHeight'], ['Sill height', 'sillHeight'], ['Position', 'openingOffset']].map(([what, kind]) => ({ label: `${what} of selected window`, target: target(kind, [s.id]) }))
  return []
}

// MARK: Workspace panel

/** The Huepar laser meter: connect, take a reading from the app, and record raw frames so the
 *  decoder can be checked against a real unit. */
function HueparRow({ store }: { store: ProjectStore }) {
  const smart = store.smart
  const s = smart.hueparState
  const [note, setNote] = useState('')
  const addNote = () => { smart.huepar.annotateLastFrame(`screen: ${note}`); setNote('') }
  return (
    <div className="smart-huepar" aria-label="Huepar laser meter">
      <p><strong><Icon name="device" /> Huepar laser (S120-BT)</strong></p>
      {s.status.state === 'connected' && (
        <>
          <p className="hint">Connected{s.connectedName ? ` to ${s.connectedName}` : ''}{s.model ? ` · ${s.model}` : ''}{s.firmware ? ` · firmware ${s.firmware}` : ''}</p>
          {!s.verified && <p className="hint warn-text">Not yet verified for this model. Compare each reading with the meter’s screen.</p>}
          <button className="primary" aria-label="Take a measurement with the laser meter" onClick={() => smart.measureWithHuepar()}><Icon name="ruler" /> Measure</button>{' '}
          <button onClick={() => smart.disconnectHuepar()}>Disconnect</button>
          <p className="hint">Or press the button on the meter. Pick what to measure first.</p>
          {s.lastText && <p className="mono" aria-label={`Last meter reading ${s.lastText}`}>Meter reading: {s.lastText}</p>}
        </>
      )}
      {s.status.state === 'connecting' && (
        <>
          <p className="hint">{s.devices.length === 0 ? 'Looking for the meter… turn it on and keep it close.' : 'Choose your meter:'}</p>
          {s.devices.map((d) => <div key={d.id}><button onClick={() => smart.selectHuepar(d)}>Connect to {d.name}</button></div>)}
          <button onClick={() => smart.disconnectHuepar()}>Cancel</button>
        </>
      )}
      {s.status.state === 'unavailable' && (
        <>
          <p className="hint">{s.status.reason}</p>
          <button onClick={() => smart.connectHuepar()}>Try Again</button>
        </>
      )}
      {s.status.state === 'disconnected' && (
        <>
          <button onClick={() => smart.connectHuepar()}>Connect Laser Meter</button>
          <p className="hint">Turn the meter on first.</p>
        </>
      )}
      {s.notice && <p className="hint warn-text" role="status">{s.notice}</p>}
      <details>
        <summary>Record raw frames (for support)</summary>
        <label><input type="checkbox" checked={s.recording} onChange={(e) => smart.huepar.setRecording(e.target.checked)} /> Record</label>
        <p className="hint">Saves what the meter sends so a decoder problem can be found. Take a few readings, note what the meter shows, then copy the log.</p>
        {s.recording && (
          <>
            <input aria-label="What the meter's screen showed" placeholder="Meter’s screen showed…" value={note} onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && note) addNote() }} />{' '}
            <button disabled={!note} onClick={addNote}>Add</button>
            <p className="hint">{s.logCount} frames recorded</p>
            <button disabled={s.logCount === 0} onClick={() => window.api.copyText(smart.huepar.exportLog())}>Copy Log</button>
          </>
        )}
      </details>
    </div>
  )
}

function PanelGroup({ title, children }: { title: string; children: ReactNode }) {
  return <div className="smart-group"><h4>{title}</h4>{children}</div>
}

/** The optional Smart Measure workspace. It sits above the usual inspector so the canvas stays the
 *  main thing; closing it leaves ordinary drawing exactly as it was. */
export function SmartMeasurePanel({ store }: { store: ProjectStore }) {
  const { smart } = store
  const [captureText, setCaptureText] = useState('')
  const selectedWall = store.selection?.kind === 'wall' ? store.selection.id : undefined
  const completeness = selectedWall ? smart.completeness(selectedWall) : undefined
  const items = smart.surveyItems
  const done = items.filter((i) => i.state === 'done').length
  const assignTargets: [string, MeasurementTarget][] = store.selection?.kind === 'wall'
    ? [['Length of selected wall', target('wallLength', [store.selection.id])],
       ['Ceiling height of this room', target('ceilingHeight', smart.room(store.selection.id)?.wallIDs ?? [store.selection.id])],
       ['Thickness of selected wall', target('wallThickness', [store.selection.id])]]
    : store.selection?.kind === 'door'
      ? [['Width', target('openingWidth', [store.selection.id])], ['Height', target('openingHeight', [store.selection.id])], ['Position from wall start', target('openingOffset', [store.selection.id])]]
      : []
  const customChoices = customItemChoices(store)
  const inbox = smart.inbox
  const targetTitle = (t: MeasurementTarget) => ({
    wallLength: 'Waiting for a wall length', diagonal: 'Waiting for a diagonal between the ringed corners', ceilingHeight: 'Waiting for the ceiling height',
    openingWidth: 'Waiting for an opening width', openingHeight: 'Waiting for an opening height', openingOffset: 'Waiting for an opening position', sillHeight: 'Waiting for a sill height',
  } as Record<string, string>)[t.kind] ?? 'Waiting for a reading'
  const reekon = smart.reekon.status

  return (
    <aside className="smart-panel" aria-label="Smart Measure">
      <div className="smart-head">
        <strong><Icon name="ruler" /> Smart Measure</strong>
        <button aria-label="Close Smart Measure" title="Close" onClick={() => smart.setActive(false)}>×</button>
      </div>

      <PanelGroup title="Capture">
        {smart.session
          ? <p><Icon name="scope" /> {targetTitle(smart.session.target)}</p>
          : <p className="hint">Select a wall dimension, then type or capture its value. Readings with no target go to the inbox.</p>}
        <input aria-label="Measurement capture field" className="wide" type="text" value={captureText}
          placeholder="Capture field — Bluetooth keyboard mode types here"
          onChange={(e) => setCaptureText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { smart.submitCaptureField(captureText); setCaptureText('') } }} />
        <label className="check"><input type="checkbox" checked={smart.autoAdvance} onChange={(e) => { smart.autoAdvance = e.target.checked; store.changed() }} /> Move on automatically after each reading</label>
        {completeness && (completeness.isFullyDetermined
          ? <p className="hint">This room's shape is fully determined.</p>
          : (
            <>
              <p className="hint">{completeness.remainingShapeDOF} more independent measurement{completeness.remainingShapeDOF === 1 ? '' : 's'} needed to fix this room's shape.</p>
              {completeness.suggestions.map((s) => (
                <div key={s.key} title={s.reason}>
                  <button onClick={() => {
                    if (s.wallID) { store.select({ kind: 'wall', id: s.wallID }); smart.arm(target('wallLength', [s.wallID])) }
                    else smart.arm({ kind: 'diagonal', ids: [], points: s.points })
                    smart.ring(s.highlight)
                  }}>{s.kind === 'diagonal' ? 'Measure a diagonal…' : 'Measure a wall…'}</button>{' '}
                  <button title="Can't reach these points — suggest another" onClick={() => smart.skipSuggestion(s.key)}>Skip</button>
                </div>
              ))}
            </>
          ))}
      </PanelGroup>

      <SmartFeedback store={store} />

      <PanelGroup title="Room Survey">
        {!smart.activeSurvey ? (
          <>
            <button disabled={!selectedWall} onClick={() => selectedWall && smart.startSurvey(selectedWall)}>Start Survey for Selected Room</button>
            {!selectedWall && <p className="hint">Select a wall of the room first.</p>}
          </>
        ) : (
          <>
            <progress value={done} max={Math.max(items.length, 1)} aria-label="Survey progress" /> <span className="hint">{done} of {items.length} measured</span>
            <ul className="smart-list">
              {items.map((item, index) => (
                <li key={item.key} className={item.state}>
                  <span aria-label={item.state}>{item.state === 'done' ? '✔' : item.state === 'skipped' ? '↷' : '○'}</span>{' '}
                  <button className="link" onClick={() => smart.arm(item.target)}
                    style={{ fontWeight: JSON.stringify(smart.session?.target) === JSON.stringify(item.target) ? 600 : 400 }}>{item.label}</button>
                  {item.state === 'pending' && <button onClick={() => smart.skip(item)}>Skip</button>}
                  {item.state === 'skipped' && <button onClick={() => smart.unskip(item)}>Restore</button>}
                  <button aria-label={`Move ${item.label} up`} title="Move up" disabled={index === 0} onClick={() => smart.moveSurveyItem(item.key, -1)}>↑</button>
                  <button aria-label={`Move ${item.label} down`} title="Move down" disabled={index === items.length - 1} onClick={() => smart.moveSurveyItem(item.key, 1)}>↓</button>
                  {item.key.startsWith('custom:') && <button aria-label={`Remove ${item.label}`} title="Remove this item" onClick={() => smart.removeCustomSurveyItem(item.key)}><Icon name="trash" /></button>}
                </li>
              ))}
            </ul>
            <select aria-label="Add survey item" value="" disabled={customChoices.length === 0} onChange={(e) => {
              const choice = customChoices[Number(e.target.value)]
              if (choice) smart.addCustomSurveyItem(choice.label, choice.target)
            }}>
              <option value="">{customChoices.length ? 'Add item for selection…' : 'Select a wall, door or window to add an item'}</option>
              {customChoices.map((c, i) => <option key={c.label} value={i}>{c.label}</option>)}
            </select>
            <div><button onClick={() => smart.armNextSurveyItem()}>Next Item</button> <button onClick={() => smart.endSurvey()}>End Survey</button></div>
          </>
        )}
      </PanelGroup>

      <PanelGroup title={`Inbox (${inbox.length})`}>
        {inbox.length === 0 && <p className="hint">Readings not yet assigned to anything appear here.</p>}
        {inbox.map((r) => (
          <div key={r.id} className="smart-reading">
            <div><span className="mono">{formatMicrometers(r.valueMicrometers, smart.unit)}</span><div className="hint">{r.source} · “{r.rawText}”</div></div>
            <select aria-label="Assign reading" value="" onChange={(e) => { const t = assignTargets[Number(e.target.value)]; if (t) smart.assign(r, t[1]) }}>
              <option value="">Assign…</option>
              {assignTargets.map(([title], i) => <option key={title} value={i}>{title}</option>)}
            </select>
            <button aria-label="Delete reading" title="Delete" onClick={() => smart.deleteReading(r)}><Icon name="trash" /></button>
          </div>
        ))}
        {inbox.length > 0 && assignTargets.length === 0 && <p className="hint">Select a wall or door to assign these.</p>}
      </PanelGroup>

      <PanelGroup title="Devices">
        <p className="hint"><Icon name="device" /> Keyboard / typed — ready</p>
        <HueparRow store={store} />
        {reekon.state === 'unavailable' && <p className="hint">REEKON T1R native Bluetooth — not available. {reekon.reason}</p>}
        {import.meta.env.DEV && (
          <div className="smart-dev">
            <strong>Developer: simulated device</strong>
            <p className="hint warn-text">Not real hardware.</p>
            <button onClick={() => (smart.simulatedStatus.state === 'connected' ? smart.disconnectSimulated() : smart.connectSimulated())}>
              {smart.simulatedStatus.state === 'connected' ? 'Disconnect' : 'Connect'}
            </button> <span className="hint">{smart.simulatedStatus.state === 'connected' ? 'Connected (simulated)' : 'Disconnected'}</span>
            <div>
              {['valid', 'metric', 'invalid', 'duplicate', 'burst', 'delayed', 'disconnect', 'unsupported'].map((name) => (
                <button key={name} disabled={smart.simulatedStatus.state !== 'connected'} onClick={() => smart.play(name)}>{name}</button>
              ))}
            </div>
          </div>
        )}
      </PanelGroup>
    </aside>
  )
}

// MARK: Canvas layer

const GLYPHS: Record<DimensionState, string> = { estimated: '', measured: '⟷', verified: '✔', locked: '🔒', pending: '…', conflicting: '⚠' }

function DimLabel({ at: [x, y], text, state }: { at: Point; text: string; state: DimensionState }) {
  return (
    <foreignObject x={x - 70} y={y - 11} width={140} height={22} pointerEvents="none">
      <div className="badge-holder">
        <div className={`dim-label ${state}`} role="img" aria-label={`${text}, ${state}`}>{GLYPHS[state] && <span className="glyph">{GLYPHS[state]}</span>}{text}</div>
      </div>
    </foreignObject>
  )
}

/** Dimension labels, the preview of a pending change, and the ringed target of an armed capture.
 *  Labels show on selected walls always, and on every wall while Smart Measure is open, so ordinary
 *  drawing stays uncluttered. Status is shown by a glyph and a line style as well as color. */
export function SmartMeasureLayer({ store, toView }: { store: ProjectStore; toView: (p: Point) => Point }) {
  const { smart } = store
  const walls = store.floorProject.walls
  const selected = store.selectedWallIDs
  const labelAt = (w: WallSegment): Point => {
    const a = toView(w.start), b = toView(w.end)
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.max(Math.hypot(dx, dy), 1)
    return [(a[0] + b[0]) / 2 + (-dy / len) * 14, (a[1] + b[1]) / 2 + (dx / len) * 14]
  }
  const line = (a: Point, b: Point) => `M${a[0]},${a[1]}L${b[0]},${b[1]}`
  const ghost = smart.pending?.proposal.project.walls.filter((w) => smart.pending!.proposal.diff.changedWallIDs.includes(w.id)) ?? []
  const target = smart.session?.target
  return (
    <g pointerEvents="none" aria-hidden={false}>
      {ghost.length > 0 && <path d={ghost.map((w) => line(toView(w.start), toView(w.end))).join('')} fill="none" stroke="var(--accent, #0a84ff)" strokeWidth={3} strokeDasharray="6 5" strokeLinecap="round" />}
      {target?.kind === 'wallLength' && <path d={walls.filter((w) => target.ids.includes(w.id)).map((w) => line(toView(w.start), toView(w.end))).join('')}
        fill="none" stroke="#ff9f0a" strokeOpacity={0.45} strokeWidth={11} strokeLinecap="round" />}
      {smart.highlight.map((p, i) => <circle key={i} cx={toView(p)[0]} cy={toView(p)[1]} r={11} fill="none" stroke="#ff9f0a" strokeWidth={3} />)}
      {smart.highlight.length === 2 && <path d={line(toView(smart.highlight[0]), toView(smart.highlight[1]))} fill="none" stroke="#ff9f0a" strokeWidth={2} strokeDasharray="5 4" />}
      {walls.filter((w) => smart.isActive || selected.has(w.id)).map((w) => (
        <DimLabel key={w.id} at={labelAt(w)} text={display(store, wallLength(w))} state={smart.labelState(w.id)} />
      ))}
    </g>
  )
}
