// Builds the downloadable sample report: renders sample-report.html with Vite's
// preview server and prints it to public/auvren-sample-report.pdf (US Letter).
// Usage: npm run report:pdf   (runs a production build first)
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
execSync('npx vite build', { cwd: root, stdio: 'inherit' });

const server = await preview({ root, preview: { port: 4179, host: '127.0.0.1', strictPort: true } });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:4179/sample-report.html', { waitUntil: 'networkidle' });
  await page.waitForSelector('html[data-ready="true"]');
  const out = path.join(root, 'public', 'auvren-sample-report.pdf');
  await page.pdf({ path: out, format: 'Letter', printBackground: true, preferCSSPageSize: true });
  console.log('Wrote', path.relative(root, out));
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
