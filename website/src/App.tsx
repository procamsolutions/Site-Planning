import { useCallback, useEffect, useMemo, useState } from 'react';
import { Header } from './components/Header';
import { Hero } from './components/Hero';
import { Workflow } from './components/Workflow';
import { ProductDetail } from './components/ProductDetail';
import { Deliverable, ReportDialog } from './components/Deliverable';
import { Download } from './components/Download';
import { AccessForm, Company, FinalCta, Footer, Pricing } from './components/Sections';
import { Dialog, DialogClose } from './components/Dialog';
import { AccessContext, type AccessInterest } from './components/access';

/** Restrained section entrances: elements with .reveal fade up once when they enter view. */
function useReveal() {
  useEffect(() => {
    const els = document.querySelectorAll<HTMLElement>('.reveal');
    if (!('IntersectionObserver' in window)) {
      els.forEach((e) => e.classList.add('is-in'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('is-in');
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
}

export function App() {
  const [access, setAccess] = useState<{ open: boolean; interest: AccessInterest }>({ open: false, interest: 'individual' });
  const [report, setReport] = useState(false);
  const openAccess = useCallback((interest: AccessInterest = 'individual') => setAccess({ open: true, interest }), []);
  const openReport = useCallback(() => setReport(true), []);
  const api = useMemo(() => ({ openAccess, openReport }), [openAccess, openReport]);
  const closeAccess = useCallback(() => setAccess((a) => ({ ...a, open: false })), []);
  const closeReport = useCallback(() => setReport(false), []);
  useReveal();

  return (
    <AccessContext.Provider value={api}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header />
      <main id="main">
        <Hero />
        <Workflow />
        <ProductDetail />
        <Deliverable />
        <Download />
        <Pricing />
        <Company />
        <FinalCta />
      </main>
      <Footer />

      <Dialog open={access.open} onClose={closeAccess} labelledBy="access-title" describedBy="access-desc" className="dialog--access">
        <div className="dialog__head">
          <div>
            <h2 id="access-title" className="dialog__title">
              {access.interest === 'team' ? 'Talk to the founders' : 'Request access'}
            </h2>
            <p id="access-desc" className="dialog__sub">
              {access.interest === 'team'
                ? 'Tell us about your team and how you plan installs today.'
                : 'Auvren is in development. Register interest in early access.'}
            </p>
          </div>
          <DialogClose label="Close request access" />
        </div>
        {access.open && <AccessForm key={access.interest} interest={access.interest} />}
      </Dialog>
      <ReportDialog open={report} onClose={closeReport} />
    </AccessContext.Provider>
  );
}
