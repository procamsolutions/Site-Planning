// The account, purchase and purchase-success pages.
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Logo } from '../components/Logo';
import { DownloadCards } from '../components/Download';
import { siteConfig } from '../config';
import {
  formatCents, maxYearlySavingsPercent, teamTotalCents, yearlySavingsPercent, TEAM_MAX_SEATS as TEAM_MAX, TEAM_MIN_SEATS as TEAM_MIN, type Cycle,
} from '../../shared/pricing';
import { api, ApiError, currentAccount, formatDate, message, type AccountInfo, type LicenseInfo } from './api';
import { AuthForms, VerifyEmail } from './AuthForms';

const money = (n: number) => `$${n.toFixed(2)}`;
const planName = (plan: 'monthly' | 'yearly') => (plan === 'monthly' ? 'Monthly' : 'Yearly');

function Shell({ title, children, account, onSignOut, hero }: {
  title: string; children: ReactNode; account?: AccountInfo | null; onSignOut?: () => void;
  /** Replaces the plain page title with a centred header (the pricing page). */
  hero?: ReactNode;
}) {
  return (
    <>
      <header className="portal-header">
        <div className="container portal-header__row">
          <a href="/" aria-label="Auvren home"><Logo /></a>
          <nav className="portal-header__nav" aria-label="Account">
            <a href="/download.html">Download</a>
            <a href="/pricing.html">Pricing</a>
            <a href="/account.html">Account</a>
            {account && onSignOut && <button className="link-btn" onClick={onSignOut}>Sign out</button>}
          </nav>
        </div>
      </header>
      <main id="main" className="portal">
        <div className="container portal__inner">
          {hero ?? <h1 className="h2">{title}</h1>}
          {children}
        </div>
      </main>
    </>
  );
}

/** Loads the session; shows sign-in / verification until there's a verified account. */
function useAccount() {
  const [account, setAccount] = useState<AccountInfo | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    currentAccount().then(setAccount, (e) => { setError(message(e)); setAccount(null); });
  }, []);
  const signOut = useCallback(async () => {
    await api('auth/signout').catch(() => {});
    setAccount(null);
  }, []);
  return { account, setAccount, error, signOut };
}

function Gate({ account, setAccount, intro, children, compact = false }: {
  account: AccountInfo | null | undefined; setAccount: (a: AccountInfo) => void; intro?: ReactNode; children: (a: AccountInfo) => ReactNode;
  /** Inside a narrow column: the form alone, without the brand panel. */
  compact?: boolean;
}) {
  const Wrap = compact ? ({ children: c }: { children: ReactNode }) => <>{c}</> : AuthSplit;
  if (account === undefined) return <p className="muted">Loading…</p>;
  if (!account) return <Wrap>{intro}<AuthForms onAccount={setAccount} /></Wrap>;
  if (!account.verified) return <Wrap><VerifyEmail account={account} onVerified={setAccount} /></Wrap>;
  return <>{children(account)}</>;
}

/** Signed-out pages: a brand panel beside the form, like the apps' welcome screen. */
function AuthSplit({ children }: { children: ReactNode }) {
  return (
    <div className="auth-split">
      <aside className="auth-split__brand" aria-hidden="true">
        <p className="eyebrow">Auvren Site Planning</p>
        <p className="auth-split__title">Your installation, before the first cable.</p>
        <ul>
          <li>Camera coverage and DORI ranges</li>
          <li>Cable routes and equipment documentation</li>
          <li>3D walk-through from any floor plan</li>
          <li>One account for every installer on your team</li>
        </ul>
        <p className="muted">7 days free · then {money(siteConfig.pricing.monthly)}/month or {money(siteConfig.pricing.yearly)}/year</p>
      </aside>
      <div className="auth-split__form">{children}</div>
    </div>
  );
}

function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn btn--ghost btn--sm" onClick={() => {
      void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); });
    }}>{done ? 'Copied' : label}</button>
  );
}

// MARK: Account

export function AccountPage() {
  const { account, setAccount, error, signOut } = useAccount();
  return (
    <Shell title="Your account" account={account} onSignOut={signOut}>
      {error && <p className="form-result form-result--error" role="alert">{error}</p>}
      <Gate account={account} setAccount={setAccount}
        intro={<p className="auth__intro">Sign in to manage your license keys, or create an account to start your free week.</p>}>
        {(a) => <Dashboard account={a} onAccount={setAccount} />}
      </Gate>
    </Shell>
  );
}

