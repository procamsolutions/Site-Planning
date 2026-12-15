// Updates: checked quietly at launch and every six hours, downloaded in the background, and
// installed when the app quits (after every window has saved or asked, as usual). Help › Check
// for Updates checks on request. Only installers signed by the same publisher are accepted.
//
// The feed address is set when the installer is built (MAIN_VITE_UPDATE_URL: a folder holding
// latest.yml and the installer, as electron-builder writes them). Without it, updates are off.
import { app, dialog, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { log } from './log'

const built = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}
export const UPDATE_URL = (built.MAIN_VITE_UPDATE_URL ?? '').replace(/\/+$/, '')
const CHECK_MS = 6 * 3600 * 1000

let ready: string | null = null

export const updatesEnabled = (): boolean => app.isPackaged && UPDATE_URL.startsWith('https://')

export function startUpdates(): void {
  if (!updatesEnabled()) return
  autoUpdater.setFeedURL({ provider: 'generic', url: UPDATE_URL })
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = { info: (m) => log.info(`Updates: ${m}`), warn: (m) => log.warn(`Updates: ${m}`), error: (m) => log.error(`Updates: ${m}`), debug: () => {} }
  autoUpdater.on('update-downloaded', (info) => { ready = info.version })
  autoUpdater.on('error', (error) => log.warn('Update check failed', error))
  const check = () => void autoUpdater.checkForUpdates().catch((error) => log.warn('Update check failed', error))
  check()
  setInterval(check, CHECK_MS).unref()
}

/** Help › Check for Updates. */
export async function checkForUpdatesNow(parent?: BrowserWindow): Promise<void> {
  const show = (message: string, detail?: string, buttons = ['OK']) => (parent
    ? dialog.showMessageBox(parent, { type: 'info', message, detail, buttons, defaultId: 0, noLink: true })
    : dialog.showMessageBox({ type: 'info', message, detail, buttons, defaultId: 0, noLink: true }))
  if (!updatesEnabled()) {
    await show('Updates aren’t set up for this copy of Auvren.', app.isPackaged ? 'Download the newest version from auvren.com.' : 'This is a development build.')
    return
  }
  if (!ready) {
    try {
      const result = await autoUpdater.checkForUpdates()
      const newer = result?.isUpdateAvailable ? result.updateInfo.version : null
      if (!newer) {
        await show('Auvren is up to date.', `Version ${app.getVersion()}`)
        return
      }
      await show(`Auvren ${newer} is downloading.`, 'It installs the next time you quit Auvren.')
      return
    } catch (error) {
      log.warn('Update check failed', error)
      await show('Couldn’t check for updates.', 'Check your internet connection and try again.')
      return
    }
  }
  const { response } = await show(`Auvren ${ready} is ready to install.`,
    'Restarting closes every window; projects with a file are saved first, and you’re asked about any others.',
    ['Restart Now', 'Later'])
  // Quitting runs the usual closing (save or ask) before the installer starts.
  if (response === 0) autoUpdater.quitAndInstall(false, true)
}
