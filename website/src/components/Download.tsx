import { siteConfig } from '../config';
import { AppleLogo, WindowsLogo } from './PlatformLogos';

/** Downloads for macOS and Windows. Each button appears once its installer URL is set in config. */
export function Download() {
  const { mac, windows } = siteConfig.downloads;
  const platforms = [
    { name: 'macOS', logo: <AppleLogo size={30} />, url: mac, detail: 'macOS 14 Sonoma or later · Apple silicon and Intel' },
    { name: 'Windows', logo: <WindowsLogo size={28} />, url: windows, detail: 'Windows 10 and 11, 64-bit' },
  ];

  return (
    <section className="section" id="download" aria-labelledby="download-title">
      <div className="container">
        <header className="section-head">
          <p className="eyebrow">Download</p>
          <h2 id="download-title" className="h2">
            Try it free for a week.
          </h2>
          <p className="lede">
            Download the app, create an account and start planning. The first 7 days are free with no key and no card;
            after that, a monthly or yearly key keeps it going.
          </p>
        </header>
        <div className="download-grid">
          {platforms.map((p) => (
            <div className="download-card" key={p.name}>
              <p className="download-card__os">{p.logo}{p.name}</p>
              <p className="muted">{p.detail}</p>
              {p.url ? (
                <a className="btn btn--primary btn--lg" href={p.url} download>
                  {p.logo} Download for {p.name}
                </a>
              ) : (
                <button className="btn btn--ghost btn--lg" disabled>
                  {p.logo} Coming soon
                </button>
              )}
            </div>
          ))}
        </div>
        <ul className="fineprint">
          <li>One free week per person and per computer. You’ll need an internet connection to start it.</li>
          <li>
            Already bought a key? Sign in to the app with the email the key is assigned to, then enter it. Manage your keys on{' '}
            <a href="/account.html">your account page</a>.
          </li>
        </ul>
      </div>
    </section>
  );
}
