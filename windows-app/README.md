# Auvren for Windows

A Windows version of the Auvren Mac/iPad app, with the same layout, tools and `.camplan`
project files. The Apple app in `../Site Planning` is not modified by anything here.

**Status: preview, not ready for customers.** Automated checks pass on macOS and on GitHub's Windows
test machine, but nobody has used it by hand on a Windows PC. See
[Pending Windows checks](#pending-windows-checks).

## Setup and development

You need [Node.js](https://nodejs.org) 24 or newer. All commands run inside `windows-app/`.

```sh
npm ci          # install the exact versions in package-lock.json
npm run dev     # run the app with live reload
```

On a Mac this opens a preview whose window title says "(Windows version preview)", so you can tell it
apart from the Mac app.

## Build and package

On a Windows 10/11 PC (x64):

```sh
npm ci
npm run dist:win     # writes release/Auvren-Setup-0.1.0.exe
```

Without a Windows PC, `.github/workflows/windows-app.yml` builds and tests on GitHub's Windows
machines. It runs on each push or pull request that changes the app, and can be started by hand once
it's on the default branch. It typechecks, tests, builds the installer, installs it, checks the
`.camplan` file association, opens a project, and uploads the installer as a download.

On a Mac, `npx electron-builder --win --x64 --dir` produces the unpacked app in
`release/win-unpacked/`. The installer itself can't be built on an Apple Silicon Mac.

If the project folder is synced by iCloud or OneDrive, the sync service can leave copies such as
`index 2.js` in generated folders. The build clears `out/` first and the installer excludes them.

## Releasing

Releases are built by `.github/workflows/windows-release.yml` when a tag like `windows-v1.0.0` is
pushed. It tests everything, builds the installer with `electron-builder.release.yml` (signing,
EULA, update feed), checks the signatures, runs the install smoke test and attaches the installer
to a **draft** GitHub release for a person to publish. It refuses to run while `build/eula.txt`
still starts with `DRAFT` or the production license key is missing.

Before the first release (secrets go in the repository's `windows-release` environment):

- [ ] Azure Artifact Signing account and certificate profile (launch guide step 11), and a service
      principal: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`,
      `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE`
- [ ] `LICENSE_PUBLIC_KEY`: the production licensing public key (launch guide step 9)
- [ ] `UPDATE_URL`: an `https://` folder for the update feed, e.g. a Cloudflare R2 bucket on a
      custom domain; optionally `UPDATE_BUCKET`, `UPDATE_S3_ENDPOINT`, `UPDATE_ACCESS_KEY_ID`,
      `UPDATE_SECRET_ACCESS_KEY` so the workflow uploads it
- [ ] Legal review of `build/eula.txt` (then remove its first line), and of the bundled
      third-party licenses (Help › Third-Party Notices), especially libheif (LGPL-3.0, kept outside
      the app archive so it can be replaced)
- [ ] Set `downloads.windows` in `website/src/config.ts` to the published installer

**Updates:** the app checks the feed at launch and every six hours, downloads in the background and
installs when it quits, after every window has saved or asked as usual. Help › Check for Updates
checks on request. Only installers signed by the same publisher are accepted.

**Uninstall** keeps settings, the sign-in and recovery copies unless the person chooses to remove
them; saved `.camplan` files are never touched. Updates never ask.

## Feature parity

"Yes" means built, with automated tests on macOS. See [Checks run](#checks-run-and-results) for what
those tests also covered on Windows.

| Mac feature | Windows | Notes |
|---|---|---|
| Open and save `.camplan` | Yes | Fields this version doesn't know are kept |
| Floor plan import (PNG, JPEG, HEIC, PDF), calibration, rotation | Yes | HEIC is stored as JPEG on import |
| Cameras: presets, optics, DORI coverage, wall/ceiling/pole mounts | Yes | |
| Office devices: 16 kinds (printers, phones, access points, switches…), inspector, cables, rack links, 3D models | Yes | Device schedule CSV matches the Mac byte for byte |
| Feet or meters (Display › Units), feet by default | Yes | Remembered between launches |
| Recorders, channels, storage, rack size and rotation | Yes | |
| Cables: bends, junctions, slack, vertical run | Yes | |
| Walls, fences, doorways, doors, garage doors | Yes | Flip Swing and Swap Hinge buttons, as on the Mac |
| Windows in walls | Partial | Kept from Mac files and removed with their wall; not drawn or editable yet |
| Multiple floors and basements | Yes | |
| Site photos: add, caption, link, pin | Yes | HEIC included. Full size opens inside the app, not in a photo viewer |
| Rack switches and patch panels, port map CSV and PDF | Yes | PDFs import into either app |
| Device logins | Yes | Plain text in the file, as on the Mac |
| Site report PDF and camera CSV | Yes | |
| 2D, 3D Blueprint and Split View | Yes | Lighting and glow are approximated |
| Camera feed preview | Yes | |
| Satellite map, lock and calibrate | Yes | Different imagery from the Mac: see [Satellite imagery](#satellite-imagery) |
| Address search on the map | Partial | US street addresses and coordinates; no business or place names |
| Satellite style switch (Hybrid or Satellite) | Yes | |
| Autosave | Yes | File > Autosave turns it off |
| Sign-in, free week, license keys | Yes | File › Account & License… or the toolbar |
| Project history (who changed what) | Yes | File › Project History… |
| Undo and redo | Yes | Ctrl+Z; Ctrl+Y or Ctrl+Shift+Z |
| Version history | No | One earlier version is kept as `.camplan.bak` |
| Apple Pencil | No | iPad only |

## Remaining gaps, by impact

1. **Never used by hand on a Windows PC.** The install warning, double-clicking files, saving over
   files open in other programs, mouse and touchpad behaviour, 3D with real graphics hardware and
   display scaling all need a real PC.
2. **Free satellite imagery is US only and softer than the Mac's.** It reaches 0.3 m a pixel at best,
   and the sharp version can take several seconds to arrive. Elsewhere, each user needs an ArcGIS key.
3. **The keyed (Esri) imagery has never been tried with a real key.** Only stand-in tiles.
4. **Address search finds US street addresses only,** not business or place names.
5. **Not signed yet.** Signing is set up in the release workflow but needs the Azure account; until then SmartScreen warns on install.
6. **No version history.** Autosave keeps one earlier version, in `.camplan.bak`.
7. **The 3D view hasn't been compared side by side with the Mac app.** It needs working graphics
   acceleration; if Windows can't provide it, the 3D pane says so and 2D still works.
8. **Build tools have known advisories** (see [Checks run](#checks-run-and-results)).
9. **Licensing can't unlock a packaged build yet:** the production public key is set at release time (`LICENSE_PUBLIC_KEY`), which hasn't happened.
10. **Review before selling:** the HEIC decoder is [libheif](https://github.com/catdad-experiments/libheif-js)
    under the LGPL-3.0 (its license ships in the app), and HEIC's video coding is covered by patents.

## Project files and safety

`.camplan` is the same format the Apple app writes (`formatVersion` 1). This version keeps the parsed
file as its working document, so unknown fields survive opening, editing and saving. Files from a
newer format version are refused with a message, and left alone.

With **autosave** on (the default), a project that has a file is saved a few seconds after each
change and when it closes, as on the Mac. Work that has no file yet is kept as a recovery copy and
offered back if the app didn't close normally. If another program has changed a file since it was
opened, autosave leaves it alone and Save asks what to do.

Saving writes a temporary file, flushes it, reads it back, copies the previous version to
`<name>.camplan.bak`, then renames the new file into place. These cases are tested: a failed write or
rename, an interrupted process, a locked file (it retries, then reports) and a read-only file. In
each the original stays intact. This is tested behaviour, not a guarantee against disk failure. The
locked-file cases are simulated; a file held open by another Windows program hasn't been tried.

## Accounts and license

- First run: create an account (or sign in), verify the email with a 6-digit code, then start the
  free week or enter a key.
- Three days before the license stops working, a banner says so: the free week ending, or the app
  needing to reach the internet. Tokens last up to two weeks offline.
- **Read-only, never locked out:** once a trial or key has worked on a computer, a lapse (trial
  over, subscription ended, two weeks offline) makes projects read-only. They still open, show and
  export; editing and saving are off until a key works again. The banner offers **Enter License
  Key…**, **Buy or Renew…** and **Try Again**.
- The production public key and server address are set when the installer is built:
  `MAIN_VITE_LICENSE_PUBLIC_KEY` and `MAIN_VITE_LICENSE_SERVER` (default `https://auvren.com`).
  Without the key a packaged app fails closed.
- The license file is encrypted with Windows' data protection and written whole; if that protection
  isn't available it's kept in memory only, never as plain text.
- `tests/e2e/license.spec.ts` runs the website's licensing server locally with a throwaway key pair:
  sign-up, email code, free week, the warning, and read-only mode after it ends.

## When something goes wrong

- If a window's page crashes or stops responding, Auvren asks to reload or close it. Unsaved work is
  kept as a recovery copy either way, and offered back next time if the window was closed.
- If drawing the window fails, it shows "Something went wrong" with **Reload Window**, which reopens
  the project as it was a moment before.
- If the graphics driver resets (sleep, driver update), the 3D view rebuilds itself. On computers
  whose graphics can't run 3D, View › **Use Software 3D** draws it in software after a restart.
- Windows logging off or shutting down is never held up; unsaved work becomes a recovery copy.
- **Help › Show Logs** opens the log folder (`%APPDATA%\Auvren\logs`), and **Help › Copy Diagnostics**
  copies version, Windows and graphics details and the recent log, with no project content. Crash
  dumps stay on the computer; nothing is uploaded.
- Windows reopen at their last size and place, fitted to the screen (so never taller than a small
  laptop's), and each new window opens a little down and right of the last.

## Performance

`tests/e2e/perf.spec.ts` opens a large synthetic project (`tests/perf/bigProject.ts`: 3 floors, 60
cameras, 250 walls, 40 half-megabyte photos and a 3000 × 2400 floor plan, about 48 MB) and drives it
with real mouse input. On an Apple Silicon Mac, 15 December 2026, best of repeated runs:

| Action | Before | After | Budget (doubled on CI) |
|---|---|---|---|
| Dragging a camera, per pointer move | ≈33 ms (2 frames) | 16.7 ms (every frame) | 20 ms |
| Dragging with the 3D view open (Split View) | not measured | 16.9 ms | 34 ms |
| Hovering over the plan, per pointer move | 16.7 ms | 16.7 ms | 17.5 ms |
| Opening the project | ≈2.7 s | ≈2.0–2.6 s | none |
| Longest blocking task during autosave | 0–450 ms (noisy) | 0–190 ms (noisy) | 200 ms |
| Empty window ready | ≈0.4–0.9 s | ≈0.4–0.5 s | 3 s |

A simulated move can't take less than one screen frame, so hover can't show its improvement here.
What changed: the pointer position has its own channel (moving the mouse no longer redraws the whole
window); camera coverage is recomputed only for cameras whose walls or settings changed; the 3D view
rebuilds at most every 150 ms during continuous changes; photos are shown from cached Blob URLs; the
"unsaved" flag is sent only when it changes; PDF floor plans encode asynchronously; three.js and
pdf.js load on first use, and the window script is minified (617 kB instead of 3.5 MB at startup).

Checking a 48 MB project file takes about 110 ms, so it stays on the main process rather than a worker
thread. Not done yet: updating only the changed 3D objects, a page choice for multi-page PDFs, and
measurements on a real Windows PC.

## Security and privacy

- **Device logins are stored as plain text** inside `.camplan` files and their `.bak` copies. They are
  not encrypted, on Windows or Mac. Share those files accordingly. Logins are left out of the PDF
  report, CSV exports and port maps.
- Projects stay on your computer; they're never uploaded.
- **Account and license:** the app signs in to Auvren's server with your email and password, and
  sends a one-way hash of this computer's ID and the computer's name, to start the free week and to
  check the license key now and then. The session is stored encrypted with Windows' data protection.
- **Satellite map:** imagery and road names for the area in view, and any address you search for.
- There is no telemetry.
- The window is sandboxed, every request from it is checked, and it can't name file paths itself.
- CSV exports prefix values that a spreadsheet would run as a formula with an apostrophe.

## Satellite imagery

**Without a key (default), United States only:**

| What | From |
|---|---|
| Imagery, zoomed out | [USGS Imagery Only](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer) tiles |
| Imagery, close in | [USGS NAIP Plus](https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer), 0.3 m |
| Road lines and names (Hybrid) | [Census TIGERweb](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer) |
| Address search | [Census Geocoder](https://geocoding.geo.census.gov/geocoder/) |

These are free government services with no key or account. The USGS data catalog lists no use
constraints and asks to be credited, which the map and report do. They come with no uptime promise,
so a paid product shouldn't depend on them alone, and their terms should be reviewed before selling.

**With your own ArcGIS key (Imagery Key…), worldwide:** Esri's World Imagery, with its imagery
labels in Hybrid.

- **Key:** an ArcGIS Location Platform account and an API key with the `premium:user:basemaps` and
  `premium:user:staticbasemaptiles` privileges.
- **Cost:** check Esri's current [pricing](https://location.arcgis.com/pricing/).
- **Storage:** encrypted with Windows' data protection where available, otherwise kept only until the
  app closes. It's never written into a project.
- **Terms:** the [platform agreement](https://www.esri.com/content/dam/esrisites/en-us/media/legal/platform/platform-legal.pdf)
  allows imagery in fixed PDF or JPEG output with attribution, and limits caching. It also requires
  passing terms on to end users. Have these reviewed, and confirm the attribution wording the app
  uses, before selling it.

## Tests

```sh
npm run typecheck
npm test                  # unit tests, including values computed by the Apple code
npm run e2e               # drives the real app with Playwright, with the online services stood in for
npm run oracle:build      # macOS with Xcode: compiles the Apple model code, read-only
npm run compat:apple      # Apple's own decoder reads what this app writes
```

`npm run oracle:generate` rebuilds the fixtures in `tests/compat/fixtures` and
`tests/reference/apple-reference.json` from the Apple code. Fixtures are synthetic, with placeholder
logins and no customer data.

## Checks run and results

On macOS (Apple Silicon), 15 December 2026:

| Check | Result |
|---|---|
| `npm run typecheck` | Passed |
| `npm test` | 122 of 122 passed |
| `npm run e2e` | 15 of 15 passed |
| `npm run compat:apple` | 25 of 25 passed |
| `electron-builder --win --x64 --dir` | Produced `Auvren.exe`; not executed |
| `npm audit --omit=dev` (what ships in the app) | 0 advisories |
| `npm audit` (including build tools) | 12 advisories (1 high, 11 moderate), all in build tools, not shipped |

The live USGS and Census services were last tried on 10 December 2026: address search, sharp imagery,
road names, 3D and PDF export worked at a public landmark in Washington, DC.

On GitHub's Windows machine (`windows-latest`),
[run 48637778792](https://github.com/procamsolutions/Site-Planning/actions/runs/48637778792) passed
its tests, built the installer, installed it and opened a project. That was **before** address search,
autosave, HEIC and the free imagery were added.

## Pending Windows checks

All of these are **not yet run** on a real PC. The automated checks above cover parts of some of them.
Don't call a release customer-ready until they pass.

- [ ] Install from the setup file, noting the SmartScreen warning; uninstall
- [ ] Launch, create a project, import a floor plan, place a camera, recorder and cable
- [ ] Save, close, reopen; double-click a `.camplan` file with the app closed and with it open
- [ ] Open a project made on the Mac, edit, save, and reopen it on the Mac
- [ ] Export the PDF report and CSV; check the pages and open the CSV in Excel
- [ ] Save over a read-only file, and over one that is open in another program or syncing
- [ ] Alt-click and Alt-drag (the menu bar must not take focus), shortcuts, mouse wheel and touchpad
- [ ] 3D and Split View on a PC with and without a graphics card, including over Remote Desktop
- [ ] Satellite map without a key: search an address, zoom in, switch Hybrid and Satellite
- [ ] Satellite map with a real key; confirm the key is still there after restarting
- [ ] Autosave to a OneDrive folder; kill the app with unsaved work and restore it
- [ ] Add an iPhone HEIC photo
- [ ] Light and dark system themes, and 125% and 150% display scaling

## Suspected issues in the Apple app

Found while porting. Nothing was changed in the Apple project.

1. The report's layout drawing shows only the default floor. Windows matches this.
2. Camera and port-map CSVs don't neutralise spreadsheet formulas, so a device name beginning with
   `=` runs as a formula in Excel. Windows differs here, for such values only.
3. With Add Camera or Add DVR/NVR, clicking directly on a wall selects the wall instead of placing the
   device. Windows matches this.
4. One of three test runs of the unchanged Apple app crashed with a Metal assertion
   (`MTLTextureDescriptor has height of zero`) while tests were showing real views. The next two runs
   passed. It looks like a view being drawn at zero height, which may be able to happen in normal use.
