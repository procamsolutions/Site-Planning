import { useId, useState } from 'react';
import { annualMonthlyEquivalent, annualSavings, siteConfig, twelveMonthly, type ReleaseStatus } from '../config';
import { defaultPans } from '../model/site';
import { useInViewOnce, usePrefersReducedMotion } from '../hooks';
import { Logo } from './Logo';
import { PlanSvg } from './PlanSvg';

const money = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);

export function Pricing() {
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>('yearly');
  const p = siteConfig.pricing;
  const yearly = cycle === 'yearly';

  return (
    <section className="section pricing" id="pricing" aria-labelledby="pricing-title">
      <div className="container pricing__grid">
        <header className="pricing__head reveal">
          <p className="eyebrow">Pricing</p>
          <h2 id="pricing-title" className="h2">
            Simple pricing. Serious planning.
          </h2>
          <p className="lede">
            One plan with the full planning and documentation toolset. Pricing below is our proposed launch pricing and may
            change before release.
          </p>
          <ul className="platforms" aria-label="Platform status">
            {siteConfig.platforms.map((pl) => (
              <li key={pl.name}>
                <span className="platforms__name">{pl.name}</span>
                <span className={`status status--${(pl.status as ReleaseStatus) === 'released' ? 'current' : 'planned'}`}>{pl.note}</span>
              </li>
            ))}
          </ul>
        </header>

        <div className="price-card reveal">
          <div className="price-card__top">
            <div>
              <p className="price-card__plan">{p.planName}</p>
              {p.status === 'proposed' && <span className="status status--proposed">Proposed launch price</span>}
            </div>
            <div className="billing-switch" role="radiogroup" aria-label="Billing period">
              {(['monthly', 'yearly'] as const).map((c) => (
                <button
                  key={c}
                  role="radio"
                  aria-checked={cycle === c}
                  tabIndex={cycle === c ? 0 : -1}
                  onClick={() => setCycle(c)}
                  onKeyDown={(e) => {
                    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                      e.preventDefault();
                      const next = cycle === 'monthly' ? 'yearly' : 'monthly';
                      setCycle(next);
                      (e.currentTarget.parentElement?.querySelector(`[data-cycle="${next}"]`) as HTMLElement)?.focus();
                    }
                  }}
                  data-cycle={c}
                >
                  {c === 'monthly' ? 'Monthly' : 'Yearly'}
                  {c === 'yearly' && <span className="billing-switch__save">Save {money(annualSavings)}</span>}
                </button>
              ))}
              <span className="billing-switch__thumb" data-pos={cycle} aria-hidden="true" />
            </div>
          </div>

          <div className="price" aria-live="polite">
            <span className="price__amount num">{yearly ? money(p.yearly) : money(p.monthly)}</span>
            <span className="price__per">{yearly ? '/ year' : '/ month'}</span>
          </div>
          <p className="price__detail num">
            {yearly
              ? `${money(annualMonthlyEquivalent)}/month equivalent, billed at ${money(p.yearly)}/year. Saves ${money(annualSavings)} versus twelve monthly payments (${money(twelveMonthly)}).`
              : `Billed monthly at ${money(p.monthly)}. ${money(twelveMonthly)} over twelve months.`}
          </p>

          <ul className="price-card__features">
            {p.features.map((f) => (
              <li key={f}>
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d="m3.5 8.3 2.8 2.7 6.2-6.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {f}
              </li>
            ))}
          </ul>

          <a className="btn btn--primary btn--block btn--lg" href={`/purchase.html?plan=${cycle}`}>
            Buy {yearly ? 'yearly' : 'monthly'} key
          </a>
          <a className="btn btn--ghost btn--block" href="/download.html">
            Or try it free for 7 days
          </a>
          <a className="link-btn price-card__compare" href="/pricing.html">
            Compare all plans, including team pricing →
          </a>
          <p className="fineprint">
            One key works for one person on up to 2 computers, on macOS and Windows. Buy keys for your team and assign each
            to an employee’s email from your account. Cancel any time.
          </p>

          <div className="price-card__team">
            <p>Planning for a team?</p>
            <a className="link-btn" href="/purchase.html">
              Buy a key per person, assign them from your account →
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Company() {
  return (
    <section className="section company" id="company" aria-labelledby="company-title">
      <div className="container company__grid">
        <div className="company__statement reveal">
          <p className="eyebrow">Company</p>
          <h2 id="company-title" className="h2">
            Built around the work.
          </h2>
          <p className="company__copy">
            Auvren is an independent software company founded by Cristhian Garcia and Enrique Amaya, focused on making
            security planning and installation documentation clearer.
          </p>
          <p className="company__copy company__copy--muted">
            We design for the people who survey the site, pull the cable and hand over the system, so the plan, the install
            and the paperwork all agree.
          </p>
        </div>
        <ul className="founders" aria-label="Founders">
          {siteConfig.founders.map((f, i) => (
            <li key={f.name} className="founder reveal" style={{ ['--d' as string]: `${i * 90}ms` }}>
              <span className="founder__mono" aria-hidden="true">
                {f.initials}
              </span>
              <span className="founder__role">Co-founder</span>
              <span className="founder__name">{f.name}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function FinalCta() {
  const [ref, seen] = useInViewOnce<HTMLDivElement>(0.35);
  const reduced = usePrefersReducedMotion();
  return (
    <section className="section final" aria-labelledby="final-title">
      <div className="final__motif" ref={ref} data-seen={seen || reduced} aria-hidden="true">
        <PlanSvg projection="iso" pans={defaultPans()} showLabels={false} showCables showCoverage={false} context={false} />
      </div>
      <div className="container final__inner reveal">
        <h2 id="final-title" className="final__title">
          Bring clarity to the next install.
        </h2>
        <div className="final__actions">
          <a className="btn btn--ghost btn--lg" href="/account.html">
            Create an account
          </a>
          <a className="btn btn--primary btn--lg" href="/download.html">
            Download the free trial
          </a>
        </div>
      </div>
    </section>
  );
}

export function Footer() {
  const c = siteConfig.contact;
  return (
    <footer className="site-footer">
      <div className="container site-footer__grid">
        <div className="site-footer__brand">
          <Logo />
          <p>{siteConfig.brand.tagline}</p>
        </div>
        <nav aria-label="Footer">
          <p className="site-footer__h">Site</p>
          <ul>
            <li>
              <a href="#product">Product</a>
            </li>
            <li>
              <a href="#workflow">Workflow</a>
            </li>
            <li>
              <a href="#pricing">Pricing</a>
            </li>
            <li>
              <a href="#company">Company</a>
            </li>
            <li>
              <a href="/download.html">Download</a>
            </li>
            <li>
              <a href="/purchase.html">Buy a key</a>
            </li>
            <li>
              <a href="/account.html">Sign in / account</a>
            </li>
          </ul>
        </nav>
        <div>
          <p className="site-footer__h">Platform status</p>
          <ul className="site-footer__status">
            {siteConfig.platforms.map((p) => (
              <li key={p.name}>
                <span>{p.name}</span>
                <span className="muted">{p.note}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="site-footer__h">Contact</p>
          {c.email ? (
            <a href={`mailto:${c.email}`}>{c.email}</a>
          ) : (
            <p className="muted">Support contact details will be published at launch.</p>
          )}
        </div>
      </div>
      <div className="container site-footer__base">
        <span>© {new Date().getFullYear()} Auvren</span>
        <span>Demo content on this page uses a synthetic sample site.</span>
      </div>
    </footer>
  );
}

type FormState = 'idle' | 'sending' | 'sent' | 'error' | 'preview';

export function AccessForm({ interest }: { interest: 'individual' | 'team' }) {
  const id = useId();
  const [state, setState] = useState<FormState>('idle');
  const endpoint = siteConfig.accessForm.endpoint;

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.reportValidity()) return;
    if (!endpoint) {
      // Preview mode: nothing is sent anywhere, and we say so.
      setState('preview');
      return;
    }
    setState('sending');
    try {
      const data = Object.fromEntries(new FormData(form).entries());
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      setState(res.ok ? 'sent' : 'error');
    } catch {
      setState('error');
    }
  };

  if (state === 'sent') {
    return (
      <div className="form-result form-result--ok" role="status">
        <p>
          <strong>Request received.</strong> Thanks. We&apos;ll be in touch when early access opens.
        </p>
      </div>
    );
  }

  return (
    <form className="access-form" onSubmit={onSubmit} noValidate={false}>
      {!endpoint && (
        <p className="form-banner" role="note">
          <strong>Preview mode.</strong> This form isn&apos;t connected yet. Nothing you enter is sent or stored.
        </p>
      )}
      <div className="field">
        <label htmlFor={`${id}-name`}>Name</label>
        <input id={`${id}-name`} name="name" autoComplete="name" required />
      </div>
      <div className="field">
        <label htmlFor={`${id}-email`}>Work email</label>
        <input id={`${id}-email`} name="email" type="email" autoComplete="email" required />
      </div>
      <div className="field">
        <label htmlFor={`${id}-company`}>Company</label>
        <input id={`${id}-company`} name="company" autoComplete="organization" />
      </div>
      <fieldset className="field field--choices">
        <legend>Interested in</legend>
        <label>
          <input type="radio" name="interest" value="individual" defaultChecked={interest === 'individual'} /> Individual plan
        </label>
        <label>
          <input type="radio" name="interest" value="team" defaultChecked={interest === 'team'} /> A team
        </label>
      </fieldset>
      <div className="field">
        <label htmlFor={`${id}-platform`}>Platform</label>
        <select id={`${id}-platform`} name="platform" defaultValue="macOS">
          <option>macOS</option>
          <option>Windows</option>
          <option>Both</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-msg`}>
          Anything we should know? <span className="muted">(optional)</span>
        </label>
        <textarea id={`${id}-msg`} name="message" rows={3} />
      </div>
      <button className="btn btn--primary btn--block" type="submit" disabled={state === 'sending'}>
        {state === 'sending' ? 'Sending…' : 'Request access'}
      </button>
      {state === 'preview' && (
        <p className="form-result form-result--preview" role="status">
          <strong>Not sent.</strong> The access form runs in preview mode until a destination is configured. Your details
          weren&apos;t submitted or saved.
        </p>
      )}
      {state === 'error' && (
        <p className="form-result form-result--error" role="alert">
          <strong>Not sent.</strong> Something went wrong. Please try again.
        </p>
      )}
    </form>
  );
}
