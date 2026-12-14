// Licensing data in Postgres. Every query is parameterised; nothing from a request is ever
// spliced into SQL text. Times are Unix seconds.
import type { Plan } from './crypto.js';

/** Runs one parameterised statement and returns its rows (postgres.js in production, PGlite in tests). */
export type Query = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DOUBLE PRECISION NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('web', 'app')),
  created_at DOUBLE PRECISION NOT NULL,
  expires_at DOUBLE PRECISION NOT NULL
);
CREATE TABLE IF NOT EXISTS email_codes (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  code_hash TEXT NOT NULL,
  expires_at DOUBLE PRECISION NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, purpose)
);
CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  key_sealed TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('monthly', 'yearly')),
  status TEXT NOT NULL,
  period_end DOUBLE PRECISION NOT NULL,
  checkout_session TEXT NOT NULL UNIQUE,
  stripe_customer TEXT,
  stripe_subscription TEXT UNIQUE,
  email TEXT,
  owner_account TEXT NOT NULL REFERENCES accounts(id),
  assigned_email TEXT NOT NULL,
  created_at DOUBLE PRECISION NOT NULL,
  -- Team plans: the purchase's own key holds the number of people paid for. The keys the owner
  -- creates for employees point to it and follow its subscription.
  seats INTEGER,
  team_id TEXT REFERENCES licenses(id) ON DELETE CASCADE
);
ALTER TABLE licenses ADD COLUMN IF NOT EXISTS seats INTEGER;
ALTER TABLE licenses ADD COLUMN IF NOT EXISTS team_id TEXT REFERENCES licenses(id) ON DELETE CASCADE;
ALTER TABLE licenses ADD COLUMN IF NOT EXISTS created_seq BIGSERIAL;
CREATE INDEX IF NOT EXISTS licenses_team ON licenses (team_id);
CREATE INDEX IF NOT EXISTS licenses_owner ON licenses (owner_account);
CREATE TABLE IF NOT EXISTS activations (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  device TEXT NOT NULL,
  device_name TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK (slot >= 0 AND slot < 20),
  created_at DOUBLE PRECISION NOT NULL,
  last_seen DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (license_id, device),
  UNIQUE (license_id, slot)
);
CREATE TABLE IF NOT EXISTS trials (
  subject TEXT PRIMARY KEY,
  started_at DOUBLE PRECISION NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  window_start DOUBLE PRECISION NOT NULL,
  count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  received_at DOUBLE PRECISION NOT NULL
);
`;

export interface License {
  id: string;
  keyHash: string;
  keySealed: string;
  plan: Plan;
  /** The Stripe subscription status: active, trialing, past_due, canceled, unpaid… */
  status: string;
  /** End of the paid period, Unix seconds. */
  periodEnd: number;
  checkoutSession: string;
  stripeCustomer: string | null;
  stripeSubscription: string | null;
  email: string | null;
  /** The account that bought it and manages it. */
  ownerAccount: string;
  /** Only an account with this (verified) email can use the key; the owner can change it. */
  assignedEmail: string;
  createdAt: number;
  /** Team purchase: how many people are paid for (on the purchase's own key only). */
  seats: number | null;
  /** Team key: the purchase it belongs to and follows. */
  teamID: string | null;
}

export interface Account {
  id: string;
  /** The employee ID shown to people and written into project history, e.g. E-7K3QX9. */
  publicID: string;
  name: string;
  email: string;
  passwordHash: string;
  verified: boolean;
  createdAt: number;
}

const toAccount = (r: Record<string, unknown>): Account => ({
  id: String(r.id), publicID: String(r.public_id), name: String(r.name), email: String(r.email), passwordHash: String(r.password_hash), verified: r.verified === true, createdAt: Number(r.created_at),
});

export interface Activation { device: string; deviceName: string; createdAt: number; lastSeen: number }

const toLicense = (r: Record<string, unknown>): License => ({
  id: String(r.id), keyHash: String(r.key_hash), keySealed: String(r.key_sealed), plan: r.plan as Plan,
  status: String(r.status), periodEnd: Number(r.period_end), checkoutSession: String(r.checkout_session),
  stripeCustomer: (r.stripe_customer as string | null) ?? null, stripeSubscription: (r.stripe_subscription as string | null) ?? null,
  email: (r.email as string | null) ?? null, ownerAccount: String(r.owner_account), assignedEmail: String(r.assigned_email),
  createdAt: Number(r.created_at), seats: r.seats == null ? null : Number(r.seats), teamID: (r.team_id as string | null) ?? null,
});

export class Store {
  constructor(private query: Query) {}

  /** Statements are split on semicolons, so the schema (comments included) must not contain any others. */
  async migrate(): Promise<void> {
    for (const statement of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await this.query(statement);
  }

  async licenseByHash(hash: string): Promise<License | null> {
    const [row] = await this.query('SELECT * FROM licenses WHERE key_hash = $1', [hash]);
    return row ? toLicense(row) : null;
  }

  async licenseBySession(sessionId: string): Promise<License | null> {
    const [row] = await this.query('SELECT * FROM licenses WHERE checkout_session = $1', [sessionId]);
    return row ? toLicense(row) : null;
  }

  /** Inserts unless this checkout already has a license; returns the one that's stored. */
  async insertLicense(l: License): Promise<License> {
    await this.query(
      `INSERT INTO licenses (id, key_hash, key_sealed, plan, status, period_end, checkout_session, stripe_customer,
         stripe_subscription, email, owner_account, assigned_email, created_at, seats, team_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT (checkout_session) DO NOTHING`,
      [l.id, l.keyHash, l.keySealed, l.plan, l.status, l.periodEnd, l.checkoutSession, l.stripeCustomer,
        l.stripeSubscription, l.email, l.ownerAccount, l.assignedEmail, l.createdAt, l.seats, l.teamID],
    );
    return (await this.licenseBySession(l.checkoutSession))!;
  }

  /** Applies Stripe's latest view of a subscription. The plan follows its price; a team's size, its quantity. */
  async updateSubscription(subscription: string, status: string, periodEnd: number, plan: Plan | null, seats: number | null = null): Promise<boolean> {
    const rows = await this.query(
      `UPDATE licenses SET status = $2, period_end = $3, plan = COALESCE($4, plan),
         seats = CASE WHEN seats IS NULL THEN NULL ELSE COALESCE($5, seats) END
       WHERE stripe_subscription = $1 RETURNING id`,
      [subscription, status, periodEnd, plan, seats],
    );
    return rows.length > 0;
  }

  async licenseByID(id: string): Promise<License | null> {
    const [row] = await this.query('SELECT * FROM licenses WHERE id = $1', [id]);
    return row ? toLicense(row) : null;
  }

  /** A team's keys, the purchase's own key first, then the others in the order they were made. */
  async teamKeys(teamID: string): Promise<License[]> {
    return (await this.query(
      'SELECT * FROM licenses WHERE id = $1 OR team_id = $1 ORDER BY (team_id IS NOT NULL), created_seq', [teamID])).map(toLicense);
  }

  /** Adds a team key unless the team already has as many as it paid for. */
  async insertTeamKey(l: License, team: License): Promise<boolean> {
    const rows = await this.query(
      `INSERT INTO licenses (id, key_hash, key_sealed, plan, status, period_end, checkout_session, stripe_customer,
         stripe_subscription, email, owner_account, assigned_email, created_at, seats, team_id)
       SELECT $1, $2, $3, $4, $5, $6, $7, NULL, NULL, NULL, $8, $9, $10, NULL, $11
       WHERE (SELECT count(*) FROM licenses WHERE id = $11 OR team_id = $11) < $12
       RETURNING id`,
      [l.id, l.keyHash, l.keySealed, l.plan, l.status, l.periodEnd, l.checkoutSession, l.ownerAccount, l.assignedEmail,
        l.createdAt, team.id, team.seats ?? 0],
    );
    return rows.length > 0;
  }

  async deleteTeamKey(id: string, ownerAccount: string): Promise<boolean> {
    const rows = await this.query(
      'DELETE FROM licenses WHERE id = $1 AND owner_account = $2 AND team_id IS NOT NULL RETURNING id', [id, ownerAccount]);
    return rows.length > 0;
  }

  async activations(licenseId: string): Promise<Activation[]> {
    const rows = await this.query('SELECT * FROM activations WHERE license_id = $1 ORDER BY created_at', [licenseId]);
    return rows.map((r) => ({
      device: String(r.device), deviceName: String(r.device_name), createdAt: Number(r.created_at), lastSeen: Number(r.last_seen),
    }));
  }

  /**
   * Adds the device if the license has room. Each device takes a numbered slot below `limit`,
   * and the database refuses two devices in one slot, so simultaneous activations can never
   * go over the limit. Returns false when the license is full.
   */
  async activate(licenseId: string, device: string, deviceName: string, now: number, limit: number): Promise<boolean> {
    if (await this.touch(licenseId, device, now)) return true;
    try {
      const rows = await this.query(
        `INSERT INTO activations (license_id, device, device_name, slot, created_at, last_seen)
         SELECT $1, $2, $3, s, $4, $4 FROM generate_series(0, $5::int - 1) AS s
         WHERE s NOT IN (SELECT slot FROM activations WHERE license_id = $1)
         ORDER BY s LIMIT 1
         RETURNING device`,
        [licenseId, device, deviceName, now, limit],
      );
      return rows.length > 0;
    } catch {
      // Another activation took the same slot (or added this device) at the same moment.
      return this.touch(licenseId, device, now);
    }
  }

  async touch(licenseId: string, device: string, now: number): Promise<boolean> {
    const rows = await this.query(
      'UPDATE activations SET last_seen = $3 WHERE license_id = $1 AND device = $2 RETURNING device', [licenseId, device, now]);
    return rows.length > 0;
  }

  async deactivate(licenseId: string, device: string): Promise<boolean> {
    const rows = await this.query('DELETE FROM activations WHERE license_id = $1 AND device = $2 RETURNING device', [licenseId, device]);
    return rows.length > 0;
  }

  /**
   * The trial start shared by a device and an account: the earliest either one ever had. The
   * first request starts it; a new account on the same computer, or the same account on a new
   * computer, gets no new week.
   */
  async trialStart(subjects: string[], now: number): Promise<number> {
    const [row] = await this.query('SELECT min(started_at) AS started FROM trials WHERE subject = ANY($1)', [subjects]);
    const start = row?.started == null ? now : Number(row.started);
    for (const subject of subjects) {
      await this.query('INSERT INTO trials (subject, started_at) VALUES ($1, $2) ON CONFLICT (subject) DO NOTHING', [subject, start]);
    }
    return start;
  }

  // MARK: Accounts

  async createAccount(a: Account): Promise<boolean> {
    const rows = await this.query(
      `INSERT INTO accounts (id, public_id, name, email, password_hash, verified, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT DO NOTHING RETURNING id`,
      [a.id, a.publicID, a.name, a.email, a.passwordHash, a.verified, a.createdAt]);
    return rows.length > 0;
  }

  async accountByEmail(email: string): Promise<Account | null> {
    const [row] = await this.query('SELECT * FROM accounts WHERE email = $1', [email]);
    return row ? toAccount(row) : null;
  }

  async accountByID(id: string): Promise<Account | null> {
    const [row] = await this.query('SELECT * FROM accounts WHERE id = $1', [id]);
    return row ? toAccount(row) : null;
  }

  /** Names and employee IDs of the accounts behind some emails (for the owner's key list). */
  async accountsByEmail(emails: string[]): Promise<Account[]> {
    if (!emails.length) return [];
    return (await this.query('SELECT * FROM accounts WHERE email = ANY($1)', [emails])).map(toAccount);
  }

  async setName(id: string, name: string): Promise<void> {
    await this.query('UPDATE accounts SET name = $2 WHERE id = $1', [id, name]);
  }

  async setVerified(id: string): Promise<void> {
    await this.query('UPDATE accounts SET verified = TRUE WHERE id = $1', [id]);
  }

  async setPassword(id: string, hash: string): Promise<void> {
    await this.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [id, hash]);
    // A new password signs out every session.
    await this.query('DELETE FROM sessions WHERE account_id = $1', [id]);
  }

  async createSession(tokenHash: string, accountID: string, kind: 'web' | 'app', now: number, expires: number): Promise<void> {
    await this.query('INSERT INTO sessions (token_hash, account_id, kind, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)',
      [tokenHash, accountID, kind, now, expires]);
  }

  async sessionAccount(tokenHash: string, kind: 'web' | 'app', now: number): Promise<Account | null> {
    const [row] = await this.query(
      `SELECT accounts.* FROM sessions JOIN accounts ON accounts.id = sessions.account_id
       WHERE sessions.token_hash = $1 AND sessions.kind = $2 AND sessions.expires_at > $3`, [tokenHash, kind, now]);
    return row ? toAccount(row) : null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async setCode(accountID: string, purpose: 'verify' | 'reset', codeHash: string, expires: number): Promise<void> {
    await this.query(
      `INSERT INTO email_codes (account_id, purpose, code_hash, expires_at, attempts) VALUES ($1, $2, $3, $4, 0)
       ON CONFLICT (account_id, purpose) DO UPDATE SET code_hash = $3, expires_at = $4, attempts = 0`,
      [accountID, purpose, codeHash, expires]);
  }

  /** Counts an attempt and returns the stored code, or null if there's none left to try. */
  async takeCodeAttempt(accountID: string, purpose: 'verify' | 'reset', now: number, maxAttempts: number): Promise<string | null> {
    const [row] = await this.query(
      `UPDATE email_codes SET attempts = attempts + 1
       WHERE account_id = $1 AND purpose = $2 AND expires_at > $3 AND attempts < $4 RETURNING code_hash`,
      [accountID, purpose, now, maxAttempts]);
    return row ? String(row.code_hash) : null;
  }

  async clearCode(accountID: string, purpose: 'verify' | 'reset'): Promise<void> {
    await this.query('DELETE FROM email_codes WHERE account_id = $1 AND purpose = $2', [accountID, purpose]);
  }

  async licensesOwnedBy(accountID: string): Promise<License[]> {
    return (await this.query('SELECT * FROM licenses WHERE owner_account = $1 ORDER BY created_at', [accountID])).map(toLicense);
  }

  async licensesAssignedTo(email: string): Promise<License[]> {
    return (await this.query('SELECT * FROM licenses WHERE assigned_email = $1 ORDER BY created_at', [email])).map(toLicense);
  }

  /** Changes who can use a key; only its owner can. Removes its devices, so the old user is signed out of it. */
  async assign(licenseID: string, ownerAccount: string, email: string): Promise<boolean> {
    const rows = await this.query(
      'UPDATE licenses SET assigned_email = $3 WHERE id = $1 AND owner_account = $2 RETURNING id', [licenseID, ownerAccount, email]);
    if (rows.length) await this.query('DELETE FROM activations WHERE license_id = $1', [licenseID]);
    return rows.length > 0;
  }

  async licenseOwned(licenseID: string, ownerAccount: string): Promise<License | null> {
    const [row] = await this.query('SELECT * FROM licenses WHERE id = $1 AND owner_account = $2', [licenseID, ownerAccount]);
    return row ? toLicense(row) : null;
  }

  /** Counts a request in a fixed window and returns the count so far, atomically. */
  async hit(bucket: string, now: number, windowSeconds: number): Promise<number> {
    const start = Math.floor(now / windowSeconds) * windowSeconds;
    const [row] = await this.query(
      `INSERT INTO rate_limits (bucket, window_start, count) VALUES ($1, $2, 1)
       ON CONFLICT (bucket) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = $2 THEN rate_limits.count + 1 ELSE 1 END,
         window_start = $2
       RETURNING count`,
      [bucket, start],
    );
    return Number(row.count);
  }

  /** True the first time an event ID is seen, so retried webhooks are handled once. */
  async firstDelivery(eventId: string, now: number): Promise<boolean> {
    const rows = await this.query(
      'INSERT INTO webhook_events (id, received_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING RETURNING id', [eventId, now]);
    return rows.length > 0;
  }

  async forgetDelivery(eventId: string): Promise<void> {
    await this.query('DELETE FROM webhook_events WHERE id = $1', [eventId]);
  }
}
