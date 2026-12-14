# AUVREN website

Marketing site for AUVREN, CCTV planning and installation documentation software by Cristhian Garcia and Enrique Amaya.

This folder is separate from the app. The SwiftUI app source (`procamsolutions/Site-Planning`) was read for facts only and was not changed.

## Run it

```bash
npm install
npm run dev          # http://localhost:5173
npm run build        # typecheck + production build into dist/
npm run preview      # serve dist/
npm run report:pdf   # rebuild public/auvren-sample-report.pdf (needs: npx playwright install chromium)
```

All business settings are in **`src/config.ts`**: pricing and its status, platform release status, contact email, access-form endpoint, download links and founders. Change values there, not in the components.

## Structure

| Path | What it is |
| --- | --- |
| `src/model/site.ts` | The sample site in meters: rooms, walls, cameras, recorder, entry zone. Coverage, recognition and identification distances and cable lengths use the app's own formulas (HFOV = 2·atan(w/2f), 125 / 250 px/m, (route + rise) × 1.1). |
| `src/scene/HeroScene.ts` | The hero's 3D scene (three.js, loaded lazily, one WebGL canvas). Pauses when off-screen or the tab is hidden. |
| `src/scene/demoController.ts` | Owns the intro timeline and demo state. The scene and React components read from it. |
| `src/components/PlanSvg.tsx` | SVG version of the same site, used for the poster, the no-WebGL fallback, the workflow section, the product mock, the report and the closing motif. |
| `src/components/Report.tsx` | The five sample report pages. `sample-report.html` prints the same pages to the PDF. |
| `scripts/build-report-pdf.mjs` | Builds the site, opens the report page in headless Chromium and saves a US Letter PDF. |

## Design rationale

- **The product is the hero.** Instead of a stock photo, the page opens on the job itself: a blueprint draws in, walls rise, cameras show their coverage, a gap at the entry is found and fixed, cables route back to the recorder, and the installation documents come out. Visitors see what the software does before they read about it.
- **Visitors can't skip or edit the intro.** It runs once. After it settles, clicking a camera, or using the keyboard-only "View from CAM-0X" buttons, opens a simulated point-of-view panel labeled "Simulated from the plan · not camera footage".
- **Graphite and safety orange.** A dark, technical palette in line with installer tools and site paperwork. It is different from the reference site, which set the level of ambition only. Orange marks coverage and actions, amber marks the selected camera, violet marks the gap and green marks the fix.
- **Honest by default.**
  - Every demo value is tagged "Sample".
  - Planned features (Windows, port and switch documentation) are tagged "Planned" next to the "In current build" features.
  - Pricing is labeled "Proposed launch price".
  - The access form says it is in preview and that nothing is sent.
  - There are no invented testimonials, customer counts, bios, portraits, partners or contact addresses.
- **Accessibility:**
  - skip link
  - semantic landmarks
  - focus-trapped mobile menu and native `<dialog>`s that return focus
  - pricing switch built as a radio group with arrow keys
  - keyboard access to every camera view
  - `prefers-reduced-motion`: no intro; a static isometric plan is shown instead
  - an SVG fallback when WebGL is unavailable

## Verification (headless Chromium, swiftshader WebGL)

- `tsc -b` and `vite build` pass. Bundles: main JS 48 KB (14 KB gzipped), React/report 241 KB (75 KB gzipped), 3D scene 561 KB (141 KB gzipped, loaded after first paint).
- Widths 1440, 1024 and 390: no horizontal overflow and no console errors.
- The intro has no skip, pause or replay controls. A click during the intro doesn't skip it. After it settles, clicking a camera opens its POV panel at 1440, and the keyboard camera buttons open it at 390.
- Reduced motion: shows the settled static plan.
- Report dialog: opens, focus moves inside, Escape closes it, focus returns to the trigger. The PDF is served as `application/pdf`: 5 US Letter pages, each marked "Sample report".
- Pricing: $139.99/yr ⇄ $14.99/mo, also with arrow keys. The yearly note shows $11.67/mo equivalent and $39.89 saved.
- Access form: submitting shows "Not sent… preview mode"; nothing is sent.
- Mobile menu: opens, then closes with Escape. The first Tab goes to the skip link.

Fixed during QA: below 1180px the hero stage had collapsed to zero width, which hid the 3D scene on tablets and phones.

## Before launch (needs your input)

1. **Contact email**: `contact.email` in `src/config.ts` (currently none is shown).
2. **Form endpoint**: `accessForm.endpoint`. Until it is set, the form stays in preview mode.
3. **Pricing**: confirm $14.99/mo and $139.99/yr, then change `pricing.status` from `'proposed'`. No checkout or payment processing is built.
4. **Platform status**: macOS and Windows are both "In development · not yet released". The app repo is macOS-only today, so confirm the Windows plan.
5. **Licensing and terms**: no privacy policy, terms or license text exists yet.
6. **Real app screenshots**: the product section uses an illustrative window. Swap in real captures when the UI is final.
7. **Installer download**: `downloads.installer` is null, so no download button appears.
8. **Hosting and domain**: nothing is deployed. Push to GitHub (repo `Site-Planning-App-Website`, not yet created) and choose a host.
