# Site Planning for Windows

A Windows version of the Site Planning Mac/iPad app, with the same layout, tools and `.camplan`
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
npm run dist:win     # writes release/SitePlanning-Setup-0.1.0.exe
```

Without a Windows PC, `.github/workflows/windows-app.yml` builds and tests on GitHub's Windows
machines. It runs on each push or pull request that changes the app, and can be started by hand once
it's on the default branch. It typechecks, tests, builds the installer, installs it, checks the
`.camplan` file association, opens a project, and uploads the installer as a download.

On a Mac, `npx electron-builder --win --x64 --dir` produces the unpacked app in
`release/win-unpacked/`. The installer itself can't be built on an Apple Silicon Mac.

If the project folder is synced by iCloud or OneDrive, the sync service can leave copies such as
`index 2.js` in generated folders. The build clears `out/` first and the installer excludes them.

## Feature parity

"Yes" means built, with automated tests on macOS. See [Checks run](#checks-run-and-results) for what
those tests also covered on Windows.

| Mac feature | Windows | Notes |
|---|---|---|
| Open and save `.camplan` | Yes | Fields this version doesn't know are kept |
| Floor plan import (PNG, JPEG, PDF), calibration, rotation | Yes | HEIC can't be displayed (the data is kept) |
| Cameras: presets, optics, DORI coverage, wall/ceiling/pole mounts | Yes | |
| Recorders, channels, storage, rack size and rotation | Yes | |
| Cables: bends, junctions, slack, vertical run | Yes | |
| Walls, fences, doorways, doors, garage doors | Yes | |
| Multiple floors and basements | Yes | |
| Site photos: add, caption, link, pin | Yes | Full size opens inside the app, not in a photo viewer |
| Rack switches and patch panels, port map CSV and PDF | Yes | PDFs import into either app |
| Device logins | Yes | Plain text in the file, as on the Mac |
| Site report PDF and camera CSV | Yes | |
| 2D, 3D Blueprint and Split View | Yes | Lighting and glow are approximated |
| Camera feed preview | Yes | |
| Satellite map, lock and calibrate | Partial | Needs your own imagery key |
| Address search on the map | No | Enter latitude and longitude instead |
| Satellite style switch (with or without labels) | No | Labelled imagery only |
| Autosave and version history | No | Save with Ctrl+S |
| Apple Pencil | No | iPad only |

## Remaining gaps, by impact

1. **Never used by hand on a Windows PC.** The install warning, double-clicking files, saving over
   files open in other programs, mouse and touchpad behaviour, 3D with real graphics hardware and
   display scaling all need a real PC.
2. **Satellite maps are a prototype.** Each user must supply an ArcGIS key, which isn't a reasonable
   experience for a paid product. It has only been tested with stand-in tiles, never a real key.
3. **No autosave or crash recovery.** The Mac app autosaves; this one doesn't.
4. **Unsigned, with no app icon.** Windows SmartScreen will warn on install, and the app shows
   Electron's default icon.
5. **No address search.**
6. **HEIC isn't supported,** for floor plans or newly added photos.
7. **Changes made elsewhere are overwritten.** If a cloud service updates a project while it's open,
   saving replaces that update. The replaced version is kept in `.camplan.bak`.
8. **The 3D view hasn't been compared side by side with the Mac app.** It needs working graphics
   acceleration; if Windows can't provide it, the 3D pane says so and 2D still works.
9. **Build tools have known advisories** (see [Checks run](#checks-run-and-results)).
10. **No licensing or billing.** Planned separately in [docs/commercial-release.md](docs/commercial-release.md).

## Project files and safety

`.camplan` is the same format the Apple app writes (`formatVersion` 1). This version keeps the parsed
file as its working document, so unknown fields survive opening, editing and saving. Files from a
newer format version are refused with a message, and left alone.

Saving writes a temporary file, flushes it, reads it back, copies the previous version to
`<name>.camplan.bak`, then renames the new file into place. These cases are tested: a failed write or
rename, an interrupted process, a locked file (it retries, then reports) and a read-only file. In
each the original stays intact. This is tested behaviour, not a guarantee against disk failure. The
locked-file cases are simulated; a file held open by another Windows program hasn't been tried.

## Security and privacy

- **Device logins are stored as plain text** inside `.camplan` files and their `.bak` copies. They are
  not encrypted, on Windows or Mac. Share those files accordingly. Logins are left out of the PDF
  report, CSV exports and port maps.
- Projects stay on your computer. The only network use is satellite tiles, and only after you enter a
  key. There are no accounts or telemetry.
- The window is sandboxed, every request from it is checked, and it can't name file paths itself.
- CSV exports prefix values that a spreadsheet would run as a formula with an apostrophe.

## Satellite imagery: key, cost and terms

The app uses Esri's [Static Basemap Tiles service](https://developers.arcgis.com/rest/static-basemap-tiles/)
([imagery with labels](https://developers.arcgis.com/rest/static-basemap-tiles/arcgis-imagery-labels-tile-get/)).

- **Key:** an ArcGIS Location Platform account and an API key with the
  `premium:user:staticbasemaptiles` privilege. Enter it with **Imagery Key…** on the satellite map.
- **Cost:** when checked in December 2026, 2 million tiles a month were free, then US$0.15 per 1,000.
  Confirm current [pricing](https://location.arcgis.com/pricing/).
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
npm run e2e               # drives the real app with Playwright
npm run oracle:build      # macOS with Xcode: compiles the Apple model code, read-only
npm run compat:apple      # Apple's own decoder reads what this app writes
```

`npm run oracle:generate` rebuilds the fixtures in `tests/compat/fixtures` and
`tests/reference/apple-reference.json` from the Apple code. Fixtures are synthetic, with placeholder
logins and no customer data.

## Checks run and results

On GitHub's Windows machine (`windows-latest`), December 2026,
[run 48453107279](https://github.com/procamsolutions/Site-Planning/actions/runs/48453107279):

| Check | Result |
|---|---|
| `npm run typecheck` and `npm run build` | Passed |
| `npm test` | 90 of 90 passed |
| End-to-end tests, unpackaged app | 9 of 9 passed, including save, reopen and PDF export |
| Installer | Built, unsigned |
| Silent install | Installed for the current user |
| `.camplan` association | Registered to open with the installed app (not tried by double-click) |
| Installed app, given a Mac-made project | Opened it and showed its name in the title |

An earlier run failed one end-to-end test: the machine's small screen put a test click on a wall. The
test was fixed; the app was behaving as designed.

On macOS (Apple Silicon), December 2026:

| Check | Result |
|---|---|
| `npm run typecheck` | Passed |
| `npm test` | 90 of 90 passed |
| `npm run e2e` | 9 of 9 passed |
| `npm run compat:apple` | 25 of 25 passed |
| `electron-builder --win --x64 --dir` | Produced an x86-64 `Site Planning.exe`; not executed |
| Packaged app archive, launched with Mac Electron | Opened a project and drew the 3D view, no errors |
| Package contents | 216 files; no tests, fixtures or sync-conflict copies |
| Apple app tests (`xcodebuild test`, from a copy) | 125 of 125 passed on two runs. An earlier run crashed |
| `npm audit` | 12 advisories (1 high, 11 moderate), all in installer build tools |

The high advisory is in `tar`, used by `electron-builder`. The fix is only in `tar` 8, which it doesn't
accept yet. None of the 12 is in code that ships inside the app.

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
- [ ] Satellite map with a real key; confirm the key is still there after restarting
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
