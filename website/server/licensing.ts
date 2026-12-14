// The licensing rules. Nothing here trusts what a browser or app says about payment: a key is
// only made for a checkout the payment provider itself reports as complete and paid, for the
// account the server attached to that checkout, and its plan comes from the subscription's
// price, not from the request.
//
// Every key has an owner (the account that bought it) and an assigned email. Only a signed-in
// account whose verified email is the assigned one can use the key in the apps; the owner can
// change the assigned email on the website (to give the key to an employee).
import { randomUUID } from 'node:crypto';
import {
  decrypt, encrypt, generateLicenseKey, keyHash, parseLicenseKey, signToken,
  type KeyMaterial, type Plan, type TokenPayload,
} from './crypto.js';
import type { CheckoutInfo, SubscriptionInfo } from './payments.js';
import type { Account, Activation, License, Store } from './store.js';

export const TRIAL_SECONDS = 7 * 24 * 3600;
export const DEVICE_LIMIT = 2;
/** After a payment is due, the app keeps working this long while Stripe retries the card. */
export const GRACE_SECONDS = 3 * 24 * 3600;
/** A token is never good for longer than this, so a refund, cancellation or reassignment reaches the app. */
export const TOKEN_MAX_SECONDS = 14 * 24 * 3600;
/** How long after checkout the success page can show the key (it's always in the account, too). */
export const KEY_PICKUP_SECONDS = 7 * 24 * 3600;

const LIVE_STATUSES = new Set(['active', 'trialing', 'past_due']);

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Result<never> => ({ ok: false, status, code, message });

/** The app's hashed hardware ID: 64 hex digits. The raw hardware ID never leaves the machine. */
export const isDeviceID = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** One message for every key problem, so answers never reveal which keys exist. */
const BAD_KEY = fail(403, 'invalid_key', 'That license key isn’t valid. Check it and try again.');
const UNVERIFIED = fail(403, 'unverified', 'Verify your email address first. We sent you a code.');
export const EMAIL_MISMATCH = fail(403, 'email_mismatch',
  'This key belongs to a different email address. Contact support, or sign in on the Auvren website with the account '
  + 'that bought the key and change the key’s email to yours.');

export interface Issued { token: string; plan: TokenPayload['plan']; expiresAt: number }

/** A key as its owner or user sees it on the website. */
export interface LicenseView {
  id: string;
  plan: Plan;
  status: string;
  active: boolean;
  periodEnd: number;
  assignedEmail: string;
  /** Who has the account with the assigned email, if anyone has signed up with it yet. */
  assignee: { name: string; employeeID: string } | null;
  /** Team purchase: how many people are paid for and how many keys exist. */
  team: { seats: number; used: number } | null;
  /** Team key: the purchase it belongs to. */
  teamID: string | null;
  /** Past the team's paid size (it was made smaller): this key doesn't work until one is removed. */
  overTeamSize: boolean;
  /** Whether the signed-in account bought it (and can manage it). */
  owned: boolean;
  /** The last five characters, so keys can be told apart without showing them. */
  hint: string;
  devices: Activation[];
}

export class Licensing {
  constructor(
    private store: Store,
    private keys: KeyMaterial,
    /** Stripe price ID → plan. Only these prices make licenses. */
    private prices: Record<string, Plan>,
    private now: () => number = () => Math.floor(Date.now() / 1000),
    /** Team Price IDs (graduated, plus any legacy volume ones; quantity = seats) → billing period. */
    private teamPrices: Record<string, Plan> = {},
  ) {}

  /** The purchase a key follows: itself, or for a team key, the team's purchase. */
  private async root(license: License): Promise<License> {
    return license.teamID ? (await this.store.licenseByID(license.teamID)) ?? license : license;
  }

  /** For team keys: whether this key is past the number of people paid for. */
  private async overTeamSize(license: License, root: License): Promise<boolean> {
    if (root.seats == null) return false;
    const keys = await this.store.teamKeys(root.id);
    return keys.findIndex((k) => k.id === license.id) >= root.seats;
  }

