// License keys, signed activation tokens and encryption at rest.
//
// - A license key is 125 random bits from the OS CSPRNG, shown as Crockford base32 with the plan
//   in front: AUV-M-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX (monthly) or AUV-Y-… (yearly). Keys are never
//   derived from anything guessable, and the database stores only their SHA-256 hash plus an
//   AES-256-GCM encrypted copy (so the buyer can be shown theirs again after checkout).
// - The apps never trust a key by itself. The server answers with a token signed with Ed25519;
//   the apps hold only the public key, so nobody without the server's private key can make one.
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify,
  type KeyObject,
} from 'node:crypto';

export type Plan = 'monthly' | 'yearly';
export const PLANS: readonly Plan[] = ['monthly', 'yearly'];

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U
const PLAN_CODES: Record<Plan, string> = { monthly: 'M', yearly: 'Y' };
const KEY_BODY_LENGTH = 25; // 25 × 5 = 125 bits

export function generateLicenseKey(plan: Plan): string {
  const bytes = randomBytes(16);
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let body = '';
  for (let i = 0; i < KEY_BODY_LENGTH; i++) {
    body += ALPHABET[Number(bits & 31n)];
    bits >>= 5n;
  }
  return format(PLAN_CODES[plan], body);
}

const format = (code: string, body: string) => `AUV-${code}-${body.match(/.{5}/g)!.join('-')}`;

/**
 * Reads a key as people type it: any case, spaces or dashes, and the letters Crockford base32
 * treats as digits (O → 0, I and L → 1). Returns the canonical form and the plan its prefix
 * names, or null if it can't be a key. The plan is only trusted once the hash matches a key the
 * server issued for that plan.
 */
export function parseLicenseKey(input: unknown): { canonical: string; plan: Plan } | null {
  if (typeof input !== 'string' || input.length > 80) return null;
  const compact = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  const match = /^AUV([MY])([0-9A-HJKMNP-TV-Z]{25})$/.exec(compact);
  if (!match) return null;
  return { canonical: format(match[1], match[2]), plan: match[1] === 'M' ? 'monthly' : 'yearly' };
}

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** What the database stores to find a key; the key itself can't be recovered from it. */
export const keyHash = (canonical: string): string => sha256(`auvren-license-key:${canonical}`);

// MARK: Encryption at rest (AES-256-GCM)

export function encrypt(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function decrypt(sealed: string, key: Buffer): string {
  const data = Buffer.from(sealed, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}

// MARK: Signed tokens (Ed25519)

export type TokenPlan = Plan | 'trial';

export interface TokenPayload {
  /** Format version. */
  v: 1;
  /** 'trial' or the subscription plan the key belongs to. */
  plan: TokenPlan;
  /** The device this token works on (the app's hashed hardware ID). */
  dev: string;
  /** License ID, for paid tokens. */
  lic?: string;
  /** Issued and expiry times, Unix seconds (server clock). */
  iat: number;
  exp: number;
}

const b64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/** `<payload>.<signature>`, both base64url; the signature covers the payload's ASCII text. */
export function signToken(payload: TokenPayload, privateKey: KeyObject): string {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(sign(null, Buffer.from(body, 'ascii'), privateKey))}`;
}

/** The payload if the signature is ours and the shape is right; expiry is the caller's check. */
export function verifyToken(token: unknown, publicKey: KeyObject): TokenPayload | null {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined) return null;
  try {
    if (!verify(null, Buffer.from(body, 'ascii'), publicKey, Buffer.from(signature, 'base64url'))) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
    const plans: TokenPlan[] = ['trial', 'monthly', 'yearly'];
    if (payload.v !== 1 || !plans.includes(payload.plan) || typeof payload.dev !== 'string'
      || !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) return null;
    return payload;
  } catch {
    return null;
  }
}

// MARK: Key material from the environment

export interface KeyMaterial {
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** 32 bytes for AES-256-GCM. */
  encryptionKey: Buffer;
}

/** `LICENSE_SIGNING_KEY` is a PKCS#8 Ed25519 private key, base64 DER or PEM. */
export function loadKeyMaterial(signingKey: string, encryptionKey: string): KeyMaterial {
  const privateKey = signingKey.includes('BEGIN')
    ? createPrivateKey(signingKey)
    : createPrivateKey({ key: Buffer.from(signingKey, 'base64'), format: 'der', type: 'pkcs8' });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('LICENSE_SIGNING_KEY must be an Ed25519 key');
  const encryption = Buffer.from(encryptionKey, 'base64');
  if (encryption.length !== 32) throw new Error('LICENSE_ENCRYPTION_KEY must be 32 bytes, base64');
  return { privateKey, publicKey: createPublicKey(privateKey), encryptionKey: encryption };
}

/** The raw 32-byte public key the apps embed, base64. */
export const rawPublicKey = (publicKey: KeyObject): string =>
  (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');
