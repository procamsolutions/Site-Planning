// The licensing server, attacked the ways people try to get a key without paying or use one
// that isn't theirs. Runs the real handlers against an embedded Postgres (PGlite), a fake
// payment provider and a mailbox the test can read.
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import { createContext } from '../server/context.js';
import { generateLicenseKey, keyHash, parseLicenseKey, rawPublicKey, verifyToken } from '../server/crypto.js';
import { COOKIE, handlers, type Context, type HandlerName } from '../server/handlers.js';
import { DEVICE_LIMIT, GRACE_SECONDS, TOKEN_MAX_SECONDS, TRIAL_SECONDS } from '../server/licensing.js';
import type { CheckoutInfo, PaymentEvent, Payments } from '../server/payments.js';
import { TEAM_TIERS, type Cycle, type StripePriceShape } from '../shared/pricing.js';

const SITE = 'https://auvren.test';
const WEBHOOK_SECRET = 'whsec_test';
const sign = (body: string) => createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
const clock = { now: 1_800_000_000 };

/** A Stripe team Price set up exactly as the setup guide says: graduated, 10 / 29 / unlimited. */
function graduatedPrice(id: string, cycle: Cycle): StripePriceShape {
  return {
    id, active: true, currency: 'usd', type: 'recurring', interval: cycle === 'monthly' ? 'month' : 'year', intervalCount: 1,
    usageType: 'licensed', billingScheme: 'tiered', tiersMode: 'graduated', transformQuantity: false,
    tiers: TEAM_TIERS.map((t) => ({ upTo: t.upTo, unitAmount: t.cents[cycle], flatAmount: null })),
  };
}

/** Stands in for Stripe: sessions are only "paid" when the test says so, webhooks need the HMAC. */
class FakePayments implements Payments {
  sessions = new Map<string, CheckoutInfo>();
  created: string[] = [];
  prices = new Map<string, StripePriceShape>([
    ['price_team_graduated_month', graduatedPrice('price_team_graduated_month', 'monthly')],
    ['price_team_graduated_year', graduatedPrice('price_team_graduated_year', 'yearly')],
  ]);
  priceLookups = 0;
  async price(id: string) { this.priceLookups++; return this.prices.get(id) ?? null; }
  async createCheckout(priceId: string, _success: string, _cancel: string, accountId: string, email: string, quantity = 1) {
    const id = `cs_test_${randomBytes(24).toString('hex')}`;
    this.created.push(priceId);
    this.sessions.set(id, {
      sessionId: id, complete: false, paid: false, customerId: 'cus_1', subscriptionId: `sub_${id.slice(-8)}`,
      priceId, subscriptionStatus: 'incomplete', periodEnd: null, email, created: clock.now, accountId, quantity,
    });
    return { url: `https://checkout.stripe.test/${id}` };
  }
  pay(id: string, periodEnd: number) {
    const s = this.sessions.get(id)!;
    this.sessions.set(id, { ...s, complete: true, paid: true, subscriptionStatus: 'active', periodEnd });
  }
  async checkout(id: string) { return this.sessions.get(id) ?? null; }
  async parseWebhook(raw: string, signature: string | null): Promise<PaymentEvent> {
    if (signature !== sign(raw)) throw new Error('bad signature');
    return JSON.parse(raw) as PaymentEvent;
  }
  async portalUrl(customer: string) { return `https://billing.stripe.test/${customer}`; }
}

const keys = generateKeyPairSync('ed25519');
const otherKeys = generateKeyPairSync('ed25519');
const device = (n: number) => n.toString(16).padStart(64, '0');

let ctx: Context;
let payments: FakePayments;
let outbox: { to: string; text: string }[];
let db: PGlite;

