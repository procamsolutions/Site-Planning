// A large, synthetic project for performance checks: 3 floors, 60 cameras, 250 walls, 60 doors,
// 40 cables and 40 photos of about 0.5 MB each, on a 3000 × 2400 floor plan (about 30 MB as
// stored). Built from the Apple fixture so every field is one the Apple app writes. No real data.
import { crc32, deflateSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../..')
const fixture = (name: string) => readFileSync(join(root, 'tests/compat/fixtures', name))

/** Deterministic, so every run measures the same project. */
function random(seed: number) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

/** A valid PNG of noise: it compresses about as badly as a scanned plan. */
function noisePNG(width: number, height: number, next: () => number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8) // 8-bit RGB
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const start = y * (width * 3 + 1)
    for (let i = 1; i <= width * 3; i++) rows[start + i] = 200 + Math.floor(next() * 55)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 6 })), chunk('IEND', Buffer.alloc(0)),
  ])
}

/** A real JPEG grown to about `bytes` with comment segments, which viewers ignore. */
function paddedJPEG(bytes: number, label: number): Buffer {
  const jpeg = fixture('images/exif6.jpg')
  const comments: Buffer[] = []
  let size = jpeg.length
  while (size < bytes) {
    const length = Math.min(60_000, bytes - size)
    const segment = Buffer.alloc(length + 4, 0x20 + (label % 90))
    segment.writeUInt16BE(0xfffe, 0)
    segment.writeUInt16BE(length + 2, 2)
    comments.push(segment)
    size += segment.length
  }
  return Buffer.concat([jpeg.subarray(0, 2), ...comments, jpeg.subarray(2)])
}

export const BIG = { cameras: 60, walls: 250, doors: 60, cables: 40, photos: 40 }

export function bigProjectText(): string {
  const next = random(7)
  const file = JSON.parse(fixture('apple-full.camplan').toString('utf8'))
  const p = file.project
  const floors = [0, 1, 2].map((level) => ({ ...p.floors[0], id: uuid(1 + level), level, name: `Level ${level}` }))
  const at = (): [number, number] => [Math.round(next() * 7000) / 100, Math.round(next() * 5500) / 100]
  const floorOf = (i: number) => floors[i % 3].id
  const walls = Array.from({ length: BIG.walls }, (_, i) => {
    const start = at()
    const horizontal = i % 2 === 0
    const length = 2 + next() * 10
    const end: [number, number] = horizontal ? [start[0] + length, start[1]] : [start[0], start[1] + length]
    return { ...p.walls[0], id: uuid(0x1000 + i), start, end, floorID: floorOf(i) }
  })
  const doors = Array.from({ length: BIG.doors }, (_, i) => ({
    ...p.doors[0], id: uuid(0x2000 + i), wallID: walls[i * 4].id, centerOffsetMeters: 1,
  }))
  const recorder = { ...p.recorders[0], id: uuid(0x10), floorID: floorOf(0) }
  const cameras = Array.from({ length: BIG.cameras }, (_, i) => ({
    ...p.cameras[0], id: uuid(0x3000 + i), name: `Camera ${i + 1}`, position: at(), floorID: floorOf(i),
    panDegrees: Math.round(next() * 360), assignedRecorderID: recorder.id, channelNumber: (i % 32) + 1,
  }))
  const cableRuns = Array.from({ length: BIG.cables }, (_, i) => ({
    ...p.cableRuns[0], id: uuid(0x4000 + i), cameraID: cameras[i].id, recorderID: recorder.id, floorID: cameras[i].floorID,
    waypoints: [cameras[i].position, at(), at()],
  }))
  const photos = Array.from({ length: BIG.photos }, (_, i) => ({
    ...p.photos[0], id: uuid(0x5000 + i), caption: `Photo ${i + 1}`, floorID: floorOf(i),
    imageData: paddedJPEG(500_000, i).toString('base64'), subject: { camera: { _0: cameras[i].id } },
  }))
  file.project = {
    ...p, name: 'Big Site', floors, walls, doors, cameras, cableRuns, photos, recorders: [recorder],
    devices: [], floorPlanImageData: noisePNG(3000, 2400, next).toString('base64'), canvasMode: 'floorPlan',
  }
  return JSON.stringify(file)
}
