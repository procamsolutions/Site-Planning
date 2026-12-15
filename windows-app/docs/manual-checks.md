# Hands-on checks on Windows

Automated tests can't hold a mouse, look at the screen or use real graphics hardware. Do these by
hand before calling a release customer-ready, on Windows 11 (and once on Windows 10), on a real PC
or a rented cloud Windows desktop. An Azure Windows 11 virtual machine works: a GPU size for the
3D checks, an ordinary size for the "no graphics" path. Expect about $1–2 an hour; switch it off
afterwards.

Record each result as **Passed**, **Failed: what happened**, or **Pending** (never guessed), with
the date, Windows version, app version and a screenshot where it helps.

| # | Check | Result | Date / Windows / app version | Notes |
|---|---|---|---|---|
| 1 | Install from the signed setup file: no SmartScreen warning; Start menu entry; uninstall asks about settings, keeps them on "No" | Pending | | |
| 2 | First run: create an account, enter the emailed code, start the free week | Pending | | |
| 3 | New project: import a floor plan (PDF and JPEG), calibrate, place cameras, a recorder, an office device, walls, doors and a cable | Pending | | |
| 4 | Save, close, reopen; double-click a `.camplan` file with the app closed, and with it open (opens in the open app, restores a minimized window) | Pending | | |
| 5 | Open a project made on the Mac, edit, save, reopen on the Mac: nothing lost | Pending | | |
| 6 | Export the PDF report and the camera, device and port-map CSVs; open the CSVs in Excel (no formulas run) | Pending | | |
| 7 | Save over a read-only file, over one open in another program, and into a OneDrive folder while it syncs | Pending | | |
| 8 | Autosave into OneDrive; end the app in Task Manager with unsaved work; restore it | Pending | | |
| 9 | Mouse wheel and a precision touchpad (zoom, pan, pinch); Alt-click and Alt-drag without the menu bar taking focus; shortcuts including Ctrl+Y and Ctrl+Shift+Z | Pending | | |
| 10 | 3D and Split View with a graphics card; on a machine without one (message, then View › Use Software 3D after restart); over Remote Desktop | Pending | | |
| 11 | Satellite map without a key: address search, zoom to sharp imagery, Hybrid and Satellite | Pending | | |
| 12 | Satellite map with a real ArcGIS key; still there after restarting | Pending | | |
| 13 | Add an iPhone HEIC photo | Pending | | |
| 14 | Light and dark Windows themes; 100%, 125% and 150% display scaling; move the window between monitors with different scaling (3D stays sharp) | Pending | | |
| 15 | A large project (e.g. 60 cameras, 40 photos): dragging stays smooth, autosave doesn't stutter | Pending | | |
| 16 | Read-only: sign in on a second PC with an expired trial; projects open and export but don't change; Enter License Key works | Pending | | |
| 17 | Update: install the previous release, publish a newer one to the feed, Help › Check for Updates, quit, reopen on the new version with settings kept | Pending | | |
| 18 | Help › Copy Diagnostics and Show Logs; Help › Third-Party Notices opens | Pending | | |

## Beta

Before general release, 2–3 friendly installers use a signed beta for two weeks on their own PCs.
Ask them to send Help › Copy Diagnostics with anything that goes wrong, and note here what was found
and fixed.

| Who (initials) | From – to | Problems reported | Fixed in |
|---|---|---|---|
| | | | |
