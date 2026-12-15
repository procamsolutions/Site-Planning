// Site photos: thumbnails, the add button and the photo inspector (Inspector/PhotoInspector.swift).
import { createContext, useContext, useRef } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import type { PhotoSubject, SitePhoto } from '../../shared/model/types'
import { sameSubject, subjectID, subjectKind } from '../../shared/model/project'
import { bytesFromBase64 } from '../floorplan'
import { Row, Section, Select, TextField } from './fields'
import { Icon } from './Icon'

export const AddPhotos = createContext<(subject?: PhotoSubject) => void>(() => {})

export function AddPhotosButton({ subject }: { subject?: PhotoSubject }) {
  const add = useContext(AddPhotos)
  return <button onClick={() => add(subject)}><Icon name="import" size={14} /> Add Photos…</button>
}

/**
 * Each photo becomes a Blob URL once, and is then shown from it. Building a `data:` URL from the
 * base64 text on every redraw copied megabytes per photo per mouse move. Photo bytes are only
 * checked as base64 on load, so anything that isn't a JPEG or PNG shows nothing.
 */
const photoURLs = new Map<string, string | null>()
const PHOTO_URL_LIMIT = 400

function photoURL(data: string): string | null {
  const cached = photoURLs.get(data)
  if (cached !== undefined) {
    // Most recently used goes last, so the oldest is dropped first.
    photoURLs.delete(data)
    photoURLs.set(data, cached)
    return cached
  }
  let url: string | null = null
  try {
    const bytes = bytesFromBase64(data)
    const type = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : null
    if (type) url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  } catch { url = null }
  photoURLs.set(data, url)
  if (photoURLs.size > PHOTO_URL_LIMIT) {
    const [oldest, old] = photoURLs.entries().next().value as [string, string | null]
    photoURLs.delete(oldest)
    if (old) URL.revokeObjectURL(old)
  }
  return url
}

export function PhotoImage({ data, className, alt = '' }: { data: string; className: string; alt?: string }) {
  const url = photoURL(data)
  return url ? <img className={className} src={url} alt={alt} decoding="async" /> : <span className={`${className} missing`} />
}

/** Photos linked to a camera, recorder or office device, shown in its inspector. */
export function DevicePhotos({ store, subject }: { store: ProjectStore; subject: PhotoSubject }) {
  const photos = store.project.photos.filter((p) => sameSubject(p.subject, subject))
  return (
    <Section title="Photos">
      {!photos.length && <p className="hint">No photos linked</p>}
      <div className="grid">
        {photos.map((photo) => (
          <button key={photo.id} className="cell" title={photo.caption || 'Site photo'} aria-label={photo.caption || 'Site photo'}
            onClick={() => store.select({ kind: 'photo', id: photo.id })}>
            <PhotoImage data={photo.imageData} className="preview" />
          </button>
        ))}
      </div>
      <AddPhotosButton subject={subject} />
    </Section>
  )
}

const key = (s?: PhotoSubject) => (!s ? '' : `${subjectKind(s)}:${subjectID(s)}`)
const subjectFor = (value: string): PhotoSubject => {
  const [kind, id] = value.split(':')
  return kind === 'camera' ? { camera: { _0: id } } : kind === 'device' ? { device: { _0: id } } : { recorder: { _0: id } }
}

export function PhotoEditor({ store, photo }: { store: ProjectStore; photo: SitePhoto }) {
  const full = useRef<HTMLDialogElement>(null)
  const { project } = store
  const label = (name: string, floorID?: string) => {
    const floor = store.floorLabel(floorID)
    return floor ? `${name} · ${floor}` : name
  }
  const edit = (recipe: (p: SitePhoto) => void) => store.edit('photos', photo.id, recipe)
  const added = new Date(photo.addedAt)
  return (
    <>
      <button className="cell" aria-label="View Full Size" onClick={() => full.current?.showModal()}>
        <PhotoImage data={photo.imageData} className="photo" alt={photo.caption || 'Site photo'} />
      </button>
      <button onClick={() => full.current?.showModal()}>View Full Size</button>
      <dialog ref={full} className="full" onClick={() => full.current?.close()}>
        <PhotoImage data={photo.imageData} className="full-image" alt={photo.caption || 'Site photo'} />
      </dialog>
      <Section title="Photo">
        <TextField label="Caption" placeholder="NVR rack, east entrance…" value={photo.caption}
          onChange={(v) => edit((p) => { p.caption = v })} />
        <Row label="Added">{Number.isNaN(added.getTime()) ? photo.addedAt
          : added.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</Row>
      </Section>
      <Section title="Linked Device" footer="Link a photo of an NVR, camera, office device or its label to that device.">
        <Row label="Device">
          <Select label="Device" value={key(photo.subject)}
            options={[['', 'None'],
              ...project.recorders.map((r) => [`recorder:${r.id}`, label(r.name, r.floorID)] as const),
              ...project.cameras.map((c) => [`camera:${c.id}`, label(c.name, c.floorID)] as const),
              ...project.devices.map((d) => [`device:${d.id}`, label(d.name, d.floorID)] as const)]}
            onChange={(v) => edit((p) => { if (v) p.subject = subjectFor(v); else delete p.subject })} />
        </Row>
        {photo.subject && <button onClick={() => store.reveal(photo.subject!)}>Show Device</button>}
      </Section>
      <Section title="Location on Plan">
        {store.pendingPhotoPinID === photo.id ? (
          <>
            <p className="hint">{store.statusHint}</p>
            <button onClick={() => store.cancelInProgressDrawing()}>Cancel</button>
          </>
        ) : photo.position ? (
          <>
            <Row label="Floor">{project.floors.find((f) => f.id === photo.floorID)?.name ?? '—'}</Row>
            <div className="buttons">
              {photo.floorID !== store.currentFloorID && <button onClick={() => store.setCurrentFloor(photo.floorID)}>Go to Floor</button>}
              <button onClick={() => store.beginPinning(photo.id)}>Move Pin</button>
              <button onClick={() => store.unpin(photo.id)}>Remove Pin</button>
            </div>
          </>
        ) : (
          <button title="Then click the spot on the current floor where the photo was taken"
            onClick={() => store.beginPinning(photo.id)}>Pin on Plan</button>
        )}
      </Section>
      <button className="destructive" onClick={() => store.deleteSelection()}><Icon name="trash" size={14} /> Delete Photo</button>
    </>
  )
}
