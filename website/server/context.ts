// Builds the server from environment variables, once per instance. Anything missing means the
// endpoints answer 503: the server fails closed rather than running without its keys.
//
//   LICENSE_SIGNING_KEY     Ed25519 private key, PKCS#8 (base64 DER or PEM). Server only.
//   LICENSE_ENCRYPTION_KEY  32 random bytes, base64. Encrypts stored keys.
//   IP_HASH_SALT            Random text. Rate-limit buckets store salted IP hashes, not IPs.
//   DATABASE_URL            Postgres connection string (e.g. Neon or Vercel Postgres).
//   SITE_URL                https://… with no trailing slash.
//   RESEND_API_KEY, MAIL_FROM
//                           Sends verification and reset codes (Resend). Without them sign-up answers
//                           503 in production; in local development codes are printed to the console.
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY,
//   STRIPE_PRICE_TEAM_MONTHLY, STRIPE_PRICE_TEAM_YEARLY (per person, volume tiers 5–10 / 11–29 / 30+)
//                           Optional until Stripe is set up; purchases answer 503 without them.
import { loadKeyMaterial, type Plan } from './crypto.js';
import { Accounts, ResendMailer, type Mailer } from './accounts.js';
import { Licensing } from './licensing.js';
import { StripePayments } from './payments.js';
import { Store, type Query } from './store.js';
import type { Context } from './handlers.js';

type Env = Record<string, string | undefined>;

export async function createContext(env: Env, query: Query, devMailer: Mailer | null = null): Promise<Context | null> {
  const signing = env.LICENSE_SIGNING_KEY, sealing = env.LICENSE_ENCRYPTION_KEY, salt = env.IP_HASH_SALT;
  const siteURL = env.SITE_URL?.replace(/\/+$/, '');
  if (!signing || !sealing || !salt || salt.length < 16 || !siteURL) {
    console.error('licensing not configured: missing LICENSE_SIGNING_KEY, LICENSE_ENCRYPTION_KEY, IP_HASH_SALT or SITE_URL');
    return null;
  }
  const keys = loadKeyMaterial(signing, sealing);
  const store = new Store(query);
  await store.migrate();

  const priceFor: Partial<Record<Plan, string>> = {};
  if (env.STRIPE_PRICE_MONTHLY) priceFor.monthly = env.STRIPE_PRICE_MONTHLY;
  if (env.STRIPE_PRICE_YEARLY) priceFor.yearly = env.STRIPE_PRICE_YEARLY;
  const prices = Object.fromEntries(Object.entries(priceFor).map(([plan, price]) => [price, plan as Plan]));
  // Team plans: one per-person price per billing period, with the 5–10 / 11–29 / 30+ volume tiers set in Stripe.
  const teamPrices: Record<string, Plan> = {};
  if (env.STRIPE_PRICE_TEAM_MONTHLY) teamPrices[env.STRIPE_PRICE_TEAM_MONTHLY] = 'monthly';
  if (env.STRIPE_PRICE_TEAM_YEARLY) teamPrices[env.STRIPE_PRICE_TEAM_YEARLY] = 'yearly';
  const payments = env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET
    ? new StripePayments(env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET) : null;

  const mailer = env.RESEND_API_KEY && env.MAIL_FROM ? new ResendMailer(env.RESEND_API_KEY, env.MAIL_FROM) : devMailer;

  const now = () => Math.floor(Date.now() / 1000);
  return {
    licensing: new Licensing(store, keys, prices, now, teamPrices), accounts: new Accounts(store, mailer, now),
    store, payments, priceFor, teamPriceFor: { monthly: env.STRIPE_PRICE_TEAM_MONTHLY, yearly: env.STRIPE_PRICE_TEAM_YEARLY },
    siteURL, ipSalt: salt, now,
  };
}

let shared: Promise<Context | null> | null = null;

/** The context for this server instance, connecting to Postgres on first use. */
export function context(): Promise<Context | null> {
  shared ??= (async () => {
    const url = process.env.DATABASE_URL;
    let query: Query;
    let devMailer: Mailer | null = null;
    if (url) {
      const { default: postgres } = await import('postgres');
      const sql = postgres(url, { max: 3, idle_timeout: 20, prepare: false });
      query = (text, params = []) => sql.unsafe(text, params as never[]) as unknown as Promise<Record<string, unknown>[]>;
    } else if (process.env.NODE_ENV !== 'production' && process.env.VERCEL_ENV !== 'production' && process.env.VERCEL_ENV !== 'preview') {
      // Local development only: an in-memory Postgres that forgets everything on restart.
      const { PGlite } = await import('@electric-sql/pglite');
      const db = new PGlite();
      query = async (text, params = []) => (await db.query(text, params)).rows as Record<string, unknown>[];
      devMailer = { send: async (to, subject, text) => console.log(`\n[dev mail] to ${to}: ${subject}\n${text}\n`) };
    } else {
      console.error('licensing not configured: DATABASE_URL is missing');
      return null;
    }
    return createContext(process.env, query, devMailer);
  })().catch((e) => {
    console.error('licensing failed to start', e instanceof Error ? e.message : 'unknown');
    shared = null;
    return null;
  });
  return shared;
}
