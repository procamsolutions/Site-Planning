// Sign-up / sign-in, the email code, the free week or a license key (Licensing/LicenseGateView.swift),
// plus the Account & License and Project History dialogs. The main process holds the tokens; this
// only shows the state and sends what the person types.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { LicenseResult, LicenseState } from '../../shared/ipc'
import type { ActivityEntry } from '../../shared/model/activity'

export function useLicense(): LicenseState | null {
  const [state, setState] = useState<LicenseState | null>(null)
  useEffect(() => {
    void window.api.license.state().then(setState)
    return window.api.license.onChange(setState)
  }, [])
  return state
}

/** Runs a license call and keeps its error message and busy flag. */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (call: () => Promise<LicenseResult>) => {
    setBusy(true)
    setError(null)
    const result = await call()
    setBusy(false)
    if (!result.ok) setError(result.message)
  }
  return { busy, error, run }
}

const values = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault()
  return Object.fromEntries(new FormData(e.currentTarget).entries()) as Record<string, string>
}

/** The Auvren mark: two view planes meeting at one apex, crossed by a horizon line. */
const Mark = () => (
  <svg width="34" height="34" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M16 4.5 L27 27 H20.8 L16 16.6 Z" fill="#FF6A2B" />
    <path d="M16 4.5 L5 27 H11.2 L16 16.6 Z" fill="#FFB547" fillOpacity="0.92" />
    <path d="M8.6 21.1 H23.4" stroke="#F9F8F7" strokeWidth="2.2" strokeLinecap="round" />
  </svg>
)

const FEATURES = ['Camera coverage and DORI ranges', 'Cable routes and equipment documentation',
  '3D walk-through from any floor plan', 'PDF and CSV installation packages']

function Frame({ children, error, busy }: { children: ReactNode; error: string | null; busy: boolean }) {
  return (
    <div className="license-gate">
      <aside className="license-brand">
        <div className="license-logo"><Mark /><span>AUVREN</span></div>
        <div>
          <h1>Your installation, before the first cable.</h1>
          <p className="license-sub">CCTV planning for installers</p>
          <ul className="license-features">{FEATURES.map((f) => <li key={f}>{f}</li>)}</ul>
        </div>
        <p className="license-foot">7 days free · then monthly or yearly</p>
      </aside>
      <main className="license-main">
        <div className="license-card" aria-busy={busy}>
          {children}
          {error && <p className="license-error" role="alert">{error}</p>}
        </div>
      </main>
    </div>
  )
}

export function LicenseGate({ state }: { state: LicenseState }) {
  const { busy, error, run } = useAction()
  const [creating, setCreating] = useState(true)
  const api = window.api.license

  if (state.phase === 'signedOut') {
    return (
      <Frame error={error} busy={busy}>
        <div>
          <h2>{creating ? 'Create your account' : 'Welcome back'}</h2>
          <p className="secondary">{creating
            ? 'Start your free week. Your name and employee ID appear next to the changes you make in projects.'
            : 'Sign in with the email your license key is assigned to.'}</p>
        </div>
        <div className="segmented" role="tablist" aria-label="Account">
          <button role="tab" aria-selected={creating} className={creating ? 'on' : undefined} onClick={() => setCreating(true)}>Create Account</button>
          <button role="tab" aria-selected={!creating} className={!creating ? 'on' : undefined} onClick={() => setCreating(false)}>Sign In</button>
        </div>
        <form onSubmit={(e) => {
          const v = values(e)
          void run(() => (creating ? api.signUp(v.name, v.email, v.password) : api.signIn(v.email, v.password)))
        }}>
          {creating && <label>Your name<input name="name" autoComplete="name" required maxLength={80} /></label>}
          <label>Email<input name="email" type="email" autoComplete="email" placeholder="Your work email" required maxLength={254} /></label>
          <label>Password<input name="password" type="password" required minLength={creating ? 10 : 1} maxLength={200}
            autoComplete={creating ? 'new-password' : 'current-password'} /></label>
          {creating && <p className="hint">At least 10 characters.</p>}
          <button className="primary big" type="submit" disabled={busy}>{creating ? 'Create Account' : 'Sign In'}</button>
        </form>
        {!creating && <button className="link" onClick={() => api.open('account')}>Forgot your password?</button>}
      </Frame>
    )
  }

  if (state.phase === 'verifying') {
    return (
      <Frame error={error} busy={busy}>
        <h2>Check your email</h2>
        <p className="secondary">We sent a 6-digit code to {state.account.email}. Enter it to verify your email address.</p>
        <form onSubmit={(e) => { const v = values(e); void run(() => api.verify(v.code)) }}>
          <label>Code<input name="code" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" required /></label>
          <button className="primary" type="submit" disabled={busy}>Verify</button>
        </form>
        <div className="buttons">
          <button className="link" onClick={() => run(api.resend)}>Send a New Code</button>
          <button className="link" onClick={() => run(api.signOut)}>Use a Different Account</button>
        </div>
      </Frame>
    )
  }

  if (state.phase !== 'needsLicense') return null
  return (
    <Frame error={error} busy={busy}>
      <h2>Welcome, {state.account.name}</h2>
      <p className="secondary">{state.account.email} · Employee ID <span className="mono">{state.account.employeeID}</span></p>
      {state.reason && <p className="notice" role="status">{state.reason}</p>}
      <section className="license-option">
        <h3>🎁&nbsp; Try it free for 7 days</h3>
        <p className="secondary">One free week per person and per computer. No key or card needed.</p>
        <button className="primary" disabled={busy} onClick={() => run(api.startTrial)}>Start Free Week</button>
      </section>
      <section className="license-option">
        <h3>🔑&nbsp; Enter a license key</h3>
        <KeyForm busy={busy} run={run} />
      </section>
      <button className="link" onClick={() => run(api.signOut)}>Sign Out</button>
    </Frame>
  )
}