  private issue(payload: Omit<TokenPayload, 'v' | 'iat'>): Issued {
    const token = signToken({ v: 1, iat: this.now(), ...payload }, this.keys.privateKey);
    return { token, plan: payload.plan, expiresAt: payload.exp };
  }

  private live(license: License): boolean {
    return LIVE_STATUSES.has(license.status) && license.periodEnd + GRACE_SECONDS > this.now();
  }

  // MARK: Trial

  /** One free week per account and per computer: whichever started first sets the end. */
  async trial(device: string, account: Account): Promise<Result<Issued>> {
    if (!account.verified) return UNVERIFIED;
    const started = await this.store.trialStart([`device:${device}`, `account:${account.id}`], this.now());
    const exp = started + TRIAL_SECONDS;
    if (exp <= this.now()) return fail(403, 'trial_ended', 'Your free trial has ended. Enter a license key to keep going.');
    return { ok: true, value: this.issue({ plan: 'trial', dev: device, exp }) };
  }

  // MARK: Purchase

  /**
   * Makes the license for a paid checkout, once: calling it again (from the webhook and from
   * the success page, in either order) returns the same license.
   */
  async fulfil(checkout: CheckoutInfo): Promise<Result<{ license: License; key: string }>> {
    if (!checkout.complete || !checkout.paid) return fail(409, 'not_paid', 'This checkout hasn’t been paid yet.');
    const team = !!checkout.priceId && Object.hasOwn(this.teamPrices, checkout.priceId);
    const plan = checkout.priceId ? (team ? this.teamPrices[checkout.priceId] : this.prices[checkout.priceId]) : undefined;
    if (!plan || !checkout.subscriptionId) return fail(409, 'unknown_price', 'This checkout isn’t for a Site Planning plan.');
    const existing = await this.store.licenseBySession(checkout.sessionId);
    if (existing) return { ok: true, value: { license: existing, key: decrypt(existing.keySealed, this.keys.encryptionKey) } };
    // The account was attached by the server when it created the checkout.
    const owner = checkout.accountId ? await this.store.accountByID(checkout.accountId) : null;
    if (!owner) return fail(409, 'no_account', 'This checkout isn’t linked to an account. Contact support.');

    const key = generateLicenseKey(plan);
    const license = await this.store.insertLicense({
      id: randomUUID(), keyHash: keyHash(key), keySealed: encrypt(key, this.keys.encryptionKey), plan,
      status: checkout.subscriptionStatus ?? 'active', periodEnd: checkout.periodEnd ?? this.now(),
      checkoutSession: checkout.sessionId, stripeCustomer: checkout.customerId, stripeSubscription: checkout.subscriptionId,
      email: checkout.email, ownerAccount: owner.id, assignedEmail: owner.email, createdAt: this.now(),
      seats: team ? Math.max(1, Math.trunc(checkout.quantity)) : null, teamID: null,
    });
    // If another request stored one first, this is that license and its key.
    return { ok: true, value: { license, key: decrypt(license.keySealed, this.keys.encryptionKey) } };
  }

  /** The key for the success page: only for the account that bought it, and only for a week. */
  async keyForCheckout(checkout: CheckoutInfo, account: Account): Promise<Result<{ key: string; plan: Plan }>> {
    if (checkout.accountId !== account.id) return fail(404, 'not_found', 'No purchase was found for this account.');
    if (this.now() - checkout.created > KEY_PICKUP_SECONDS) {
      return fail(410, 'expired', 'This purchase link has expired. Your key is on your account page.');
    }
    const result = await this.fulfil(checkout);
    if (!result.ok) return result;
    return { ok: true, value: { key: result.value.key, plan: result.value.license.plan } };
  }

  async subscriptionChanged(info: SubscriptionInfo): Promise<void> {
    const team = !!info.priceId && Object.hasOwn(this.teamPrices, info.priceId);
    const plan = info.priceId ? (team ? this.teamPrices[info.priceId] : this.prices[info.priceId]) ?? null : null;
    await this.store.updateSubscription(info.subscriptionId, info.status, info.periodEnd, plan, team ? info.quantity : null);
  }

