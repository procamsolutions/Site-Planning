// Where windows open, and the support log.
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CASCADE, DEFAULT_SIZE, fitBounds, minimumFor, readWindowState } from '../../src/main/windowState'
import { describe as describeError, log, recentLog, startLog } from '../../src/main/log'

const fullHD = { x: 0, y: 0, width: 1920, height: 1040 }
// 1366×768 at 125% scaling, less the taskbar: smaller than the usual minimum window.
const smallLaptop = { x: 0, y: 0, width: 1093, height: 574 }

describe('window placement', () => {
  it('centres the default size on a large screen', () => {
    expect(fitBounds(undefined, fullHD)).toEqual({ x: 260, y: 70, ...DEFAULT_SIZE })
  })

  it('never opens larger than a small laptop screen, and lowers the minimum to fit', () => {
    const bounds = fitBounds(undefined, smallLaptop)
    expect(bounds).toEqual({ x: 0, y: 0, width: 1093, height: 574 })
    expect(minimumFor(smallLaptop)).toEqual({ width: 1000, height: 574 })
  })

  it('brings back a window remembered on a screen that is no longer there', () => {
    const bounds = fitBounds({ x: 2500, y: 300, width: 1200, height: 800 }, fullHD)
    expect(bounds).toEqual({ x: 720, y: 240, width: 1200, height: 800 })
  })

  it('steps each new window down and right, staying on screen', () => {
    const first = fitBounds({ x: 100, y: 100, width: 1200, height: 800 }, fullHD)
    const second = fitBounds({ x: 100, y: 100, width: 1200, height: 800 }, fullHD, CASCADE)
    expect(second.x - first.x).toBe(CASCADE)
    expect(second.y - first.y).toBe(CASCADE)
    const last = fitBounds({ x: 100, y: 100, width: 1200, height: 800 }, fullHD, 40 * CASCADE)
    expect(last.x + last.width).toBeLessThanOrEqual(fullHD.width)
    expect(last.y + last.height).toBeLessThanOrEqual(fullHD.height)
  })

  it('works on a second monitor to the left of the main one', () => {
    const left = { x: -1600, y: 0, width: 1600, height: 860 }
    expect(fitBounds({ x: -1500, y: 50, width: 1400, height: 900 }, left)).toEqual({ x: -1500, y: 0, width: 1400, height: 860 })
  })

  it('ignores a damaged settings file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'auvren-window-')), 'window.json')
    expect(readWindowState(file)).toEqual({})
    writeFileSync(file, '{"bounds":{"x":"left"},"maximized":"yes"}')
    expect(readWindowState(file)).toEqual({ bounds: undefined, maximized: false })
    writeFileSync(file, 'not json')
    expect(readWindowState(file)).toEqual({})
  })
})

describe('the support log', () => {
  it('keeps one line per entry, rotates when large, and never throws', () => {
    const folder = mkdtempSync(join(tmpdir(), 'auvren-log-'))
    startLog(folder)
    log.info('Started')
    log.error('Save failed', new Error('disk full\nsecond line'))
    const lines = recentLog().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatch(/ERROR Save failed: Error: disk full second line/)
    for (let i = 0; i < 12_000; i++) log.info(`filler ${'x'.repeat(80)}`)
    expect(existsSync(join(folder, 'auvren.1.log'))).toBe(true)
    expect(readFileSync(join(folder, 'auvren.log'), 'utf8').length).toBeLessThan(1_100_000)
    startLog(join(folder, 'auvren.log', 'not-a-folder'))
    expect(() => log.error('nowhere to write')).not.toThrow()
  })

  it('describes anything thrown in one line', () => {
    expect(describeError('plain')).toBe('plain')
    expect(describeError(new TypeError('bad'))).toMatch(/^TypeError: bad/)
  })
})
