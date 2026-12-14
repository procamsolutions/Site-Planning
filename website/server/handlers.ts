// HTTP endpoints, as plain `Request → Response` functions: the Vercel files in /api and the
// local dev server both call these, and the tests call them directly.
//
// Every endpoint: POST only (a GET, link, image tag or prefetch gets 405 and nothing else),
// JSON bodies under 8 KB, per-IP rate limits, `Cache-Control: no-store` so no key or token is
// cached by a browser or CDN, and generic errors that don't reveal what exists.
//
// Who's asking:
// - The website signs in with an HttpOnly, Secure, SameSite=Lax cookie that scripts can't read,
//   and every cookie request must come from the site's own origin (no cross-site forgery).
// - The apps send `Authorization: Bearer <token>`; cookies are never used for them.
import { PLANS, sha256, type Plan } from './crypto.js';
import { normalizeEmail, cleanName, SESSION_SECONDS, type Accounts, type Session } from './accounts.js';
import { isDeviceID, type Licensing, type Result } from './licensing.js';
import type { Payments } from './payments.js';
import { isValidTeamSeats, teamPriceProblems, TEAM_MAX_SEATS, TEAM_MIN_SEATS } from '../shared/pricing.js';
import type { Account, Store } from './store.js';

export interface Context {
  licensing: Licensing;
  accounts: Accounts;
  store: Store;
  /** Null until Stripe is set up: purchase endpoints then answer 503. */
  payments: Payments | null;
  /** Price IDs by plan, for creating checkouts. */
  priceFor: Partial<Record<Plan, string>>;
  /**
   * Graduated team Price IDs by billing period (quantity = total seats). Checkout only opens
   * once the server has confirmed with Stripe that the Price matches shared/pricing.ts.
   */
  teamPriceFor?: Partial<Record<Plan, string | undefined>>;
  /** Public site address, e.g. https://auvren.com (no trailing slash). */
  siteURL: string;
  /** Salt for hashing IP addresses before they're stored for rate limiting. */
  ipSalt: string;
  now: () => number;
}

const MAX_BODY = 8 * 1024;
export const COOKIE = '__Host-auvren_session';
/** Local development over plain http (http://localhost): browsers like Safari drop Secure
 *  cookies there, and the __Host- prefix requires Secure, so it gets a plain name. */
const DEV_COOKIE = 'auvren_session';
const secureSite = (ctx: Context) => ctx.siteURL.startsWith('https://');
const cookieName = (ctx: Context) => (secureSite(ctx) ? COOKIE : DEV_COOKIE);
const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });
const error = (status: number, code: string, message: string, extra: Record<string, string> = {}) =>
  json(status, { error: code, message }, extra);

class HttpError extends Error {
  constructor(readonly response: Response) { super('http'); }
}
const stop = (status: number, code: string, message: string): never => { throw new HttpError(error(status, code, message)); };
const unwrap = <T>(result: Result<T>): T => (result.ok ? result.value : stop(result.status, result.code, result.message));

function clientIP(request: Request): string {
  // Set by the hosting proxy (Vercel overwrites whatever the client sent).
  return request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'unknown';
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    stop(415, 'unsupported_media_type', 'Send JSON.');
  }
  const text = await request.text();
  if (text.length > MAX_BODY) stop(413, 'too_large', 'Request too large.');
  try {
    const value = JSON.parse(text || '{}') as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* falls through */ }
  return stop(400, 'bad_request', 'Malformed request.');
}

/** Counts the request against a per-IP (and optionally per-subject) limit for the hour. */
async function limit(ctx: Context, request: Request, name: string, max: number, subject = ''): Promise<void> {
  const bucket = `${name}:${sha256(`${ctx.ipSalt}:${subject || clientIP(request)}`)}`;
  if ((await ctx.store.hit(bucket, ctx.now(), 3600)) > max) stop(429, 'rate_limited', 'Too many requests. Try again later.');
}

const cookieToken = (ctx: Context, request: Request) => {
  const name = cookieName(ctx);
  return request.headers.get('cookie')?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
};
const bearerToken = (request: Request) => /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? null;

/** Cookie requests must come from our own pages. */
function checkOrigin(ctx: Context, request: Request): void {
  if (request.headers.get('origin') !== ctx.siteURL) stop(403, 'bad_origin', 'Request refused.');
}

async function webAccount(ctx: Context, request: Request): Promise<Account> {
  checkOrigin(ctx, request);
  return (await ctx.accounts.session(cookieToken(ctx, request), 'web')) ?? stop(401, 'signed_out', 'Sign in to continue.');
}