  // MARK: Using a key in the apps

  private async license(key: unknown): Promise<License | null> {
    const parsed = parseLicenseKey(key);
    if (!parsed) return null;
    const license = await this.store.licenseByHash(keyHash(parsed.canonical));
    // The prefix must match the plan the key was sold as (an edited prefix hashes differently anyway).
    return license && license.plan === parsed.plan ? license : null;
  }

  /** The key, if this signed-in account may use it, with the purchase it follows. */
  private async usable(key: unknown, account: Account): Promise<Result<{ license: License; root: License }>> {
    const license = await this.license(key);
    if (!license) return BAD_KEY;
    if (!account.verified) return UNVERIFIED;
    if (license.assignedEmail !== account.email) return EMAIL_MISMATCH;
    const root = await this.root(license);
    if (await this.overTeamSize(license, root)) {
      return fail(403, 'over_team_size', 'Your team has more keys than people paid for. Ask the account owner to remove a key or add people in Billing.');
    }
    return { ok: true, value: { license, root } };
  }

  /** A token for the key; a team key's status and dates are its team's. */
  private licensedToken({ license, root }: { license: License; root: License }, device: string): Result<Issued> {
    if (!this.live(root)) return fail(403, 'subscription_inactive', 'This subscription isn’t active. Renew it to keep using the app.');
    const exp = Math.min(root.periodEnd + GRACE_SECONDS, this.now() + TOKEN_MAX_SECONDS);
    return { ok: true, value: this.issue({ plan: license.plan, dev: device, lic: license.id, exp }) };
  }