function Dashboard({ account, onAccount }: { account: AccountInfo; onAccount: (a: AccountInfo) => void }) {
  const [licenses, setLicenses] = useState<LicenseInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setLicenses((await api<{ licenses: LicenseInfo[] }>('account/licenses')).data.licenses);
    } catch (e) {
      setError(message(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const owned = licenses?.filter((l) => l.owned) ?? [];
  const individual = owned.filter((l) => !l.team && !l.teamID);
  const teams = owned.filter((l) => l.team);
  const assigned = licenses?.filter((l) => !l.owned) ?? [];

  return (
    <div className="portal-stack">
      <Profile account={account} onAccount={onAccount} />
      <section className="portal-card" aria-labelledby="keys-title">
        <div className="portal-card__head">
          <h2 id="keys-title" className="portal-card__title">License keys you bought</h2>
          <a className="btn btn--primary btn--sm" href="/purchase.html">Buy a key</a>
        </div>
        <p className="fineprint">
          Each key is for one person, on up to 2 computers. To give a key to an employee, change its email to theirs; they
          sign in to the app with that email and enter the key. The app checks the email, so a key only works for the person
          it’s assigned to.
        </p>
        {error && <p className="form-result form-result--error" role="alert">{error}</p>}
        {licenses === null && !error && <p className="muted">Loading…</p>}
        {licenses && !owned.length && <p className="muted">You haven’t bought a key yet. The app’s free week doesn’t need one.</p>}
        {individual.map((l) => <LicenseCard key={l.id} license={l} onChange={load} />)}
      </section>
      {teams.map((team) => (
        <TeamCard key={team.id} team={team} keys={owned.filter((l) => l.id === team.id || l.teamID === team.id)} onChange={load} />
      ))}
      {assigned.length > 0 && (
        <section className="portal-card" aria-labelledby="assigned-title">
          <h2 id="assigned-title" className="portal-card__title">Keys assigned to you</h2>
          <p className="fineprint">Someone else bought these for {account.email}. Only they can change them.</p>
          {assigned.map((l) => <LicenseCard key={l.id} license={l} onChange={load} />)}
        </section>
      )}
    </div>
  );
}

function Profile({ account, onAccount }: { account: AccountInfo; onAccount: (a: AccountInfo) => void }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      onAccount((await api<{ account: AccountInfo }>('auth/rename', { name: new FormData(e.currentTarget).get('name') })).data.account);
      setEditing(false);
    } catch (err) {
      setError(message(err));
    }
  };
  return (
    <section className="portal-card" aria-labelledby="profile-title">
      <h2 id="profile-title" className="portal-card__title">Profile</h2>
      <dl className="portal-facts">
        <div><dt>Name</dt><dd>{editing ? (
          <form className="inline-form" onSubmit={save}>
            <label htmlFor={id} className="visually-hidden">Name</label>
            <input id={id} name="name" defaultValue={account.name} maxLength={80} required />
            <button className="btn btn--primary btn--sm" type="submit">Save</button>
            <button className="btn btn--ghost btn--sm" type="button" onClick={() => setEditing(false)}>Cancel</button>
          </form>
        ) : (<>{account.name} <button className="link-btn" onClick={() => setEditing(true)}>Change</button></>)}</dd></div>
        <div><dt>Email</dt><dd>{account.email}</dd></div>
        <div>
          <dt>Employee ID</dt>
          <dd><code className="mono">{account.employeeID}</code> <Copy text={account.employeeID} /></dd>
        </div>
      </dl>
      <p className="fineprint">Your employee ID appears in each project’s history next to the changes you make in the app.</p>
      {error && <p className="form-result form-result--error" role="alert">{error}</p>}
    </section>
  );
}