async function appAccount(ctx: Context, request: Request): Promise<Account> {
  return (await ctx.accounts.session(bearerToken(request), 'app')) ?? stop(401, 'signed_out', 'Sign in to continue.');
}

/** Either kind of caller, for endpoints both the website and the apps use. */
const anyAccount = (ctx: Context, request: Request) => (bearerToken(request) ? appAccount(ctx, request) : webAccount(ctx, request));

const cookieFlags = (ctx: Context) => `Path=/; HttpOnly;${secureSite(ctx) ? ' Secure;' : ''} SameSite=Lax`;
const sessionCookie = (ctx: Context, session: Session) =>
  `${cookieName(ctx)}=${session.token}; ${cookieFlags(ctx)}; Max-Age=${SESSION_SECONDS.web}`;
const clearCookie = (ctx: Context) => `${cookieName(ctx)}=; ${cookieFlags(ctx)}; Max-Age=0`;

export const publicAccount = (a: Account) => ({ name: a.name, email: a.email, employeeID: a.publicID, verified: a.verified });

/** The website gets a cookie; the apps get the token in the body. */
function signedIn(ctx: Context, session: Session, client: 'web' | 'app'): Response {
  if (client === 'web') return json(200, { account: publicAccount(session.account) }, { 'Set-Cookie': sessionCookie(ctx, session) });
  return json(200, { token: session.token, expiresAt: session.expiresAt, account: publicAccount(session.account) });
}

const clientOf = (data: Record<string, unknown>): 'web' | 'app' => (data.client === 'app' ? 'app' : 'web');
const deviceOf = (data: Record<string, unknown>): string => (isDeviceID(data.deviceId) ? data.deviceId : stop(400, 'bad_request', 'Malformed request.'));

type Handler = (ctx: Context, request: Request, data: Record<string, unknown>) => Promise<Response>;

