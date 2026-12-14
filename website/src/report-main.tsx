import { createRoot } from 'react-dom/client';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/inter';
import './styles/report.css';
import { REPORT_PAGES, ReportPage, type ReportPageId } from './components/Report';

/** Print-only entry used to generate the downloadable sample PDF. */
function PrintReport() {
  return (
    <>
      {REPORT_PAGES.map((p) => (
        <section key={p.id} className="paper paper--print">
          <ReportPage id={p.id as ReportPageId} />
        </section>
      ))}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<PrintReport />);
document.fonts.ready.then(() => document.documentElement.setAttribute('data-ready', 'true'));
