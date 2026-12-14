import { useCallback, useEffect, useMemo, useState } from 'react';
import { Header } from './components/Header';
import { Hero } from './components/Hero';
import { Workflow } from './components/Workflow';
import { ProductDetail } from './components/ProductDetail';
import { Deliverable, ReportDialog } from './components/Deliverable';
import { Download } from './components/Download';
import { Company, FinalCta, Footer, Pricing } from './components/Sections';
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
  const [report, setReport] = useState(false);
  // "Get started" anywhere on the page now means creating an account.
  const openAccess = useCallback((_interest?: AccessInterest) => { window.location.href = '/account.html'; }, []);
  const openReport = useCallback(() => setReport(true), []);
  const api = useMemo(() => ({ openAccess, openReport }), [openAccess, openReport]);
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

      <ReportDialog open={report} onClose={closeReport} />
    </AccessContext.Provider>
  );
}