/** POST only; then parse, run, and turn errors into responses (never a stack trace). */
const route = (handler: Handler) => async (ctx: Context | null, request: Request): Promise<Response> => {
  if (request.method !== 'POST') return error(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
  if (!ctx) return error(503, 'unavailable', 'This service isn’t set up on this server yet.');
  try {
    return await handler(ctx, request, await readBody(request));
  } catch (e) {
    if (e instanceof HttpError) return e.response;
    console.error('server error', e instanceof Error ? e.message : 'unknown');
    return error(500, 'server_error', 'Something went wrong. Try again.');
  }
};

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
/** Team plans: 5 or more seats; above this, talk to us. The limits live in shared/pricing.ts. */
export const TEAM_MIN = TEAM_MIN_SEATS, TEAM_MAX = TEAM_MAX_SEATS;

/** Team Price IDs already confirmed to match the schedule, per payments provider. */
const confirmedTeamPrices = new WeakMap<Payments, Set<string>>();

/** True once Stripe's copy of the Price charges exactly the schedule; never cached when it doesn't. */
async function teamPriceMatches(payments: Payments, priceId: string, cycle: Plan): Promise<boolean> {
  const confirmed = confirmedTeamPrices.get(payments) ?? new Set<string>();
  confirmedTeamPrices.set(payments, confirmed);
  if (confirmed.has(priceId)) return true;
  const price = await payments.price(priceId);
  const problems = price ? teamPriceProblems(price, cycle) : ['price not found'];
  if (problems.length) {
    console.error(`team ${cycle} price ${priceId} does not match the pricing schedule: ${problems.join('; ')}`);
    return false;
  }
  confirmed.add(priceId);
  return true;
}

export const handlers = {
  // MARK: Accounts (website and apps)

  signup: route(async (ctx, request, data) => {
    await limit(ctx, request, 'signup', 10);
    const client = clientOf(data);
    if (client === 'web') checkOrigin(ctx, request);
    return signedIn(ctx, unwrap(await ctx.accounts.signUp(data.name, data.email, data.password, client)), client);
  }),

  signin: route(async (ctx, request, data) => {
    await limit(ctx, request, 'signin', 20);
    // Also per email, so one account can't be guessed at from many addresses.
    await limit(ctx, request, 'signin-email', 10, `email:${normalizeEmail(data.email) ?? '-'}`);
    const client = clientOf(data);
    if (client === 'web') checkOrigin(ctx, request);
    return signedIn(ctx, unwrap(await ctx.accounts.signIn(data.email, data.password, client)), client);
  }),

  signout: route(async (ctx, request) => {
    const bearer = bearerToken(request);
    if (bearer) {
      await ctx.accounts.endSession(bearer);
      return json(200, { signedOut: true });
    }
    checkOrigin(ctx, request);
    await ctx.accounts.endSession(cookieToken(ctx, request));
    return json(200, { signedOut: true }, { 'Set-Cookie': clearCookie(ctx) });
  }),

  me: route(async (ctx, request) => json(200, { account: publicAccount(await anyAccount(ctx, request)) })),

  verifyEmail: route(async (ctx, request, data) => {
    await limit(ctx, request, 'code', 20);
    const account = await anyAccount(ctx, request);
    unwrap(await ctx.accounts.verify(account, data.code));
    return json(200, { account: publicAccount({ ...account, verified: true }) });
  }),

  resendCode: route(async (ctx, request) => {
    await limit(ctx, request, 'resend', 5);
    unwrap(await ctx.accounts.resendVerification(await anyAccount(ctx, request)));
    return json(200, { sent: true });
  }),

  requestReset: route(async (ctx, request, data) => {
    await limit(ctx, request, 'reset', 5);
    unwrap(await ctx.accounts.requestReset(data.email));
    return json(200, { sent: true });
  }),

  resetPassword: route(async (ctx, request, data) => {
    await limit(ctx, request, 'code', 20);
    unwrap(await ctx.accounts.reset(data.email, data.code, data.password));
    return json(200, { reset: true });
  }),

  rename: route(async (ctx, request, data) => {
    const account = await anyAccount(ctx, request);
    const name = cleanName(data.name) ?? stop(400, 'bad_name', 'Enter a name.');
    await ctx.store.setName(account.id, name);
    return json(200, { account: publicAccount({ ...account, name }) });
  }),

  // MARK: The website's account page

  licenses: route(async (ctx, request) => {
    const account = await webAccount(ctx, request);
    return json(200, { account: publicAccount(account), licenses: await ctx.licensing.licenses(account) });
  }),

  createTeamKey: route(async (ctx, request, data) => {
    await limit(ctx, request, 'team-key', 100);
    const account = await webAccount(ctx, request);
    const email = normalizeEmail(data.email) ?? stop(400, 'bad_email', 'Enter a valid email address.');
    return json(200, unwrap(await ctx.licensing.createTeamKey(account, data.teamId, email)));
  }),

  removeTeamKey: route(async (ctx, request, data) => {
    const account = await webAccount(ctx, request);
    unwrap(await ctx.licensing.removeTeamKey(account, data.licenseId));
    return json(200, { removed: true });
  }),

  revealKey: route(async (ctx, request, data) => {
    await limit(ctx, request, 'reveal', 60);
    const account = await webAccount(ctx, request);
    return json(200, { key: unwrap(await ctx.licensing.revealKey(account, data.licenseId)) });
  }),

  assign: route(async (ctx, request, data) => {
    const account = await webAccount(ctx, request);
    const email = normalizeEmail(data.email) ?? stop(400, 'bad_email', 'Enter a valid email address.');
    unwrap(await ctx.licensing.assign(account, data.licenseId, email));
    return json(200, { assigned: email });
  }),

  removeDevice: route(async (ctx, request, data) => {
    const account = await webAccount(ctx, request);
    unwrap(await ctx.licensing.removeDevice(account, data.licenseId, data.deviceId));
    return json(200, { removed: true });
  }),

  /** Stripe's billing portal (cancel, change card, invoices) for one of the account's keys. */
  portal: route(async (ctx, request, data) => {
    const account = await webAccount(ctx, request);
    if (!ctx.payments) return error(503, 'checkout_closed', 'Billing isn’t open yet.');
    const customer = unwrap(await ctx.licensing.customerFor(account, data.licenseId));
    return json(200, { url: await ctx.payments.portalUrl(customer, `${ctx.siteURL}/account.html`) });
  }),

  // MARK: Buying

  /** Starts a Stripe Checkout. The server picks the price and attaches the signed-in account. */
  checkout: route(async (ctx, request, data) => {
    await limit(ctx, request, 'checkout', 20);
    const account = await webAccount(ctx, request);
    if (!account.verified) return error(403, 'unverified', 'Verify your email address first.');
    // { plan: 'individual' | 'team', cycle, people } (older pages send { plan: 'monthly' | 'yearly' }).
    const team = data.plan === 'team';
    const cycle = PLANS.find((p) => p === (data.plan === 'individual' || team ? data.cycle : data.plan))
      ?? stop(400, 'bad_request', 'Choose monthly or yearly.');
    let people = 1;
    if (team) {
      if (!isValidTeamSeats(data.people)) return error(400, 'bad_request', `Team plans are for ${TEAM_MIN} to ${TEAM_MAX} seats.`);
      people = data.people;
    }
    // The server picks the price. A team's quantity is its total seat count; the Price's
    // graduated tiers charge each seat at its band's rate.
    const price = team ? ctx.teamPriceFor?.[cycle] : ctx.priceFor[cycle];
    if (!ctx.payments || !price) return error(503, 'checkout_closed', 'Checkout isn’t open yet.');
    if (team && !(await teamPriceMatches(ctx.payments, price, cycle))) return error(503, 'checkout_closed', 'Checkout isn’t open yet.');
    const { url } = await ctx.payments.createCheckout(price,
      `${ctx.siteURL}/purchase-success.html?session_id={CHECKOUT_SESSION_ID}`,
      `${ctx.siteURL}/purchase.html?plan=${team ? 'team' : 'individual'}&cycle=${cycle}`, account.id, account.email, people);
    return json(200, { url });
  }),

  /**
   * The success page's key pickup. The session ID only says which checkout to look up: the
   * server asks Stripe whether it was paid and whether it belongs to the signed-in account.
   */
  checkoutSession: route(async (ctx, request, data) => {
    await limit(ctx, request, 'pickup', 60);
    const account = await webAccount(ctx, request);
    if (typeof data.sessionId !== 'string' || !SESSION_ID.test(data.sessionId)) return error(400, 'bad_request', 'Malformed request.');
    if (!ctx.payments) return error(503, 'checkout_closed', 'Checkout isn’t open yet.');
    const checkout = await ctx.payments.checkout(data.sessionId);
    if (!checkout || checkout.accountId !== account.id) return error(404, 'not_found', 'No purchase was found for this account.');
    if (!checkout.complete || !checkout.paid) return json(202, { status: 'pending' });
    return json(200, { status: 'ready', ...unwrap(await ctx.licensing.keyForCheckout(checkout, account)) });
  }),

  /** Stripe's signed notifications: payments, renewals, cancellations. */
  stripeWebhook: async (ctx: Context | null, request: Request): Promise<Response> => {
    if (request.method !== 'POST') return error(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
    if (!ctx?.payments) return error(503, 'unavailable', 'Not set up.');
    const raw = await request.text();
    if (raw.length > 512 * 1024) return error(413, 'too_large', 'Request too large.');
    let event;
    try {
      event = await ctx.payments.parseWebhook(raw, request.headers.get('stripe-signature'));
    } catch {
      return error(400, 'bad_signature', 'Invalid signature.');
    }
    if (!(await ctx.store.firstDelivery(event.id, ctx.now()))) return json(200, { received: true, duplicate: true });
    try {
      if (event.type === 'checkout.completed') {
        const result = await ctx.licensing.fulfil(event.checkout);
        // Not paid yet (e.g. a delayed bank payment): Stripe sends async_payment_succeeded later.
        if (!result.ok && result.code !== 'not_paid') console.error('webhook fulfilment', result.code);
      } else if (event.type === 'subscription.changed') {
        await ctx.licensing.subscriptionChanged(event.subscription);
      }
    } catch (e) {
      // Forget it so Stripe's retry is handled.
      await ctx.store.forgetDelivery(event.id).catch(() => {});
      console.error('webhook error', e instanceof Error ? e.message : 'unknown');
      return error(500, 'server_error', 'Try again.');
    }
    return json(200, { received: true });
  },

  // MARK: The apps (bearer token)

  /** The free week, once per account and per computer. */
  trial: route(async (ctx, request, data) => {
    await limit(ctx, request, 'trial', 10);
    const account = await appAccount(ctx, request);
    return json(200, unwrap(await ctx.licensing.trial(deviceOf(data), account)));
  }),

  activate: route(async (ctx, request, data) => {
    await limit(ctx, request, 'license', 30);
    const account = await appAccount(ctx, request);
    const name = typeof data.deviceName === 'string' ? data.deviceName : 'Computer';
    return json(200, unwrap(await ctx.licensing.activate(data.key, deviceOf(data), name, account)));
  }),

  validate: route(async (ctx, request, data) => {
    await limit(ctx, request, 'license', 60);
    const account = await appAccount(ctx, request);
    return json(200, unwrap(await ctx.licensing.refresh(data.key, deviceOf(data), account)));
  }),

  deactivate: route(async (ctx, request, data) => {
    await limit(ctx, request, 'license', 30);
    const account = await appAccount(ctx, request);
    unwrap(await ctx.licensing.deactivate(data.key, deviceOf(data), account));
    return json(200, { deactivated: true });
  }),
};

export type HandlerName = keyof typeof handlers;

/** For any method but POST: refused before anything is loaded or looked up. */
export const methodNotAllowed = async (): Promise<Response> =>
  error(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
