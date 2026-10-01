import { app, BrowserWindow, dialog, Menu, Tray, nativeImage, ipcMain, safeStorage, powerMonitor } from 'electron'
import { join } from 'node:path'
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { serveAssets } from './assets.mjs'
import { DesktopMachine } from './machine.mjs'
import { Resident } from './resident.mjs'
import { BrowserHost } from './browser.mjs'

BrowserHost.configure(app)
app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir') || join(app.getPath('appData'), 'Berry Language Machine'))
app.setAppLogsPath(join(app.getPath('userData'), 'logs'))
app.commandLine.appendSwitch('log-file', join(app.getPath('logs'), 'chromium.log'))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  let window, assets, resident, machine, browser
  app.on('window-all-closed', () => { if (!resident) app.quit() })
  app.whenReady().then(async () => {
    const clientPort = app.commandLine.getSwitchValue('client-port')
    if (clientPort && (!/^\d+$/.test(clientPort) || Number(clientPort) > 65535)) throw new Error('Invalid client port')
    assets = await serveAssets(join(app.getAppPath(), 'renderer'), clientPort ? Number(clientPort) : 17891)
    const directory = app.getPath('userData')
    const credentials = join(directory, 'credentials.bin')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const icon = nativeImage.createFromPath(join(app.getAppPath(), 'icon.png'))
    window = new BrowserWindow({ width: 1140, height: 860, minWidth: 390, minHeight: 540, title: 'Berry', icon,
      backgroundColor: '#f2f4f7', autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload: join(app.getAppPath(), 'preload.cjs') } })
    browser = new BrowserHost(window, join(directory, 'browser'))
    const browserEndpoint = await browser.listen()
    const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT', 'LANG', 'LC_ALL', 'BERRY_SERVER_PORT'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []))
    machine = new DesktopMachine({ directory: join(directory, 'machine'), origin: assets.url,
      runtime: join(process.resourcesPath, 'runtime'), environment, browserEndpoint, changed: () => {
        resident?.refresh()
        if (!window.isDestroyed()) window.webContents.send('machine:status', machine.startup)
      },
      credentials: async () => {
        if (process.env.OPENROUTER_API_KEY) return { openrouter: process.env.OPENROUTER_API_KEY }
        try { return { openrouter: safeStorage.decryptString(await readFile(credentials)) } }
        catch (error) { if (error.code === 'ENOENT') return null; throw error }
      },
    })
    window.setMenu(null)
    const resume = () => { if (!window.isDestroyed()) window.webContents.send('app:resume') }
    powerMonitor.on('resume', resume)
    window.once('closed', () => powerMonitor.removeListener('resume', resume))
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== assets.url) event.preventDefault() })
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    const trusted = event => {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
        || new URL(event.senderFrame.url).origin !== assets.url) throw new Error('Untrusted desktop request')
    }
    // Errors are application data across IPC; Electron's invocation wrapper is
    // not a useful user-facing explanation.
    const local = async operation => {
      try { return { connection: await operation() } }
      catch (error) { return { error: error instanceof Error ? error.message : 'Local machine could not start' } }
    }
    ipcMain.on('machine:observe', event => { trusted(event); event.sender.send('machine:status', machine.startup) })
    ipcMain.handle('machine:connect', event => { trusted(event); return local(() => machine.ensure()) })
    ipcMain.handle('browser:present', (event, bounds) => { trusted(event); browser.present(bounds) })
    ipcMain.handle('machine:configure', (event, key) => {
      trusted(event)
      return local(async () => {
      if (typeof key !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(key)) throw new Error('Enter a valid OpenRouter API key')
      if (!safeStorage.isEncryptionAvailable() || process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
        throw new Error('An OS secret store is required to save a provider key')
      }
      await machine.stop()
      await writeFile(credentials + '.tmp', safeStorage.encryptString(key), { mode: 0o600 })
      await rename(credentials + '.tmp', credentials)
      return machine.ensure()
      })
    })
    resident = new Resident({ app, window, Tray, Menu, machine, icon: icon.resize({ width: process.platform === 'darwin' ? 18 : 32 }),
      ensure: () => machine.ensure(), failed: error => dialog.showErrorBox('Berry machine', error.message),
      stop: async () => { await machine.stop(); await browser.close(); await assets.close() },
    })
    await window.loadURL(assets.url)
  }).catch(async error => { dialog.showErrorBox('Berry could not start', error.message); await machine?.stop(); await browser?.close(); await assets?.close(); app.quit() })
}
