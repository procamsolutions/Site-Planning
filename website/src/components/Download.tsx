import { siteConfig } from '../config';

/** The free Windows preview. Renders nothing until there is an installer to link to. */
export function Download() {
  const url = siteConfig.downloads.installer;
  if (!url) return null;

  return (
    <section className="section" id="download" aria-labelledby="download-title">
      <div className="container">
        <header className="section-head">
          <p className="eyebrow">Download</p>
          <h2 id="download-title" className="h2">
            Try the Windows preview.
          </h2>
          <p className="lede">
            Free while it&apos;s in preview: no account and no payment. For Windows 10 and 11 (64-bit), about 124 MB.
          </p>
        </header>
        <p>
          <a className="btn btn--primary btn--lg" href={url}>
            Download for Windows
          </a>
        </p>
        <ul className="fineprint">
          <li>This is an early preview that hasn&apos;t been fully tested on real PCs. Keep copies of important projects.</li>
          <li>The installer isn&apos;t signed yet, so Windows will warn you. Choose More info, then Run anyway.</li>
          <li>The app currently installs under the name “Site Planning”.</li>
          <li>Device usernames and passwords are stored unencrypted inside project files.</li>
        </ul>
      </div>
    </section>
  );
}