/** A team plan: its size, a form to make keys for employees, and each key. */
function TeamCard({ team, keys, onChange }: { team: LicenseInfo; keys: LicenseInfo[]; onChange: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const seats = team.team!;
  const full = seats.used >= seats.seats;
  const create = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const email = String(new FormData(form).get('email'));
    setBusy(true);
    setError(null);
    void api('account/create-key', { teamId: team.id, email })
      .then(async () => { form.reset(); await onChange(); })
      .catch((err) => setError(message(err)))
      .finally(() => setBusy(false));
  };
  return (
    <section className="portal-card team-card" aria-labelledby={`${id}-title`}>
      <div className="portal-card__head">
        <div>
          <h2 id={`${id}-title`} className="portal-card__title">Team plan · {planName(team.plan)}</h2>
          <p className="team-card__seats">
            <b>{seats.used}</b> of <b>{seats.seats}</b> keys in use
            <span className="team-card__bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (seats.used / seats.seats) * 100)}%` }} /></span>
          </p>
        </div>
        <button className="btn btn--ghost btn--sm" disabled={busy}
          onClick={() => { setBusy(true); void api<{ url: string }>('account/portal', { licenseId: team.id }).then((r) => { window.location.href = r.data.url; }, (err) => { setError(message(err)); setBusy(false); }); }}>
          Billing · add people
        </button>
      </div>
      <form className="inline-form team-card__create" onSubmit={create}>
        <label htmlFor={id}>Make a key for an employee</label>
        <input id={id} name="email" type="email" required placeholder="employee@company.com" disabled={full} />
        <button className="btn btn--primary btn--sm" type="submit" disabled={busy || full}>Create key</button>
        <p className="fineprint">
          {full ? 'Every key is in use. Add people in Billing, or remove a key below.'
            : 'They sign in to the app with this email and enter the key. You can move it to someone else later.'}
        </p>
      </form>
      {error && <p className="form-result form-result--error" role="alert">{error}</p>}
      {keys.map((l) => <LicenseCard key={l.id} license={l} onChange={onChange} removable={l.id !== team.id} />)}
    </section>
  );
}