  /** Puts the key on this computer (up to the device limit) and returns its token. */
  async activate(key: unknown, device: string, deviceName: string, account: Account): Promise<Result<Issued>> {
    const usable = await this.usable(key, account);
    if (!usable.ok) return usable;
    const token = this.licensedToken(usable.value, device);
    if (!token.ok) return token;
    const name = deviceName.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80) || 'Computer';
    if (!(await this.store.activate(usable.value.license.id, device, name, this.now(), DEVICE_LIMIT))) {
      return fail(409, 'device_limit', `This key is already in use on ${DEVICE_LIMIT} computers. Remove one on your account page first.`);
    }
    return token;
  }

  /** A fresh token for a computer the key is already on: the app's periodic check. */
  async refresh(key: unknown, device: string, account: Account): Promise<Result<Issued>> {
    const usable = await this.usable(key, account);
    if (!usable.ok) return usable;
    if (!(await this.store.touch(usable.value.license.id, device, this.now()))) {
      return fail(403, 'not_activated', 'This computer was removed from the key. Enter the key again to use it here.');
    }
    return this.licensedToken(usable.value, device);
  }

  /** The app releasing its own place. */
  async deactivate(key: unknown, device: string, account: Account): Promise<Result<null>> {
    const usable = await this.usable(key, account);
    if (!usable.ok) return usable;
    await this.store.deactivate(usable.value.license.id, device);
    return { ok: true, value: null };
  }

  // MARK: The account page

  private async view(license: License, account: Account, people: Map<string, Account>): Promise<LicenseView> {
    const key = decrypt(license.keySealed, this.keys.encryptionKey);
    const person = people.get(license.assignedEmail);
    const root = await this.root(license);
    const team = license.seats != null ? { seats: license.seats, used: (await this.store.teamKeys(license.id)).length } : null;
    return {
      id: license.id, plan: license.plan, status: root.status, active: this.live(root), periodEnd: root.periodEnd,
      team, teamID: license.teamID, overTeamSize: await this.overTeamSize(license, root),
      assignedEmail: license.assignedEmail,
      assignee: person?.verified ? { name: person.name, employeeID: person.publicID } : null,
      owned: license.ownerAccount === account.id, hint: key.slice(-5),
      devices: license.ownerAccount === account.id ? await this.store.activations(license.id) : [],
    };
  }

  /** Keys the account bought, then keys assigned to its email by someone else. */
  async licenses(account: Account): Promise<LicenseView[]> {
    const owned = await this.store.licensesOwnedBy(account.id);
    const assigned = account.verified ? (await this.store.licensesAssignedTo(account.email)).filter((l) => l.ownerAccount !== account.id) : [];
    const all = [...owned, ...assigned];
    const people = new Map((await this.store.accountsByEmail([...new Set(all.map((l) => l.assignedEmail))])).map((a) => [a.email, a]));
    return Promise.all(all.map((l) => this.view(l, account, people)));
  }

  /** The full key: for the owner, or for the verified account it's assigned to. */
  async revealKey(account: Account, licenseID: unknown): Promise<Result<string>> {
    const license = typeof licenseID === 'string' ? await this.findVisible(account, licenseID) : null;
    if (!license) return fail(404, 'not_found', 'No such key on this account.');
    return { ok: true, value: decrypt(license.keySealed, this.keys.encryptionKey) };
  }

  private async findVisible(account: Account, licenseID: string): Promise<License | null> {
    const owned = await this.store.licenseOwned(licenseID, account.id);
    if (owned) return owned;
    if (!account.verified) return null;
    return (await this.store.licensesAssignedTo(account.email)).find((l) => l.id === licenseID) ?? null;
  }

  /** The owner gives the key to someone (or back to themselves). Its computers are signed out of it. */
  async assign(account: Account, licenseID: unknown, email: string): Promise<Result<null>> {
    if (!account.verified) return UNVERIFIED;
    if (typeof licenseID !== 'string' || !(await this.store.assign(licenseID, account.id, email))) {
      return fail(404, 'not_found', 'No such key on this account.');
    }
    return { ok: true, value: null };
  }

  async removeDevice(account: Account, licenseID: unknown, device: unknown): Promise<Result<null>> {
    const license = typeof licenseID === 'string' ? await this.store.licenseOwned(licenseID, account.id) : null;
    if (!license || !isDeviceID(device)) return fail(404, 'not_found', 'No such key on this account.');
    await this.store.deactivate(license.id, device);
    return { ok: true, value: null };
  }

  /** The Stripe customer behind one of the account's own keys, for the billing portal. */
  async customerFor(account: Account, licenseID: unknown): Promise<Result<string>> {
    const license = typeof licenseID === 'string' ? await this.store.licenseOwned(licenseID, account.id) : null;
    const root = license && await this.root(license);
    if (!root?.stripeCustomer) return fail(404, 'not_found', 'No such key on this account.');
    return { ok: true, value: root.stripeCustomer };
  }

  // MARK: Team keys

  /** The owner makes a key for an employee, up to the number of people the team paid for. */
  async createTeamKey(account: Account, teamID: unknown, email: string): Promise<Result<{ id: string }>> {
    if (!account.verified) return UNVERIFIED;
    const team = typeof teamID === 'string' ? await this.store.licenseOwned(teamID, account.id) : null;
    if (!team || team.seats == null) return fail(404, 'not_found', 'No such team plan on this account.');
    const key = generateLicenseKey(team.plan);
    const id = randomUUID();
    const created = await this.store.insertTeamKey({
      id, keyHash: keyHash(key), keySealed: encrypt(key, this.keys.encryptionKey), plan: team.plan, status: team.status,
      periodEnd: team.periodEnd, checkoutSession: `${team.checkoutSession}:${id}`, stripeCustomer: null, stripeSubscription: null,
      email: null, ownerAccount: account.id, assignedEmail: email, createdAt: this.now(), seats: null, teamID: team.id,
    }, team);
    if (!created) return fail(409, 'team_full', `All ${team.seats} keys are in use. Add people in Billing to make more.`);
    return { ok: true, value: { id } };
  }

  /** The owner removes an employee's key (the purchase's own key stays). Its computers are signed out. */
  async removeTeamKey(account: Account, licenseID: unknown): Promise<Result<null>> {
    if (typeof licenseID !== 'string' || !(await this.store.deleteTeamKey(licenseID, account.id))) {
      return fail(404, 'not_found', 'No such key on this account.');
    }
    return { ok: true, value: null };
  }
}
