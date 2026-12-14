// Accounts: sign-up, email verification, sign-in and password reset.
//
// - Passwords are hashed with scrypt and a random salt; they're compared in constant time.
// - Sessions are 256-bit random tokens; only their SHA-256 hash is stored. The website keeps
//   its token in an HttpOnly, Secure, SameSite cookie (scripts can't read it); the apps send
//   theirs as a bearer token and keep it in the system keychain.
// - Email codes are 6 digits, hashed, valid for 15 minutes and 5 tries.
import { randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { sha256 } from './crypto.js';

const ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** E- and six Crockford base32 characters: a billion IDs, easy to read out on the phone. */
export const newPublicID = () => `E-${Array.from({ length: 6 }, () => ID_ALPHABET[randomInt(0, 32)]).join('')}`;

/** A display name: printable, trimmed, at most 80 characters. */
export function cleanName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return name || null;
}
import type { Account, Store } from './store.js';
import type { Result } from './licensing.js';

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_SECONDS = { web: 30 * 24 * 3600, app: 180 * 24 * 3600 } as const;
const CODE_SECONDS = 15 * 60;
const CODE_ATTEMPTS = 5;
export const MIN_PASSWORD = 10;

const fail = (status: number, code: string, message: string): Result<never> => ({ ok: false, status, code, message });

/** Lower case and trimmed; null unless it looks like an address. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const email = input.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password.normalize('NFKC'), salt, 32, SCRYPT, (e, key) => (e ? reject(e) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Spent on unknown emails too, so sign-in takes as long either way. */
const DUMMY_HASH = `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;

export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

/** Sends through Resend's API (https://resend.com). */
export class ResendMailer implements Mailer {
  constructor(private apiKey: string, private from: string) {}
  async send(to: string, subject: string, text: string): Promise<void> {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [to], subject, text }),
    });
    if (!res.ok) throw new Error(`mail failed: ${res.status}`);
  }
}

export interface Session { token: string; account: Account; expiresAt: number }

export class Accounts {
  constructor(private store: Store, private mailer: Mailer | null, private now: () => number) {}

  private async sendCode(account: Account, purpose: 'verify' | 'reset'): Promise<void> {
    if (!this.mailer) throw new Error('mail not configured');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.store.setCode(account.id, purpose, sha256(`${account.id}:${purpose}:${code}`), this.now() + CODE_SECONDS);
    const text = purpose === 'verify'
      ? `Your Auvren verification code is ${code}.\n\nIt expires in 15 minutes. If you didn't sign up, ignore this email.`
      : `Your Auvren password reset code is ${code}.\n\nIt expires in 15 minutes. If you didn't ask to reset your password, ignore this email; your password hasn't changed.`;
    await this.mailer.send(account.email, purpose === 'verify' ? 'Verify your Auvren email' : 'Reset your Auvren password', text);
  }

  private async checkCode(account: Account, purpose: 'verify' | 'reset', code: unknown): Promise<boolean> {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return false;
    const stored = await this.store.takeCodeAttempt(account.id, purpose, this.now(), CODE_ATTEMPTS);
    if (!stored) return false;
    const given = Buffer.from(sha256(`${account.id}:${purpose}:${code.trim()}`));
    if (!timingSafeEqual(given, Buffer.from(stored))) return false;
    await this.store.clearCode(account.id, purpose);
    return true;
  }

  async startSession(account: Account, kind: 'web' | 'app'): Promise<Session> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + SESSION_SECONDS[kind];
    await this.store.createSession(sha256(token), account.id, kind, this.now(), expiresAt);
    return { token, account, expiresAt };
  }

  async session(token: string | null, kind: 'web' | 'app'): Promise<Account | null> {
    if (!token || token.length > 100) return null;
    return this.store.sessionAccount(sha256(token), kind, this.now());
  }

  async endSession(token: string | null): Promise<void> {
    if (token) await this.store.deleteSession(sha256(token));
  }

  async signUp(nameInput: unknown, emailInput: unknown, password: unknown, kind: 'web' | 'app'): Promise<Result<Session>> {
    const name = cleanName(nameInput);
    if (!name) return fail(400, 'bad_name', 'Enter your name.');
    const email = normalizeEmail(emailInput);
    if (!email) return fail(400, 'bad_email', 'Enter a valid email address.');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) {
      return fail(400, 'weak_password', `Use a password of at least ${MIN_PASSWORD} characters.`);
    }
    if (!this.mailer) return fail(503, 'mail_unavailable', 'Sign-up isn’t open yet.');
    if (await this.store.accountByEmail(email)) return fail(409, 'email_taken', 'An account with this email already exists. Sign in instead.');
    const passwordHash = await hashPassword(password);
    let account: Account | null = null;
    // A clash of the random employee ID (about 1 in a billion per account) just picks another.
    for (let attempt = 0; attempt < 5 && !account; attempt++) {
      const candidate: Account = { id: randomUUID(), publicID: newPublicID(), name, email, passwordHash, verified: false, createdAt: this.now() };
      if (await this.store.createAccount(candidate)) account = candidate;
      else if (await this.store.accountByEmail(email)) return fail(409, 'email_taken', 'An account with this email already exists. Sign in instead.');
    }
    if (!account) throw new Error('could not create account');
    await this.sendCode(account, 'verify');
    return { ok: true, value: await this.startSession(account, kind) };
  }

  async verify(account: Account, code: unknown): Promise<Result<null>> {
    if (account.verified) return { ok: true, value: null };
    if (!(await this.checkCode(account, 'verify', code))) return fail(400, 'bad_code', 'That code isn’t right or has expired.');
    await this.store.setVerified(account.id);
    return { ok: true, value: null };
  }

  async resendVerification(account: Account): Promise<Result<null>> {
    if (account.verified) return { ok: true, value: null };
    if (!this.mailer) return fail(503, 'mail_unavailable', 'Email isn’t set up yet.');
    await this.sendCode(account, 'verify');
    return { ok: true, value: null };
  }

  /** One message for a wrong email or a wrong password. */
  async signIn(emailInput: unknown, password: unknown, kind: 'web' | 'app'): Promise<Result<Session>> {
    const email = normalizeEmail(emailInput);
    const account = email ? await this.store.accountByEmail(email) : null;
    const ok = await checkPassword(typeof password === 'string' ? password.slice(0, 200) : '', account?.passwordHash ?? DUMMY_HASH);
    if (!account || !ok) return fail(401, 'bad_credentials', 'The email or password is incorrect.');
    return { ok: true, value: await this.startSession(account, kind) };
  }

  /** Always answers the same, so it can't be used to find out who has an account. */
  async requestReset(emailInput: unknown): Promise<Result<null>> {
    const email = normalizeEmail(emailInput);
    const account = email ? await this.store.accountByEmail(email) : null;
    if (account && this.mailer) await this.sendCode(account, 'reset');
    return { ok: true, value: null };
  }

  async reset(emailInput: unknown, code: unknown, password: unknown): Promise<Result<null>> {
    const email = normalizeEmail(emailInput);
    const account = email ? await this.store.accountByEmail(email) : null;
    if (!account || !(await this.checkCode(account, 'reset', code))) return fail(400, 'bad_code', 'That code isn’t right or has expired.');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) {
      return fail(400, 'weak_password', `Use a password of at least ${MIN_PASSWORD} characters.`);
    }
    await this.store.setPassword(account.id, await hashPassword(password));
    // Receiving the code proves the email, too.
    await this.store.setVerified(account.id);
    return { ok: true, value: null };
  }
}