function LicenseCard({ license, onChange, removable = false }: { license: LicenseInfo; onChange: () => Promise<void>; removable?: boolean }) {
  const [key, setKey] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };

  const assign = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get('email'));
    void act(async () => {
      await api('account/assign', { licenseId: license.id, email });
      setAssigning(false);
      await onChange();
    });
  };

  return (
    <article className="license">
      <header className="license__head">
        <div>
          <p className="license__plan">{license.team || license.teamID ? 'Team key' : `${planName(license.plan)} key`} <span className="mono muted">…{license.hint}</span></p>
          {license.overTeamSize && <p className="form-result form-result--error">Switched off: the team has more keys than people paid for. Remove a key or add people in Billing.</p>}
          <span className={`status ${license.active ? 'status--current' : 'status--planned'}`}>
            {license.active ? 'Active' : license.status === 'canceled' ? 'Cancelled' : 'Not active'}
          </span>{' '}
          <span className="muted">{license.active ? `Paid through ${formatDate(license.periodEnd)}` : `Ended ${formatDate(license.periodEnd)}`}</span>
        </div>
        <div className="license__actions">
          {key ? <><code className="mono license__key">{key}</code><Copy text={key} /></> : (
            <button className="btn btn--ghost btn--sm" disabled={busy}
              onClick={() => act(async () => setKey((await api<{ key: string }>('account/reveal', { licenseId: license.id })).data.key))}>
              Show key
            </button>
          )}
          {license.owned && !license.team && !license.teamID && (
            <button className="btn btn--ghost btn--sm" disabled={busy}
              onClick={() => act(async () => { window.location.href = (await api<{ url: string }>('account/portal', { licenseId: license.id })).data.url; })}>
              Billing
            </button>
          )}
          {removable && (
            <button className="btn btn--ghost btn--sm" disabled={busy}
              onClick={() => { if (window.confirm('Remove this key? It stops working on its computers, and its place is freed.')) void act(async () => { await api('account/remove-key', { licenseId: license.id }); await onChange(); }); }}>
              Remove key
            </button>
          )}
        </div>
      </header>

      <dl className="portal-facts">
        <div>
          <dt>Assigned to</dt>
          <dd>
            {license.assignedEmail}
            {license.assignee
              ? <> · {license.assignee.name} <code className="mono">{license.assignee.employeeID}</code></>
              : <span className="muted"> · no account with this email yet</span>}
            {license.owned && !assigning && <> <button className="link-btn" onClick={() => setAssigning(true)}>Change email</button></>}
          </dd>
        </div>
      </dl>
      {assigning && (
        <form className="inline-form" onSubmit={assign}>
          <label htmlFor={id}>Employee’s email</label>
          <input id={id} name="email" type="email" required defaultValue={license.assignedEmail} />
          <button className="btn btn--primary btn--sm" type="submit" disabled={busy}>Assign</button>
          <button className="btn btn--ghost btn--sm" type="button" onClick={() => setAssigning(false)}>Cancel</button>
          <p className="fineprint">The key stops working on the computers it’s on now; the new person enters it in their app.</p>
        </form>
      )}

      {license.owned && (
        <div className="license__devices">
          <p className="license__label">Computers ({license.devices.length} of 2)</p>
          {!license.devices.length && <p className="muted">Not activated on any computer yet.</p>}
          <ul>
            {license.devices.map((d) => (
              <li key={d.device}>
                <span>{d.deviceName}</span>
                <span className="muted">last checked {formatDate(d.lastSeen)}</span>
                <button className="link-btn" disabled={busy}
                  onClick={() => act(async () => { await api('account/remove-device', { licenseId: license.id, deviceId: d.device }); await onChange(); })}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="form-result form-result--error" role="alert">{error}</p>}
    </article>
  );
}

// MARK: Purchase

export function PurchasePage() {
  const { account, setAccount, signOut } = useAccount();
  const { plans } = siteConfig.pricing;
  const params = new URLSearchParams(window.location.search);
  // ?plan=team&cycle=yearly from the pricing page; ?plan=monthly|yearly from older links.
  const legacy = params.get('plan') === 'monthly' || params.get('plan') === 'yearly' ? params.get('plan') : null;
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>(() => ((legacy ?? params.get('cycle')) === 'yearly' ? 'yearly' : 'monthly'));
  // The number of people decides the plan: 1 is Individual, 2–10 Team, 11–29 Business, 30+ Enterprise.
  const [people, setPeople] = useState(() => PLAN_START[plans.find((p) => p.id === params.get('plan'))?.id ?? 'individual'] ?? 1);
  // What's in the box while someone is typing, so "1" on the way to "15" isn't corrected mid-word.
  const [draft, setDraft] = useState<string | null>(null);
  const planID = planForPeople(people);
  const plan = plans.find((p) => p.id === planID)!;
  // Team plans are billed for 5 to 500 seats.
  const seats = planID === 'individual' ? 1 : Math.min(TEAM_MAX, Math.max(TEAM_MIN, people));
  const choosePlan = (id: string) => {
    setPeople(PLAN_START[id] ?? 1);
    setDraft(null);
  };
  const typePeople = (value: string) => {
    setDraft(value);
    const n = Number.parseInt(value, 10);
    if (Number.isFinite(n) && n >= 1) setPeople(Math.min(n, 100000));
  };
  const step = (by: 1 | -1) => {
    setDraft(null);
    // Below 5 there's no team plan: step between Individual (1) and the smallest team (5).
    const next = seats + by;
    setPeople(next < TEAM_MIN ? (by < 0 ? 1 : TEAM_MIN) : Math.min(TEAM_MAX, next));
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const team = planID !== 'individual';
  // Totals come from the shared schedule, in cents: the same numbers the server's Stripe Price charges.
  const totalFor = (c: Cycle) => (team ? teamTotalCents(seats, c) : plan.cents[c]);
  const total = totalFor(cycle);
  const savingPercent = yearlySavingsPercent(totalFor('monthly'), totalFor('yearly'));

  const checkout = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = team ? { plan: 'team', cycle, people: seats } : { plan: 'individual', cycle };
      window.location.href = (await api<{ url: string }>('checkout', body)).data.url;
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'checkout_closed'
        ? 'Checkout isn’t open yet. Your account is ready, and the app’s free week works now.'
        : message(e));
      setBusy(false);
    }
  };

  return (
    <Shell title="Buy license keys" account={account} onSignOut={signOut}>
      <div className="purchase">
        <section className="portal-card" aria-labelledby="plan-title">
          <h2 id="plan-title" className="portal-card__title">Your plan</h2>
          <div className="cycle-switch" role="radiogroup" aria-label="Billing period">
            {(['monthly', 'yearly'] as const).map((c) => (
              <button key={c} role="radio" aria-checked={cycle === c} className={cycle === c ? 'is-on' : undefined} onClick={() => setCycle(c)}>
                {c === 'monthly' ? 'Monthly' : 'Yearly'}
                {c === 'yearly' && <span className="cycle-switch__save">Save {savingPercent}%</span>}
              </button>
            ))}
          </div>
          <fieldset className="plan-choice plan-choice--four">
            <legend className="visually-hidden">Plan</legend>
            {plans.map((p) => (
              <label key={p.id} className={`plan-option${planID === p.id ? ' is-on' : ''}`}>
                <input type="radio" name="plan" value={p.id} checked={planID === p.id} onChange={() => choosePlan(p.id)} />
                <span className="plan-option__name">{p.name} · {p.people}</span>
                <span className="plan-option__price num">{formatCents(p.cents[cycle])}
                  <small>{p.tier === null ? '' : '/person'}/{cycle === 'monthly' ? 'mo' : 'yr'}</small></span>
              </label>
            ))}
          </fieldset>
          <div className="people-picker">
            <label htmlFor="people">Number of people</label>
            <div className="people-picker__row">
              <button type="button" className="btn btn--ghost btn--sm" aria-label="Fewer people" disabled={seats <= 1}
                onClick={() => step(-1)}>−</button>
              <input id="people" type="number" inputMode="numeric" min={1} max={TEAM_MAX} value={draft ?? String(seats)}
                onChange={(e) => typePeople(e.target.value)}
                onBlur={() => { setDraft(null); setPeople(seats); }} />
              <button type="button" className="btn btn--ghost btn--sm" aria-label="More people" disabled={seats >= TEAM_MAX}
                onClick={() => step(1)}>+</button>
              <span className="muted">{plan.name} plan</span>
            </div>
            {people > 1 && people < TEAM_MIN && (
              <p className="people-picker__note">Team plans start at {TEAM_MIN} people, so this is priced for {TEAM_MIN}.</p>
            )}
            {people > TEAM_MAX && (
              <p className="people-picker__note">Priced for {TEAM_MAX}. For more than {TEAM_MAX} people, talk to us.</p>
            )}
          </div>
          <p className="purchase-total num">
            <span>Total</span>
            <b>{formatCents(total)}</b> / {cycle === 'monthly' ? 'month' : 'year'}
          </p>
          <ul className="plan-card__features purchase-features">{plan.features.map((f) => <li key={f}>{f}</li>)}</ul>
          <p className="fineprint">
            {team
              ? `You get ${seats} keys. Create one for each employee on your account page and assign it to their email; each works on up to 2 computers.`
              : 'Your key appears on the next page and in your account as soon as the payment goes through. It works on up to 2 computers.'}
            {' '}Cancel any time in Billing; keys keep working until the end of the period you paid for. <a href="/pricing.html">Compare plans</a>
          </p>
        </section>
        <section className="portal-card" aria-labelledby="buyer-title">
          <h2 id="buyer-title" className="portal-card__title">{account?.verified ? 'Checkout' : 'Your account'}</h2>
          <Gate account={account} setAccount={setAccount} compact
            intro={<p className="auth__intro">Keys belong to an account, so you can manage them and give them to employees. Sign in or create one to continue.</p>}>
            {(a) => (
              <>
                <p>Buying as <strong>{a.name}</strong> ({a.email}).</p>
                {error && <p className="form-result form-result--error" role="alert">{error}</p>}
                <button className="btn btn--primary btn--block btn--lg" onClick={checkout} disabled={busy}>
                  {busy ? 'Opening checkout…' : `Continue to secure checkout · ${formatCents(total)}`}
                </button>
                <p className="fineprint">Payment is handled by Stripe. Auvren never sees your card details.</p>
              </>
            )}
          </Gate>
        </section>
      </div>
    </Shell>
  );
}

/** People allowed on each team plan. */
/** Where the people box starts when a plan is picked. */
const PLAN_START: Record<string, number> = { individual: 1, team: 5, business: 11, enterprise: 30 };

/** The plan a number of people falls in. 2–4 people are a Team billed for 5. */
function planForPeople(n: number): 'individual' | 'team' | 'business' | 'enterprise' {
  if (n <= 1) return 'individual';
  if (n <= 10) return 'team';
  if (n <= 29) return 'business';
  return 'enterprise';
}

// MARK: Purchase success

export function SuccessPage() {
  const { account, setAccount, signOut } = useAccount();
  // Read once, then take it out of the address bar so it isn't left in history or shared by accident.
  const [sessionId] = useState(() => new URLSearchParams(window.location.search).get('session_id'));
  useEffect(() => {
    if (sessionId) window.history.replaceState(null, '', window.location.pathname);
  }, [sessionId]);

  return (
    <Shell title="Thank you" account={account} onSignOut={signOut}>
      {!sessionId ? (
        <p>This page shows your key after checkout. Your keys are always on <a href="/account.html">your account page</a>.</p>
      ) : (
        <Gate account={account} setAccount={setAccount}
          intro={<p className="auth__intro">Sign in with the account you bought with to see your key.</p>}>
          {() => <KeyPickup sessionId={sessionId} />}
        </Gate>
      )}
    </Shell>
  );
}

function KeyPickup({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<{ key?: string; plan?: 'monthly' | 'yearly'; error?: string; waiting?: boolean }>({ waiting: true });
  useEffect(() => {
    let cancelled = false;
    let tries = 0;
    const poll = async () => {
      try {
        const { status, data } = await api<{ status: string; key?: string; plan?: 'monthly' | 'yearly' }>('checkout-session', { sessionId });
        if (cancelled) return;
        if (status === 200 && data.key) setState({ key: data.key, plan: data.plan });
        else if (++tries < 30) setTimeout(poll, 2000);
        else setState({ error: 'Your payment is still being confirmed. Your key will appear on your account page when it is.' });
      } catch (e) {
        if (!cancelled) setState({ error: message(e) });
      }
    };
    void poll();
    return () => { cancelled = true; };
  }, [sessionId]);

  if (state.error) return <div className="portal-card"><p className="form-result form-result--error" role="alert">{state.error}</p><a href="/account.html">Go to your account</a></div>;
  if (!state.key) return <div className="portal-card"><p role="status">Confirming your payment…</p></div>;
  return (
    <div className="portal-card">
      <p>Your {planName(state.plan!).toLowerCase()} license key:</p>
      <p className="key-box"><code className="mono">{state.key}</code> <Copy text={state.key} /></p>
      <ol className="steps">
        <li><a href="/download.html">Download the app</a> for macOS or Windows.</li>
        <li>Sign in to the app with this account’s email.</li>
        <li>Choose <strong>Enter License Key</strong> and paste the key.</li>
      </ol>
      <p className="fineprint">
        The key is also on <a href="/account.html">your account page</a>, where you can give it to an employee by changing its
        email. Keep it private: it works only for the email it’s assigned to, on up to 2 computers.
      </p>
    </div>
  );
}

// MARK: Download

export function DownloadPage() {
  const { account, signOut } = useAccount();
  return (
    <Shell title="Download Site Planning" account={account} onSignOut={signOut}>
      <p className="lede">Free for 7 days on macOS and Windows. No key and no card needed to start.</p>
      <DownloadCards />
      <section className="portal-card download-steps" aria-labelledby="steps-title">
        <h2 id="steps-title" className="portal-card__title">Getting started</h2>
        <ol className="steps steps--big">
          <li><b>Install the app.</b> Open the downloaded file and drag the app to Applications (Mac), or run the installer (Windows).</li>
          <li><b>Create your account</b> in the app, or <a href="/account.html">here on the website</a>, and enter the code we email you.</li>
          <li><b>Start your free week.</b> One week per person and per computer; you need an internet connection to start it.</li>
          <li><b>Keep going with a key.</b> <a href="/purchase.html">Buy a monthly or yearly key</a>, then choose Enter License Key in the app.</li>
        </ol>
        <p className="fineprint">
          Buying for a team? Buy a key per person, then give each one to an employee by changing its email on
          {' '}<a href="/account.html">your account page</a>. Each key works for one person on up to 2 computers.
        </p>
      </section>
    </Shell>
  );
}

// MARK: Pricing

export function PricingPage() {
  const { account, signOut } = useAccount();
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const { plans, features } = siteConfig.pricing;
  const hero = (
    <header className="pricing-hero">
      <p className="eyebrow">Pricing</p>
      <h1 className="pricing-hero__title">Simple pricing that grows with your team</h1>
      <p className="lede">One price per person, and the bigger the team, the less each person costs. Try it free for 7 days first.</p>
      <div className="cycle-switch" role="radiogroup" aria-label="Billing period">
        {(['monthly', 'yearly'] as const).map((c) => (
          <button key={c} role="radio" aria-checked={cycle === c} className={cycle === c ? 'is-on' : undefined} onClick={() => setCycle(c)}>
            {c === 'monthly' ? 'Monthly' : 'Yearly'}
            {c === 'yearly' && <span className="cycle-switch__save">Save up to {maxYearlySavingsPercent()}%</span>}
          </button>
        ))}
      </div>
    </header>
  );
  return (
    <Shell title="Pricing" account={account} onSignOut={signOut} hero={hero}>
      <div className="plan-grid">
        {plans.map((plan) => {
          const price = plan.cents[cycle];
          const team = plan.tier !== null;
          const highlight = 'highlight' in plan && plan.highlight;
          const per = cycle === 'monthly' ? 'month' : 'year';
          const exampleTotal = team ? teamTotalCents(plan.minPeople, cycle) : price;
          const saving = plan.cents.monthly * 12 - plan.cents.yearly;
          return (
            <article key={plan.id} className={`plan-card${highlight ? ' plan-card--highlight' : ''}`}>
              {highlight && <span className="plan-card__badge">Most popular</span>}
              <header className="plan-card__head">
                <h2 className="plan-card__name">{plan.name}</h2>
                <p className="plan-card__people">{plan.people}</p>
                <p className="plan-card__blurb">{plan.blurb}</p>
              </header>
              <div className="plan-card__pricing">
                <p className="plan-card__price num">{formatCents(price)}</p>
                <p className="plan-card__unit">{team ? 'per person / ' : 'per '}{per}</p>
                <p className="plan-card__detail num">
                  {cycle === 'yearly'
                    ? <>{formatCents(Math.round(price / 12))}/month · <span className="plan-card__save">save {formatCents(saving)}{team ? '/person' : ''}</span></>
                    : team ? `From ${formatCents(exampleTotal)}/month for ${plan.minPeople} people` : 'Billed monthly · cancel any time'}
                </p>
              </div>
              <a className={`btn ${highlight ? 'btn--primary' : 'btn--ghost'} btn--block`} href={`/purchase.html?plan=${plan.id}&cycle=${cycle}`}>
                {team ? `Choose ${plan.name}` : 'Buy Individual'}
              </a>
              <ul className="plan-card__features">
                {plan.features.map((f) => <li key={f}>{f}</li>)}
              </ul>
            </article>
          );
        })}
      </div>

      <section className="plan-common" aria-labelledby="included-title">
        <h2 id="included-title" className="plan-common__title">Every plan includes</h2>
        <ul className="plan-common__list">
          {[...features, 'macOS and Windows apps', 'Up to 2 computers per person', '7-day free trial, no card needed'].map((f) => <li key={f}>{f}</li>)}
        </ul>
      </section>

      <section className="faq" aria-labelledby="faq-title">
        <h2 id="faq-title" className="plan-common__title">Questions</h2>
        <div className="faq__grid">
          {FAQ.map(([q, a]) => (
            <details key={q} className="faq__item">
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
    </Shell>
  );
}

const FAQ: [string, string][] = [
  ['How do team keys work?', 'After you buy a team plan, create a key for each employee on your account page and assign it to their email. They sign in to the app with that email and enter the key. You can move a key to someone else at any time.'],
  ['What happens after the free week?', 'The app asks for a license key. Your projects stay on your computer and open again as soon as a key is entered.'],
  ['Can I change plans or team size?', 'Yes. Add or remove people, or switch between monthly and yearly, from Billing on your account page. Stripe adjusts the next bill.'],
  ['How do I cancel?', 'Open Billing on your account page and cancel. Keys keep working until the end of the period you paid for.'],
  ['Where can I buy?', 'Keys are sold only here on the website, so you always know you have a genuine key.'],
  ['Does it work offline?', 'Yes. The app checks in with us now and then, and keeps working for up to 14 days without an internet connection.'],
];
