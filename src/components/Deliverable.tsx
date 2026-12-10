import { useState } from 'react';
import { siteConfig } from '../config';
import { useInViewOnce, usePrefersReducedMotion } from '../hooks';
import { Dialog, DialogClose } from './Dialog';
import { REPORT_PAGES, ReportPage, type ReportPageId } from './Report';
import { useAccess } from './access';

export function Deliverable() {
  const [page, setPage] = useState(0);
  const [ref, seen] = useInViewOnce<HTMLDivElement>(0.3);
  const reduced = usePrefersReducedMotion();
  const { openReport } = useAccess();
  const settled = seen || reduced;

  const go = (i: number) => setPage((i + REPORT_PAGES.length) % REPORT_PAGES.length);

  return (
    <section className="section deliverable" id="deliverable" aria-labelledby="deliverable-title">
      <div className="container deliverable__grid">
        <div className="deliverable__copy reveal">
          <p className="eyebrow">The deliverable</p>
          <h2 id="deliverable-title" className="h2">
            Leave behind more than a diagram.
          </h2>
          <p className="lede">
            Every plan becomes an installation package: the layout, what goes where, how it&apos;s wired, and where each
            camera lands on the recorder. One set of numbers, from survey to sign-off.
          </p>
          <div className="page-tabs" role="tablist" aria-label="Report pages">
            {REPORT_PAGES.map((p, i) => (
              <button
                key={p.id}
                role="tab"
                id={`rp-tab-${p.id}`}
                aria-selected={page === i}
                aria-controls="report-viewer"
                tabIndex={page === i ? 0 : -1}
                onClick={() => go(i)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    go(i + 1);
                    (e.currentTarget.parentElement?.children[(i + 1) % REPORT_PAGES.length] as HTMLElement)?.focus();
                  }
                  if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const n = (i + REPORT_PAGES.length - 1) % REPORT_PAGES.length;
                    go(n);
                    (e.currentTarget.parentElement?.children[n] as HTMLElement)?.focus();
                  }
                }}
              >
                <span className="num">{String(i + 1).padStart(2, '0')}</span>
                {p.title}
              </button>
            ))}
          </div>
          <div className="deliverable__actions">
            <button className="btn btn--primary" onClick={openReport}>
              View sample report
            </button>
            <a className="btn btn--ghost" href={siteConfig.downloads.sampleReportPdf} download>
              Download sample PDF
            </a>
          </div>
          <p className="fineprint">
            Sample report with a synthetic site. Today the macOS app exports a PDF site report (layout, recorder schedule,
            camera &amp; network schedule, cable bill of materials) and a CSV camera schedule. Port documentation is shown in
            its planned format.
          </p>
        </div>

        <div className="deliverable__viewer" ref={ref} data-settled={settled}>
          <div className="paper-stack" id="report-viewer" role="tabpanel" aria-labelledby={`rp-tab-${REPORT_PAGES[page].id}`}>
            {REPORT_PAGES.map((p, i) => {
              const offset = (i - page + REPORT_PAGES.length) % REPORT_PAGES.length;
              return (
                <div
                  key={p.id}
                  className="paper"
                  data-offset={offset}
                  style={{ ['--o' as string]: offset, ['--enter' as string]: i }}
                  aria-hidden={offset !== 0}
                  inert={offset !== 0 ? true : undefined}
                  onClick={() => offset !== 0 && go(i)}
                >
                  <ReportPage id={p.id as ReportPageId} />
                </div>
              );
            })}
          </div>
          <div className="viewer-nav">
            <button className="icon-btn" onClick={() => go(page - 1)} aria-label="Previous page">
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <span className="num" aria-live="polite">
              {page + 1} / {REPORT_PAGES.length} · {REPORT_PAGES[page].title}
            </span>
            <button className="icon-btn" onClick={() => go(page + 1)} aria-label="Next page">
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function ReportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} labelledBy="report-dialog-title" describedBy="report-dialog-desc" className="dialog--report">
      <div className="dialog__head">
        <div>
          <h2 id="report-dialog-title" className="dialog__title">
            Sample installation report
          </h2>
          <p id="report-dialog-desc" className="dialog__sub">
            Synthetic site · {REPORT_PAGES.length} pages · values calculated from the demo model
          </p>
        </div>
        <div className="dialog__head-actions">
          <a className="btn btn--primary btn--sm" href={siteConfig.downloads.sampleReportPdf} download data-autofocus>
            Download PDF
          </a>
          <DialogClose label="Close sample report" />
        </div>
      </div>
      <div className="report-scroll" tabIndex={0} aria-label="Report pages">
        {open &&
          REPORT_PAGES.map((p) => (
            <article key={p.id} className="paper paper--flat" aria-label={p.title}>
              <ReportPage id={p.id as ReportPageId} />
            </article>
          ))}
      </div>
    </Dialog>
  );
}
