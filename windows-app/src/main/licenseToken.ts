// Checking the licensing server's signed tokens (no Electron, so it's unit tested).
import { createPublicKey, verify, type KeyObject } from 'node:crypto'

export interface TokenPayload { v: 1; plan: 'trial' | 'monthly' | 'yearly'; dev: string; lic?: string; iat: number; exp: number }

/** How far the clock may go back before a time already seen, before it counts as tampering. */
export const CLOCK_TOLERANCE = 24 * 3600

/** The server key as a node KeyObject, from its raw 32 bytes. */
export function publicKeyFrom(raw: string): KeyObject | null {
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.length !== 32) return null
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), bytes]), format: 'der', type: 'spki' })
}

/** The payload if `token` was signed by `key` and is well formed. */
export function verifyToken(token: unknown, key: KeyObject | null): TokenPayload | null {
  if (!key || typeof token !== 'string' || token.length > 2000) return null
  const [body, signature, extra] = token.split('.')
  if (!body || !signature || extra !== undefined) return null
  try {
    if (!verify(null, Buffer.from(body, 'ascii'), key, Buffer.from(signature, 'base64url'))) return null
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload
    return p.v === 1 && ['trial', 'monthly', 'yearly'].includes(p.plan) && typeof p.dev === 'string'
      && Number.isFinite(p.iat) && Number.isFinite(p.exp) ? p : null
  } catch {
    return null
  }
}

/** Whether a token lets this computer run now: our device, unexpired, clock not set back. */
export const permits = (p: TokenPayload, device: string, now: number, latestSeen: number): boolean =>
  p.dev === device && now < p.exp && now + CLOCK_TOLERANCE >= latestSeen

