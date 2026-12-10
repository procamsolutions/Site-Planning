import { describe, expect, it } from 'vitest'
import { fileName, flag, isAppURL, projectArguments, text, withExtension } from '../../src/main/validate'

describe('checks on what the window sends', () => {
  it('accepts only the app’s own pages', () => {
    expect(isAppURL('app://bundle/index.html')).toBe(true)
    expect(isAppURL('app://report/abc')).toBe(false)
    expect(isAppURL('file:///C:/evil.html')).toBe(false)
    expect(isAppURL('https://example.invalid/')).toBe(false)
    expect(isAppURL('http://localhost:5173/', 'http://localhost:5173')).toBe(true)
    expect(isAppURL('http://localhost:9999/', 'http://localhost:5173')).toBe(false)
    expect(isAppURL('not a url')).toBe(false)
  })

  it('rejects wrong types and oversized values', () => {
    expect(() => text(5, 10)).toThrow()
    expect(() => text('x'.repeat(11), 10)).toThrow()
    expect(() => flag('yes')).toThrow()
  })

  it('turns any title into a safe Windows file name', () => {
    expect(fileName('..\\..\\Windows\\system32', '.camplan')).toBe('-..-Windows-system32.camplan')
    expect(fileName('a/b:c*d?', '.pdf')).toBe('a-b-c-d-.pdf')
    expect(fileName('CON', '.camplan')).toBe('_CON.camplan')
    expect(fileName('  ...  ', '.csv')).toBe('Untitled.csv')
    expect(fileName('x'.repeat(500), '.csv')).toHaveLength(124)
    expect(withExtension('C:\\a\\Site', '.camplan')).toBe('C:\\a\\Site.camplan')
    expect(withExtension('Site.CamPlan', '.camplan')).toBe('Site.CamPlan')
  })

  it('picks project files off a command line', () => {
    expect(projectArguments(['app.exe', '--flag', 'C:\\Sites\\A.CAMPLAN', 'notes.txt'])).toEqual(['C:\\Sites\\A.CAMPLAN'])
  })
})
