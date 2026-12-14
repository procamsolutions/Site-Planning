// Sign in, create an account, verify the email, reset a password.
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { api, message, type AccountInfo } from './api';

type Mode = 'signin' | 'signup' | 'forgot' | 'reset';

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

const values = (e: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(e.currentTarget).entries()) as Record<string, string>;

/** Signed-out state: sign in or create an account. Calls `onAccount` once signed in. */
export function AuthForms({ onAccount, initial = 'signin' }: { onAccount: (a: AccountInfo) => void; initial?: Mode }) {
  const [mode, setMode] = useState<Mode>(initial);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetEmail, setResetEmail] = useState('');

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const v = values(e);
    void run(async () => {
      if (mode === 'signin') onAccount((await api<{ account: AccountInfo }>('auth/signin', { email: v.email, password: v.password })).data.account);
      else if (mode === 'signup') {
        onAccount((await api<{ account: AccountInfo }>('auth/signup', { name: v.name, email: v.email, password: v.password })).data.account);
      } else if (mode === 'forgot') {
        await api('auth/reset-request', { email: v.email });
        setResetEmail(v.email);
        setNote('If there’s an account with that email, we’ve sent it a 6-digit code.');
        setMode('reset');
      } else {
        await api('auth/reset', { email: resetEmail, code: v.code, password: v.password });
        setNote('Your password was changed. Sign in with the new one.');
        setMode('signin');
      }
    });
  };

  const switchTo = (next: Mode) => { setMode(next); setError(null); setNote(null); };

  return (
    <div className="auth">
      {(mode === 'signin' || mode === 'signup') && (
        <div className="auth__tabs" role="tablist" aria-label="Account">
          <button role="tab" aria-selected={mode === 'signin'} onClick={() => switchTo('signin')}>Sign in</button>
          <button role="tab" aria-selected={mode === 'signup'} onClick={() => switchTo('signup')}>Create account</button>
        </div>
      )}
      <form className="auth__form" onSubmit={submit}>
        {mode === 'forgot' && <p className="auth__intro">Enter your account’s email and we’ll send you a code to reset your password.</p>}
        {mode === 'reset' && <p className="auth__intro">Enter the code we emailed to {resetEmail} and choose a new password.</p>}
        {mode === 'signup' && (
          <Field label="Your name">{(id) => <input id={id} name="name" autoComplete="name" required maxLength={80} />}</Field>
        )}
        {mode !== 'reset' && (
          <Field label="Email">{(id) => <input id={id} name="email" type="email" autoComplete="email" required />}</Field>
        )}
        {mode === 'reset' && (
          <Field label="Code">{(id) => <input id={id} name="code" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" required />}</Field>
        )}
        {mode !== 'forgot' && (
          <Field label={mode === 'reset' ? 'New password' : 'Password'}>
            {(id) => <input id={id} name="password" type="password" required minLength={mode === 'signin' ? 1 : 10}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} />}
          </Field>
        )}
        {(mode === 'signup' || mode === 'reset') && <p className="fineprint">At least 10 characters.</p>}
        {error && <p className="form-result form-result--error" role="alert">{error}</p>}
        {note && <p className="form-result form-result--ok" role="status">{note}</p>}
        <button className="btn btn--primary btn--block" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : { signin: 'Sign in', signup: 'Create account', forgot: 'Send code', reset: 'Change password' }[mode]}
        </button>
        {mode === 'signin' && <button type="button" className="link-btn" onClick={() => switchTo('forgot')}>Forgot your password?</button>}
        {(mode === 'forgot' || mode === 'reset') && <button type="button" className="link-btn" onClick={() => switchTo('signin')}>Back to sign in</button>}
      </form>
    </div>
  );
}

/** Signed in but the email isn't verified yet. */
export function VerifyEmail({ account, onVerified }: { account: AccountInfo; onVerified: (a: AccountInfo) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { code } = values(e);
    setBusy(true);
    setError(null);
    try {
      onVerified((await api<{ account: AccountInfo }>('auth/verify', { code })).data.account);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setError(null);
    try {
      await api('auth/resend');
      setNote('We sent a new code.');
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <form className="auth__form" onSubmit={submit}>
      <p className="auth__intro">We sent a 6-digit code to <strong>{account.email}</strong>. Enter it to verify your email.</p>
      <div className="field">
        <label htmlFor={id}>Code</label>
        <input id={id} name="code" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" required />
      </div>
      {error && <p className="form-result form-result--error" role="alert">{error}</p>}
      {note && <p className="form-result form-result--ok" role="status">{note}</p>}
      <button className="btn btn--primary btn--block" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Verify email'}</button>
      <button type="button" className="link-btn" onClick={resend}>Send a new code</button>
    </form>
  );
}
