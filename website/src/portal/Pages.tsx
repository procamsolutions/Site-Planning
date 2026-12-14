// The account, purchase and purchase-success pages.
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Logo } from '../components/Logo';
import { DownloadCards } from '../components/Download';
import { siteConfig } from '../config';
import { api, ApiError, currentAccount, formatDate, message, type AccountInfo, type LicenseInfo } from './api';
import { AuthForms, VerifyEmail } from './AuthForms';

const money = (n: number) => `$${n.toFixed(2)}`;
const planName = (plan: 'monthly' | 'yearly') => (plan === 'monthly' ? 'Monthly' : 'Yearly');

function Shell({ title, children, account, onSignOut }: {
  title: string; children: ReactNode; account?: AccountInfo | null; onSignOut?: () => void;
}) {
  return (
    <>
      <header className="portal-header">
        <div className="container portal-header__row">
          <a href="/" aria-label="Auvren home"><Logo /></a>
          <nav className="portal-header__nav" aria-label="Account">
            <a href="/download.html">Download</a>
            <a href="/purchase.html">Buy</a>
            <a href="/account.html">Account</a>
            {account && onSignOut && <button className="link-btn" onClick={onSignOut}>Sign out</button>}
          </nav>
        </div>
      </header>
      <main id="main" className="portal">
        <div className="container portal__inner">
          <h1 className="h2">{title}</h1>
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

function Gate({ account, setAccount, intro, children }: {
  account: AccountInfo | null | undefined; setAccount: (a: AccountInfo) => void; intro?: ReactNode; children: (a: AccountInfo) => ReactNode;
}) {
  if (account === undefined) return <p className="muted">Loading…</p>;
  if (!account) return <AuthSplit>{intro}<AuthForms onAccount={setAccount} /></AuthSplit>;
  if (!account.verified) return <AuthSplit><VerifyEmail account={account} onVerified={setAccount} /></AuthSplit>;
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
        {owned.map((l) => <LicenseCard key={l.id} license={l} onChange={load} />)}
      </section>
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

function LicenseCard({ license, onChange }: { license: LicenseInfo; onChange: () => Promise<void> }) {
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
          <p className="license__plan">{planName(license.plan)} key <span className="mono muted">…{license.hint}</span></p>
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
          {license.owned && (
            <button className="btn btn--ghost btn--sm" disabled={busy}
              onClick={() => act(async () => { window.location.href = (await api<{ url: string }>('account/portal', { licenseId: license.id })).data.url; })}>
              Billing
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
  const initial = new URLSearchParams(window.location.search).get('plan') === 'monthly' ? 'monthly' : 'yearly';
  const [plan, setPlan] = useState<'monthly' | 'yearly'>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const p = siteConfig.pricing;

  const checkout = async () => {
    setBusy(true);
    setError(null);
    try {
      window.location.href = (await api<{ url: string }>('checkout', { plan })).data.url;
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'checkout_closed'
        ? 'Checkout isn’t open yet. Your account is ready, and the app’s free week works now.'
        : message(e));
      setBusy(false);
    }
  };

  return (
    <Shell title="Buy a license key" account={account} onSignOut={signOut}>
      <div className="purchase">
        <section className="portal-card" aria-labelledby="plan-title">
          <h2 id="plan-title" className="portal-card__title">{p.planName} plan</h2>
          <fieldset className="plan-choice">
            <legend className="visually-hidden">Billing period</legend>
            {(['monthly', 'yearly'] as const).map((c) => (
              <label key={c} className={`plan-option${plan === c ? ' is-on' : ''}`}>
                <input type="radio" name="plan" value={c} checked={plan === c} onChange={() => setPlan(c)} />
                <span className="plan-option__name">{planName(c)}</span>
                <span className="plan-option__price num">{money(c === 'monthly' ? p.monthly : p.yearly)}<small>/{c === 'monthly' ? 'month' : 'year'}</small></span>
              </label>
            ))}
          </fieldset>
          <ul className="price-card__features">{p.features.map((f) => <li key={f}>{f}</li>)}</ul>
          <p className="fineprint">
            Your key appears on the next page and in your account as soon as the payment goes through. It works for the
            email it’s assigned to (yours, until you give it to someone), on up to 2 computers, on macOS and Windows.
            Cancel any time in Billing; the key keeps working until the end of the period you paid for.
          </p>
        </section>
        <section className="portal-card" aria-labelledby="buyer-title">
          <h2 id="buyer-title" className="portal-card__title">{account?.verified ? 'Checkout' : 'Your account'}</h2>
          <Gate account={account} setAccount={setAccount}
            intro={<p className="auth__intro">Keys belong to an account, so you can manage them and give them to employees. Sign in or create one to continue.</p>}>
            {(a) => (
              <>
                <p>Buying as <strong>{a.name}</strong> ({a.email}).</p>
                {error && <p className="form-result form-result--error" role="alert">{error}</p>}
                <button className="btn btn--primary btn--block btn--lg" onClick={checkout} disabled={busy}>
                  {busy ? 'Opening checkout…' : `Continue to secure checkout · ${money(plan === 'monthly' ? p.monthly : p.yearly)}`}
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
