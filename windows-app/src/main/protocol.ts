// `app://bundle/…` serves the built interface and `app://report/<token>` a report
// being printed. Nothing else is loadable.
import { net, protocol } from 'electron'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { imageryTile } from './imagery'

const APP_CSP = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: app://tiles", "font-src 'self' data:", "connect-src 'self' data: blob:", "base-uri 'none'", "form-action 'none'",
].join('; ')
const REPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"

export const reports = new Map<string, string>()

export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])
}

export function serve(rendererDirectory: string, pageOrigin: string): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    if (url.host === 'tiles') return imageryTile(url.pathname, pageOrigin)
    if (url.host === 'report') {
      const html = reports.get(url.pathname.slice(1))
      return html === undefined
        ? new Response('Not found', { status: 404 })
        : new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': REPORT_CSP } })
    }
    const path = normalize(join(rendererDirectory, decodeURIComponent(url.pathname)))
    if (url.host !== 'bundle' || !path.startsWith(rendererDirectory + sep)) return new Response('Not found', { status: 404 })
    const response = await net.fetch(pathToFileURL(path).toString()).catch(() => null)
    if (!response) return new Response('Not found', { status: 404 })
    const headers = new Headers(response.headers)
    headers.set('content-security-policy', APP_CSP)
    if (path.endsWith('.mjs') || path.endsWith('.js')) headers.set('content-type', 'text/javascript')
    if (path.endsWith('.wasm')) headers.set('content-type', 'application/wasm')
    return new Response(response.body, { status: response.status, headers })
  })
}