beforeEach(async () => {
  clock.now = 1_800_000_000;
  db = new PGlite();
  outbox = [];
  const env = {
    LICENSE_SIGNING_KEY: (keys.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'),
    LICENSE_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    IP_HASH_SALT: 'test-salt-0123456789',
    SITE_URL: `${SITE}/`,
    STRIPE_PRICE_MONTHLY: 'price_month',
    STRIPE_PRICE_YEARLY: 'price_year',
    STRIPE_PRICE_TEAM_GRADUATED_MONTHLY: 'price_team_graduated_month',
    STRIPE_PRICE_TEAM_GRADUATED_YEARLY: 'price_team_graduated_year',
  };
  const mailer = { send: async (to: string, _subject: string, text: string) => { outbox.push({ to, text }); } };
  ctx = (await createContext(env, async (text: string, params: unknown[] = []) =>
    (await db.query(text, params)).rows as Record<string, unknown>[], mailer))!;
  payments = new FakePayments();
  ctx.payments = payments;
  ctx.now = () => clock.now;
  for (const part of [ctx.licensing, ctx.accounts] as unknown as { now: () => number }[]) part.now = () => clock.now;
});

let ip = 0;
interface Caller { cookie?: string; bearer?: string; origin?: string | null; ip?: string }

function call(name: HandlerName, body: unknown, who: Caller = {}, init: { method?: string; raw?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-real-ip': who.ip ?? `10.0.${++ip % 250}.1`, ...init.headers };
  if (who.cookie) headers.cookie = `${COOKIE}=${who.cookie}`;
  if (who.bearer) headers.authorization = `Bearer ${who.bearer}`;
  if (who.origin !== null && !who.bearer) headers.origin = who.origin ?? SITE;
  const method = init.method ?? 'POST';
  return handlers[name](ctx, new Request(`${SITE}/api/${name}`, {
    method, headers, ...(method === 'POST' ? { body: init.raw ?? JSON.stringify(body) } : {}),
  }));
}

const lastCode = (email: string) => /\b(\d{6})\b/.exec(outbox.filter((m) => m.to === email).at(-1)!.text)![1];

/** A verified website account; returns its cookie token. */
async function webUser(email: string, name = 'Owner'): Promise<Caller> {
  const res = await call('signup', { name, email, password: 'correct horse battery' });
  expect(res.status).toBe(200);
  const cookie = /__Host-auvren_session=([^;]+)/.exec(res.headers.get('set-cookie')!)![1];
  expect((await call('verifyEmail', { code: lastCode(email) }, { cookie })).status).toBe(200);
  return { cookie };
}

/** Signs in from the app (signing up first if needed) and returns the bearer token. */
async function appUser(email: string, name = 'Employee', verify = true): Promise<Caller> {
  let res = await call('signin', { email, password: 'correct horse battery', client: 'app' });
  if (res.status !== 200) {
    res = await call('signup', { name, email, password: 'correct horse battery', client: 'app' });
    const bearer = (await res.json()).token;
    if (verify) expect((await call('verifyEmail', { code: lastCode(email) }, { bearer })).status).toBe(200);
    return { bearer };
  }
  return { bearer: (await res.json()).token };
}

/** Buys a plan as a website account, returning the key from the success page. */
async function buy(plan: 'monthly' | 'yearly', owner: Caller): Promise<{ key: string; sessionId: string }> {
  const { url } = await (await call('checkout', { plan }, owner)).json();
  const sessionId = url.split('/').pop();
  payments.pay(sessionId, clock.now + 30 * 86400);
  const res = await call('checkoutSession', { sessionId }, owner);
  expect(res.status).toBe(200);
  return { key: (await res.json()).key, sessionId };
}

describe('accounts', () => {
  it('sign up needs a name, an email and a 10-character password, and a verified email to buy', async () => {
    expect((await call('signup', { name: '', email: 'a@b.co', password: 'long enough pass' })).status).toBe(400);
    expect((await call('signup', { name: 'A', email: 'not-an-email', password: 'long enough pass' })).status).toBe(400);
    expect((await call('signup', { name: 'A', email: 'a@b.co', password: 'short' })).status).toBe(400);
    const res = await call('signup', { name: 'Ana', email: 'Ana@Example.com', password: 'long enough pass' });
    const cookieHeader = res.headers.get('set-cookie')!;
    expect(cookieHeader).toMatch(/HttpOnly/);
    expect(cookieHeader).toMatch(/Secure/);
    expect(cookieHeader).toMatch(/SameSite=Lax/);
    const cookie = /__Host-auvren_session=([^;]+)/.exec(cookieHeader)![1];
    const me = await (await call('me', {}, { cookie })).json();
    expect(me.account).toMatchObject({ name: 'Ana', email: 'ana@example.com', verified: false });
    expect(me.account.employeeID).toMatch(/^E-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect((await call('checkout', { plan: 'monthly' }, { cookie })).status).toBe(403);
    expect((await call('signup', { name: 'Ana', email: 'ana@example.com', password: 'long enough pass' })).status).toBe(409);
  });

  it('a wrong code fails, and five wrong tries use up the code', async () => {
    const res = await call('signup', { name: 'Bo', email: 'bo@example.com', password: 'long enough pass', client: 'app' });
    const { token: bearer } = await res.json();
    const code = lastCode('bo@example.com');
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await call('verifyEmail', { code: wrong }, { bearer })).status).toBe(400);
    expect((await call('verifyEmail', { code }, { bearer })).status).toBe(400);
    expect((await call('resendCode', {}, { bearer })).status).toBe(200);
    expect((await call('verifyEmail', { code: lastCode('bo@example.com') }, { bearer })).status).toBe(200);
  });

  it('sign-in gives the same answer for an unknown email and a wrong password, and is limited per email', async () => {
    await webUser('cy@example.com');
    const unknown = await call('signin', { email: 'nobody@example.com', password: 'whatever whatever' });
    const wrong = await call('signin', { email: 'cy@example.com', password: 'whatever whatever' });
    expect(unknown.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await call('signin', { email: 'cy@example.com', password: `guess ${i} guess` })).status);
    expect(statuses.slice(-2)).toEqual([429, 429]);
  });

  it('website requests from another site are refused, even with the cookie', async () => {
    const owner = await webUser('dee@example.com');
    expect((await call('licenses', {}, { ...owner, origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('licenses', {}, { ...owner, origin: null })).status).toBe(403);
    expect((await call('licenses', {}, owner)).status).toBe(200);
  });

  it('password reset proves the email and signs out every session', async () => {
    const owner = await webUser('ed@example.com');
    expect((await call('requestReset', { email: 'nobody@example.com' })).status).toBe(200); // no hint who exists
    expect((await call('requestReset', { email: 'ed@example.com' })).status).toBe(200);
    const code = lastCode('ed@example.com');
    expect((await call('resetPassword', { email: 'ed@example.com', code, password: 'brand new password' })).status).toBe(200);
    expect((await call('licenses', {}, owner)).status).toBe(401);
    expect((await call('signin', { email: 'ed@example.com', password: 'brand new password' })).status).toBe(200);
  });
});

describe('buying', () => {
  it('only through POST: GET requests are refused with nothing in them', async () => {
    for (const name of Object.keys(handlers) as HandlerName[]) {
      const res = await call(name, null, {}, { method: 'GET' });
      expect(res.status, name).toBe(405);
      expect(await res.text()).not.toMatch(/AUV-/);
    }
    const form = await call('signin', null, {}, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, raw: 'email=a&password=b' });
    expect(form.status).toBe(415);
  });

  it('needs a signed-in account and a checkout Stripe reports as paid', async () => {
    expect((await call('checkout', { plan: 'yearly' })).status).toBe(401);
    const owner = await webUser('fay@example.com');
    const { url } = await (await call('checkout', { plan: 'yearly' }, owner)).json();
    const sessionId = url.split('/').pop();
    const pending = await call('checkoutSession', { sessionId }, owner);
    expect(pending.status).toBe(202);
    expect(await pending.text()).not.toMatch(/AUV-/);

    payments.pay(sessionId, clock.now + 365 * 86400);
    const ready = await (await call('checkoutSession', { sessionId }, owner)).json();
    expect(ready).toMatchObject({ status: 'ready', plan: 'yearly' });
    expect(ready.key).toMatch(/^AUV-Y-(?:[0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
    expect((await (await call('checkoutSession', { sessionId }, owner)).json()).key).toBe(ready.key);
  });

  it('someone else’s session ID shows them nothing', async () => {
    const owner = await webUser('gus@example.com');
    const { sessionId } = await buy('monthly', owner);
    const thief = await webUser('thief@example.com');
    const res = await call('checkoutSession', { sessionId }, thief);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toMatch(/AUV-/);
    expect((await call('checkoutSession', { sessionId })).status).toBe(401);
  });

  it('rejects made-up and malformed session IDs', async () => {
    const owner = await webUser('hal@example.com');
    expect((await call('checkoutSession', { sessionId: 'cs_test_doesnotexist0000000' }, owner)).status).toBe(404);
    for (const sessionId of ['', 'x', "cs_test_' OR 1=1 --", 42, null]) {
      expect((await call('checkoutSession', { sessionId }, owner)).status).toBe(400);
    }
  });

  it('takes the plan from the price Stripe charged, never from the browser', async () => {
    const owner = await webUser('ivy@example.com');
    expect((await call('checkout', { plan: 'yearly', priceId: 'price_free', price: 0 }, owner)).status).toBe(200);
    expect(payments.created).toEqual(['price_year']);
    expect((await call('checkout', { plan: 'lifetime' }, owner)).status).toBe(400);
  });

  it('webhooks need Stripe’s signature, and each event is handled once', async () => {
    const owner = await webUser('jo@example.com');
    const { url } = await (await call('checkout', { plan: 'monthly' }, owner)).json();
    const sessionId = url.split('/').pop();
    payments.pay(sessionId, clock.now + 30 * 86400);
    const event = JSON.stringify({ id: 'evt_1', type: 'checkout.completed', checkout: payments.sessions.get(sessionId) });
    expect((await call('stripeWebhook', null, {}, { raw: event, headers: { 'stripe-signature': 'forged' } })).status).toBe(400);
    expect((await call('stripeWebhook', null, {}, { raw: event })).status).toBe(400);
    expect(await ctx.store.licenseBySession(sessionId)).toBeNull();
    expect((await call('stripeWebhook', null, {}, { raw: event, headers: { 'stripe-signature': sign(event) } })).status).toBe(200);
    expect((await ctx.store.licenseBySession(sessionId))?.plan).toBe('monthly');
    const again = await call('stripeWebhook', null, {}, { raw: event, headers: { 'stripe-signature': sign(event) } });
    expect(await again.json()).toMatchObject({ duplicate: true });
  });

  it('keys are stored only as a hash and an encrypted copy', async () => {
    const { key } = await buy('yearly', await webUser('kim@example.com'));
    const dump = JSON.stringify((await db.query('SELECT * FROM licenses')).rows);
    expect(dump).not.toContain(key);
    expect(dump).not.toContain(key.replace(/-/g, ''));
    const accounts = JSON.stringify((await db.query('SELECT * FROM accounts')).rows);
    expect(accounts).not.toContain('correct horse battery');
  });
});

describe('using a key in the app', () => {
  it('needs the app signed in, as the account the key is assigned to', async () => {
    const owner = await webUser('lee@example.com');
    const { key } = await buy('yearly', owner);
    expect((await call('activate', { key, deviceId: device(1), deviceName: 'Mac' })).status).toBe(401);

    const stranger = await appUser('stranger@example.com');
    const mismatch = await call('activate', { key, deviceId: device(1), deviceName: 'Mac' }, stranger);
    expect(mismatch.status).toBe(403);
    const body = await mismatch.json();
    expect(body).toMatchObject({ error: 'email_mismatch' });
    expect(body.message).toMatch(/Contact support, or sign in on the Auvren website/);
    expect(body.token).toBeUndefined();

    const unverified = await appUser('lee2@example.com', 'Lee', false);
    expect((await (await call('activate', { key, deviceId: device(1), deviceName: 'Mac' }, unverified)).json()).error).toBe('unverified');

    const me = await appUser('lee@example.com');
    const res = await call('activate', { key, deviceId: device(1), deviceName: 'Front office Mac' }, me);
    expect(res.status).toBe(200);
  });

  it('the owner can give a key to an employee; it then works only for the employee', async () => {
    const owner = await webUser('boss@example.com', 'Boss');
    const { key } = await buy('monthly', owner);
    const bossApp = await appUser('boss@example.com');
    expect((await call('activate', { key, deviceId: device(1), deviceName: 'Boss Mac' }, bossApp)).status).toBe(200);

    const [license] = (await (await call('licenses', {}, owner)).json()).licenses;
    expect(license).toMatchObject({ owned: true, assignedEmail: 'boss@example.com', hint: key.slice(-5) });
    expect((await call('assign', { licenseId: license.id, email: 'Worker@Example.com' }, owner)).status).toBe(200);

    // The boss's computer was signed out of the key; its next check fails.
    expect((await (await call('validate', { key, deviceId: device(1) }, bossApp)).json()).error).toBe('email_mismatch');
    const worker = await appUser('worker@example.com', 'Wren Worker');
    expect((await call('activate', { key, deviceId: device(2), deviceName: 'Wren PC' }, worker)).status).toBe(200);

    // The owner sees who has it, with their employee ID; the worker sees it too, read-only.
    const view = (await (await call('licenses', {}, owner)).json()).licenses[0];
    expect(view.assignee).toMatchObject({ name: 'Wren Worker' });
    expect(view.assignee.employeeID).toMatch(/^E-/);
    const workerWeb = await call('signin', { email: 'worker@example.com', password: 'correct horse battery' });
    const workerCookie = /__Host-auvren_session=([^;]+)/.exec(workerWeb.headers.get('set-cookie')!)![1];
    const theirs = (await (await call('licenses', {}, { cookie: workerCookie })).json()).licenses;
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toMatchObject({ owned: false });
    // Only the owner can reassign it.
    expect((await call('assign', { licenseId: license.id, email: 'me@example.com' }, { cookie: workerCookie })).status).toBe(404);
  });

  it('rejects guessed keys, and a monthly key edited to say yearly', async () => {
    const owner = await webUser('max@example.com');
    const { key } = await buy('monthly', owner);
    const app = await appUser('max@example.com');
    for (const guess of [generateLicenseKey('monthly'), generateLicenseKey('yearly'), key.replace('AUV-M-', 'AUV-Y-'), 'AUV-M-00000-00000-00000-00000-00000', '', 'x'.repeat(5000)]) {
      const res = await call('activate', { key: guess, deviceId: device(1), deviceName: 'Mac' }, app);
      expect(res.status, guess.slice(0, 20)).toBeGreaterThanOrEqual(400);
      expect(await res.text()).not.toMatch(/"token"/);
    }
  });

  it('gives a token signed by the server, tied to one device, never longer than two weeks', async () => {
    const { key } = await buy('yearly', await webUser('ned@example.com'));
    const app = await appUser('ned@example.com');
    // Typed the way people type it: lower case, spaces, O for 0.
    const typed = key.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o');
    const res = await call('activate', { key: typed, deviceId: device(1), deviceName: 'Mac' }, app);
    expect(res.status).toBe(200);
    const { token, plan, expiresAt } = await res.json();
    expect(plan).toBe('yearly');
    const payload = verifyToken(token, keys.publicKey)!;
    expect(payload).toMatchObject({ plan: 'yearly', dev: device(1), exp: expiresAt });
    expect(payload.exp - clock.now).toBeLessThanOrEqual(TOKEN_MAX_SECONDS);
    expect(verifyToken(token, otherKeys.publicKey)).toBeNull();
    const [body, sig] = token.split('.');
    const edited = Buffer.from(JSON.stringify({ ...payload, exp: payload.exp + 10 ** 8 })).toString('base64url');
    expect(verifyToken(`${edited}.${sig}`, keys.publicKey)).toBeNull();
    expect(verifyToken(`${body}.${sig}x`, keys.publicKey)).toBeNull();
    expect(rawPublicKey(keys.publicKey)).toHaveLength(44);
  });

  it(`works on at most ${DEVICE_LIMIT} computers, even when activated all at once`, async () => {
    const owner = await webUser('oz@example.com');
    const { key } = await buy('monthly', owner);
    const app = await appUser('oz@example.com');
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => call('activate', { key, deviceId: device(n), deviceName: `PC ${n}` }, app)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(DEVICE_LIMIT);
    const license = (await ctx.store.licenseByHash(keyHash(parseLicenseKey(key)!.canonical)))!;
    const active = await ctx.store.activations(license.id);
    expect(active).toHaveLength(DEVICE_LIMIT);
    // Removing one on the account page frees its place, and signs that computer out.
    expect((await call('removeDevice', { licenseId: license.id, deviceId: active[0].device }, owner)).status).toBe(200);
    expect((await call('activate', { key, deviceId: device(9), deviceName: 'New PC' }, app)).status).toBe(200);
    expect((await call('validate', { key, deviceId: active[0].device }, app)).status).toBe(403);
  });

  it('stops working when the subscription is cancelled or lapses, and comes back on renewal', async () => {
    const owner = await webUser('pia@example.com');
    const { key, sessionId } = await buy('monthly', owner);
    const app = await appUser('pia@example.com');
    expect((await call('activate', { key, deviceId: device(1), deviceName: 'Mac' }, app)).status).toBe(200);
    const license = (await ctx.store.licenseBySession(sessionId))!;
    const change = (status: string, periodEnd: number, id: string) => {
      const raw = JSON.stringify({ id, type: 'subscription.changed', subscription: { subscriptionId: license.stripeSubscription, status, priceId: 'price_month', periodEnd } });
      return call('stripeWebhook', null, {}, { raw, headers: { 'stripe-signature': sign(raw) } });
    };
    clock.now += 30 * 86400 + GRACE_SECONDS - 60;
    expect((await call('validate', { key, deviceId: device(1) }, app)).status).toBe(200);
    clock.now += 120;
    expect((await (await call('validate', { key, deviceId: device(1) }, app)).json()).error).toBe('subscription_inactive');
    await change('active', clock.now + 30 * 86400, 'evt_renew');
    expect((await call('validate', { key, deviceId: device(1) }, app)).status).toBe(200);
    await change('canceled', clock.now, 'evt_cancel');
    expect((await call('validate', { key, deviceId: device(1) }, app)).status).toBe(403);
  });
});

describe('free trial', () => {
  it('is one week per account and per computer, and never restarts', async () => {
    const app = await appUser('quin@example.com');
    const first = await (await call('trial', { deviceId: device(7) }, app)).json();
    expect(first).toMatchObject({ plan: 'trial', expiresAt: clock.now + TRIAL_SECONDS });
    expect(verifyToken(first.token, keys.publicKey)?.dev).toBe(device(7));
    clock.now += 3 * 86400;
    // A new account on the same computer, or the same account on another, gets the same week.
    const other = await appUser('quin2@example.com');
    expect((await (await call('trial', { deviceId: device(7) }, other)).json()).expiresAt).toBe(first.expiresAt);
    expect((await (await call('trial', { deviceId: device(8) }, app)).json()).expiresAt).toBe(first.expiresAt);
    clock.now += 5 * 86400;
    expect((await (await call('trial', { deviceId: device(7) }, app)).json()).error).toBe('trial_ended');
  });

  it('needs a verified account and a well-formed device ID, and is rate limited', async () => {
    expect((await call('trial', { deviceId: device(1) })).status).toBe(401);
    expect((await call('trial', { deviceId: device(1) }, await appUser('ray@example.com', 'Ray', false))).status).toBe(403);
    const app = await appUser('sam@example.com');
    for (const deviceId of ['', 'abc', 'ab'.repeat(32).toUpperCase(), `${device(1)}0`, { $ne: null }]) {
      expect((await call('trial', { deviceId }, app)).status).toBe(400);
    }
    const statuses = [];
    for (let n = 0; n < 12; n++) statuses.push((await call('trial', { deviceId: device(100 + n) }, { ...app, ip: '198.51.100.7' })).status);
    expect(statuses.slice(-2)).toEqual([429, 429]);
  });
});

describe('when not set up', () => {
  it('fails closed', async () => {
    const res = await handlers.activate(null, new Request(`${SITE}/api/activate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    expect(res.status).toBe(503);
    ctx.payments = null;
    const owner = await webUser('tia@example.com');
    expect((await call('checkout', { plan: 'monthly' }, owner)).status).toBe(503);
    expect(await createContext({}, async () => [])).toBeNull();
  });
});

describe('team plans', () => {
  /** Buys a team plan for `people` people; returns the owner's key and the team's ID. */
  async function buyTeam(owner: Caller, people: number, cycle: 'monthly' | 'yearly' = 'monthly') {
    const res = await call('checkout', { plan: 'team', cycle, people }, owner);
    expect(res.status).toBe(200);
    const sessionId = (await res.json()).url.split('/').pop();
    payments.pay(sessionId, clock.now + 30 * 86400);
    const { key } = await (await call('checkoutSession', { sessionId }, owner)).json();
    const team = (await ctx.store.licenseBySession(sessionId))!;
    return { key, teamId: team.id, sessionId, team };
  }

  it('charges per person at the team price, for 5 to 500 people', async () => {
    const owner = await webUser('teamboss@example.com');
    for (const people of [4, 501, 2.5, '10', null]) {
      expect((await call('checkout', { plan: 'team', cycle: 'monthly', people }, owner)).status, String(people)).toBe(400);
    }
    const { team } = await buyTeam(owner, 7, 'yearly');
    expect(payments.created.at(-1)).toBe('price_team_graduated_year');
    const session = [...payments.sessions.values()].at(-1)!;
    expect(session.quantity).toBe(7);
    expect(team).toMatchObject({ seats: 7, plan: 'yearly' });
    // Individual checkouts stay at one person, whatever the browser says.
    await call('checkout', { plan: 'individual', cycle: 'monthly', people: 40 }, owner);
    expect([...payments.sessions.values()].at(-1)!.quantity).toBe(1);
  });

  it('lets the owner create keys up to the team size, each working only for its employee', async () => {
    const owner = await webUser('crew@example.com', 'Crew Boss');
    const { teamId } = await buyTeam(owner, 5);
    const made: string[] = [];
    for (let n = 1; n <= 4; n++) {
      const res = await call('createTeamKey', { teamId, email: `tech${n}@example.com` }, owner);
      expect(res.status).toBe(200);
      made.push((await res.json()).id);
    }
    const full = await call('createTeamKey', { teamId, email: 'tech5@example.com' }, owner);
    expect(full.status).toBe(409);
    expect((await full.json()).error).toBe('team_full');

    const list = (await (await call('licenses', {}, owner)).json()).licenses;
    expect(list.find((l: { id: string }) => l.id === teamId).team).toEqual({ seats: 5, used: 5 });
    // The owner reveals the key and gives it to the employee.
    const { key } = await (await call('revealKey', { licenseId: made[0] }, owner)).json();
    const tech = await appUser('tech1@example.com', 'Tech One');
    expect((await call('activate', { key, deviceId: device(31), deviceName: 'Van laptop' }, tech)).status).toBe(200);
    expect((await (await call('activate', { key, deviceId: device(32), deviceName: 'PC' }, await appUser('tech2@example.com'))).json()).error)
      .toBe('email_mismatch');

    // Removing a key frees its place; the purchase's own key can't be removed.
    expect((await call('removeTeamKey', { licenseId: made[3] }, owner)).status).toBe(200);
    expect((await call('removeTeamKey', { licenseId: teamId }, owner)).status).toBe(404);
    expect((await call('createTeamKey', { teamId, email: 'tech5@example.com' }, owner)).status).toBe(200);
  });

  it('only the owner can make or remove team keys', async () => {
    const owner = await webUser('own@example.com');
    const { teamId } = await buyTeam(owner, 5);
    const other = await webUser('other@example.com');
    expect((await call('createTeamKey', { teamId, email: 'x@example.com' }, other)).status).toBe(404);
    const { id } = await (await call('createTeamKey', { teamId, email: 'x@example.com' }, owner)).json();
    expect((await call('removeTeamKey', { licenseId: id }, other)).status).toBe(404);
    expect((await call('createTeamKey', { teamId, email: 'x@example.com' }, { ...owner, origin: 'https://evil.example' })).status).toBe(403);
  });

  it('follows the team subscription, and a smaller team switches off its newest keys', async () => {
    const owner = await webUser('shrink@example.com');
    const { teamId, team } = await buyTeam(owner, 6);
    const ids: string[] = [];
    for (let n = 1; n <= 5; n++) ids.push((await (await call('createTeamKey', { teamId, email: `w${n}@example.com` }, owner)).json()).id);
    const keyOf = async (id: string) => (await (await call('revealKey', { licenseId: id }, owner)).json()).key;
    const first = await appUser('w1@example.com'), last = await appUser('w5@example.com');
    const firstKey = await keyOf(ids[0]), lastKey = await keyOf(ids[4]);
    expect((await call('activate', { key: lastKey, deviceId: device(41), deviceName: 'PC' }, last)).status).toBe(200);

    const change = async (status: string, quantity: number, id: string) => {
      const raw = JSON.stringify({ id, type: 'subscription.changed', subscription: {
        subscriptionId: team.stripeSubscription, status, priceId: 'price_team_graduated_month', periodEnd: clock.now + 30 * 86400, quantity } });
      expect((await call('stripeWebhook', null, {}, { raw, headers: { 'stripe-signature': sign(raw) } })).status).toBe(200);
    };
    await change('active', 5, 'evt_shrink');
    const refused = await call('validate', { key: lastKey, deviceId: device(41) }, last);
    expect((await refused.json()).error).toBe('over_team_size');
    expect((await call('activate', { key: firstKey, deviceId: device(42), deviceName: 'PC' }, first)).status).toBe(200);
    const view = (await (await call('licenses', {}, owner)).json()).licenses;
    expect(view.find((l: { id: string }) => l.id === ids[4]).overTeamSize).toBe(true);

    // Cancelling the team stops every key.
    await change('canceled', 5, 'evt_cancel_team');
    expect((await (await call('validate', { key: firstKey, deviceId: device(42) }, first)).json()).error).toBe('subscription_inactive');
  });
});

describe('team checkout pricing', () => {
  async function checkout(owner: Caller, cycle: string, people: unknown) {
    return call('checkout', { plan: 'team', cycle, people }, owner);
  }

  it('maps each billing period to its graduated Price, with quantity = total seats', async () => {
    const owner = await webUser('mapping@example.com');
    for (const [cycle, price] of [['monthly', 'price_team_graduated_month'], ['yearly', 'price_team_graduated_year']] as const) {
      for (const seats of [5, 10, 11, 29, 30, 500]) {
        const res = await checkout(owner, cycle, seats);
        expect(res.status, `${cycle} ${seats}`).toBe(200);
        expect(payments.created.at(-1)).toBe(price);
        expect([...payments.sessions.values()].at(-1)!.quantity).toBe(seats);
      }
    }
    // The Price is checked with Stripe once, then remembered.
    expect(payments.priceLookups).toBe(2);
  });

  it('refuses invalid seat counts before anything reaches Stripe', async () => {
    const owner = await webUser('invalid@example.com');
    for (const people of [4, 0, -5, 501, 1e6, 5.5, '10', '', null, true, [10], { n: 10 }, undefined]) {
      const res = await checkout(owner, 'monthly', people);
      expect(res.status, JSON.stringify(people)).toBe(400);
    }
    expect((await checkout(owner, 'weekly', 10)).status).toBe(400);
    expect(payments.created).toEqual([]);
    expect(payments.priceLookups).toBe(0);
  });

  it('stays closed when the team Price in Stripe is a volume Price or differs from the schedule', async () => {
    const owner = await webUser('volume@example.com');
    payments.prices.set('price_team_graduated_month', { ...graduatedPrice('price_team_graduated_month', 'monthly'), tiersMode: 'volume' });
    payments.prices.set('price_team_graduated_year', { ...graduatedPrice('price_team_graduated_year', 'yearly'),
      tiers: graduatedPrice('x', 'yearly').tiers.map((t, i) => (i === 0 ? { ...t, flatAmount: 1000 } : t)) });
    for (const cycle of ['monthly', 'yearly']) {
      const res = await checkout(owner, cycle, 12);
      expect(res.status).toBe(503);
      expect((await res.json()).error).toBe('checkout_closed');
    }
    // A wrong Price is not remembered: once it's fixed in Stripe, checkout opens.
    payments.prices.set('price_team_graduated_month', graduatedPrice('price_team_graduated_month', 'monthly'));
    expect((await checkout(owner, 'monthly', 12)).status).toBe(200);
    expect(payments.created).toEqual(['price_team_graduated_month']);
    // A Price that isn't in Stripe at all also keeps it closed.
    payments.prices.delete('price_team_graduated_year');
    expect((await checkout(owner, 'yearly', 12)).status).toBe(503);
  });

  it('grants exactly the purchased number of seats once Stripe says it is paid', async () => {
    const owner = await webUser('seats@example.com');
    for (const cycle of ['monthly', 'yearly'] as const) {
      for (const seats of [5, 11, 30]) {
        const res = await checkout(owner, cycle, seats);
        const sessionId = (await res.json()).url.split('/').pop();
        // Unpaid: no key, no seats.
        expect((await call('checkoutSession', { sessionId }, owner)).status).toBe(202);
        payments.pay(sessionId, clock.now + 30 * 86400);
        expect((await call('checkoutSession', { sessionId }, owner)).status).toBe(200);
        const team = (await ctx.store.licenseBySession(sessionId))!;
        expect(team, `${cycle} ${seats}`).toMatchObject({ seats, plan: cycle });
        const view = (await (await call('licenses', {}, owner)).json()).licenses.find((l: { id: string }) => l.id === team.id);
        expect(view.team).toEqual({ seats, used: 1 });
      }
    }
    // Filling an 11-seat team: 10 more keys fit, the 12th is refused.
    const { url } = await (await checkout(owner, 'monthly', 11)).json();
    const sessionId = url.split('/').pop();
    payments.pay(sessionId, clock.now + 30 * 86400);
    await call('checkoutSession', { sessionId }, owner);
    const teamId = (await ctx.store.licenseBySession(sessionId))!.id;
    for (let n = 1; n <= 10; n++) expect((await call('createTeamKey', { teamId, email: `s${n}@example.com` }, owner)).status).toBe(200);
    expect((await (await call('createTeamKey', { teamId, email: 's11@example.com' }, owner)).json()).error).toBe('team_full');
  });

  it('never opens new checkouts on legacy volume Prices, but keeps existing subscriptions on them working', async () => {
    const env = (extra: Record<string, string>) => ({
      LICENSE_SIGNING_KEY: (keys.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'),
      LICENSE_ENCRYPTION_KEY: randomBytes(32).toString('base64'), IP_HASH_SALT: 'test-salt-0123456789', SITE_URL: SITE, ...extra,
    });
    const query = async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows as Record<string, unknown>[];
    const legacyOnly = (await createContext(env({ STRIPE_PRICE_TEAM_MONTHLY: 'price_old_volume' }), query))!;
    expect(legacyOnly.teamPriceFor).toEqual({});
    // Reusing a legacy volume Price ID as the graduated one is refused too.
    const reused = (await createContext(env({ STRIPE_PRICE_TEAM_MONTHLY: 'price_old_volume', STRIPE_PRICE_TEAM_GRADUATED_MONTHLY: 'price_old_volume' }), query))!;
    expect(reused.teamPriceFor).toEqual({});
    const both = (await createContext(env({ STRIPE_PRICE_TEAM_MONTHLY: 'price_old_volume', STRIPE_PRICE_TEAM_GRADUATED_MONTHLY: 'price_new' }), query))!;
    expect(both.teamPriceFor).toEqual({ monthly: 'price_new' });
    // Still recognised for fulfilment and renewals: a paid checkout on the old Price keeps its seats.
    const old = { sessionId: 'cs_test_legacyvolume0001', complete: true, paid: true, customerId: 'cus_9', subscriptionId: 'sub_legacy',
      priceId: 'price_old_volume', subscriptionStatus: 'active', periodEnd: clock.now + 30 * 86400, email: 'legacy@example.com',
      created: clock.now, accountId: null, quantity: 9 };
    await webUser('legacy@example.com');
    const account = (await ctx.store.accountByEmail('legacy@example.com'))!;
    expect((await both.licensing.keyForCheckout({ ...old, accountId: account.id }, account)).ok).toBe(true);
    expect(await ctx.store.licenseBySession(old.sessionId)).toMatchObject({ seats: 9, plan: 'monthly' });
  });
});

describe('the session cookie', () => {
  it('is Secure with the __Host- prefix on https, and plain on local http so every browser keeps it', async () => {
    const https = await call('signup', { name: 'A', email: 'a1@example.com', password: 'long enough pass' });
    expect(https.headers.get('set-cookie')).toMatch(/^__Host-auvren_session=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax/);
    ctx.siteURL = 'http://localhost:5180';
    const local = await handlers.signup(ctx, new Request('http://localhost:5180/api/auth/signup', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5180', 'x-real-ip': '10.9.9.9' },
      body: JSON.stringify({ name: 'B', email: 'b1@example.com', password: 'long enough pass' }) }));
    const header = local.headers.get('set-cookie')!;
    expect(header).toMatch(/^auvren_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax/);
    expect(header).not.toMatch(/Secure/);
    const token = /auvren_session=([^;]+)/.exec(header)![1];
    const me = await handlers.me(ctx, new Request('http://localhost:5180/api/auth/me', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5180', cookie: `auvren_session=${token}` }, body: '{}' }));
    expect(me.status).toBe(200);
  });
});

describe('the API router (one function on Vercel)', async () => {
  const { dispatch, ROUTES } = await import('../server/routes.js');
  it('serves every handler at its path, refuses GET, and 404s anything else', async () => {
    expect(new Set(Object.values(ROUTES))).toEqual(new Set(Object.keys(handlers)));
    const get = await dispatch(new Request(`${SITE}/api/router?route=auth/me`), async () => ctx);
    expect(get.status).toBe(405);
    for (const path of ['nope', '../server/context', 'auth', 'constructor', '__proto__']) {
      expect((await dispatch(new Request(`${SITE}/api/router?route=${path}`, { method: 'POST' }), async () => ctx)).status).toBe(404);
    }
    const viaRewrite = await dispatch(new Request(`${SITE}/api/router?route=auth/me`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: SITE } }), async () => ctx);
    expect(viaRewrite.status).toBe(401);
    const direct = await dispatch(new Request(`${SITE}/api/auth/me`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: SITE } }), async () => ctx);
    expect(direct.status).toBe(401);
  });
});