/** The license key box, on the welcome screen and in the Enter License Key dialog. */
function KeyForm({ busy, run }: { busy: boolean; run: (call: () => Promise<LicenseResult>) => Promise<void> }) {
  const api = window.api.license
  return (
    <>
      <p className="secondary">Monthly and yearly keys look like AUV-M-… or AUV-Y-…. A key works only for the email it’s assigned to.</p>
      <form onSubmit={(e) => { const v = values(e); void run(() => api.activate(v.key)) }}>
        <input name="key" aria-label="License key" className="mono" placeholder="AUV-Y-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" required minLength={20} maxLength={80} spellCheck={false} />
        <div className="buttons">
          <button className="primary" type="submit" disabled={busy}>Activate</button>
          <span className="spacer" />
          <button type="button" className="link" onClick={() => api.open('purchase')}>Buy a Key</button>
          <button type="button" className="link" onClick={() => api.open('account')}>Manage Keys</button>
        </div>
      </form>
    </>
  )
}

const shortDate = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })

/**
 * Above the workspace: why projects are read-only and how to fix it, or a warning a few days
 * before the license would stop working. Nothing when all is well.
 */
export function LicenseBanner({ state, onEnterKey }: { state: LicenseState; onEnterKey: () => void }) {
  const { busy, error, run } = useAction()
  const api = window.api.license
  const retry = <button disabled={busy} onClick={() => run(api.retry)}>Try Again</button>
  if (state.phase === 'readOnly') {
    return (
      <div className="license-banner read-only" role="status">
        <p><strong>Read-only.</strong> {state.reason} You can still open, view and export projects.</p>
        {error && <p className="bad">{error}</p>}
        <div className="buttons">
          <button className="primary" onClick={onEnterKey}>Enter License Key…</button>
          <button onClick={() => api.open('purchase')}>Buy or Renew…</button>
          {retry}
        </div>
      </div>
    )
  }
  if (state.phase !== 'licensed' || !state.endsSoon) return null
  const date = shortDate(state.expiresAt)
  const message = state.plan === 'trial' ? `Your free week ends ${date}.`
    : state.offline ? `Auvren needs to reach the internet by ${date} to keep your license active.`
    : `Your license runs out ${date}.`
  return (
    <div className="license-banner" role="status">
      <p>{message} After that, projects open read-only until it’s renewed.</p>
      {error && <p className="bad">{error}</p>}
      <div className="buttons">
        {state.plan === 'trial' ? <button onClick={onEnterKey}>Enter License Key…</button> : retry}
        <button onClick={() => api.open('purchase')}>{state.plan === 'trial' ? 'Buy a Key…' : 'Renew…'}</button>
      </div>
    </div>
  )
}

/** Enter a key without leaving the project (from the read-only banner). */
export function KeyDialog({ onClose }: { onClose: () => void }) {
  const { busy, error, run } = useAction()
  return (
    <Dialog title="Enter License Key" onClose={onClose}>
      <div className="license-card" aria-busy={busy}>
        <KeyForm busy={busy} run={async (call) => { await run(call) }} />
        {error && <p className="license-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  )
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (!ref.current!.open) ref.current!.showModal() }, [])
  return (
    <dialog ref={ref} className="export" onClose={onClose}>
      <h2>{title}</h2>
      {children}
      <div className="actions"><span className="spacer" /><button className="primary" onClick={() => ref.current!.close()}>Done</button></div>
    </dialog>
  )
}

const PLAN = { trial: 'Free trial', monthly: 'Monthly key', yearly: 'Yearly key' }

export function AccountDialog({ state, onClose }: { state: LicenseState; onClose: () => void }) {
  const { busy, error, run } = useAction()
  if (state.phase !== 'licensed' && state.phase !== 'readOnly') return null
  const date = state.phase === 'licensed' ? shortDate(state.expiresAt) : ''
  return (
    <Dialog title="Account & License" onClose={onClose}>
      <fieldset>
        <p><span>Name</span><span>{state.account.name}</span></p>
        <p><span>Email</span><span>{state.account.email}</span></p>
        <p><span>Employee ID</span><span className="mono">{state.account.employeeID}</span></p>
        <p><span>License</span><span>{state.phase === 'readOnly' ? 'Read-only'
          : `${PLAN[state.plan]} · ${state.plan === 'trial' ? `ends ${date}` : `next check by ${date}`}`}</span></p>
      </fieldset>
      {error && <p className="bad" role="alert">{error}</p>}
      <div className="buttons">
        {state.hasKey && <button disabled={busy} title="Frees this computer’s place on your key so you can use it on another one"
          onClick={() => run(window.api.license.deactivate)}>Deactivate This Computer</button>}
        <button onClick={() => window.api.license.open('account')}>Manage Keys…</button>
        <button disabled={busy} onClick={() => run(window.api.license.signOut)}>Sign Out</button>
      </div>
    </Dialog>
  )
}

export function HistoryDialog({ activity, onClose }: { activity: ActivityEntry[]; onClose: () => void }) {
  return (
    <Dialog title="Project History" onClose={onClose}>
      {!activity.length && <p className="secondary">No changes yet. Changes appear here with the name and employee ID of whoever made them.</p>}
      <ul className="history">
        {[...activity].reverse().map((e) => (
          <li key={e.id}>
            <div><b>{e.name}</b> <span className="mono secondary">{e.employeeID}</span>
              <span className="secondary"> · {new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span></div>
            <div>{e.summary}</div>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
