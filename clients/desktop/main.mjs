import { app, BrowserWindow, dialog, Menu, Tray, nativeImage, ipcMain, safeStorage, powerMonitor } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { serveAssets } from './assets.mjs'
import { DesktopMachine } from './machine.mjs'
import { Resident } from './resident.mjs'
import { BrowserHost } from './browser.mjs'

function destinationLink(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return undefined
  let url
  try { url = new URL(value) } catch { return undefined }
  if (url.protocol !== 'berry:' || url.hostname !== 'open' || url.username || url.password || url.port || url.hash) return undefined
  const parts = url.pathname.split('/').filter(Boolean)
  // This is only the privileged host's transport gate. Canonical destination
  // meaning and all field bounds belong to clients/shared/destination.ts.
  if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined
  return value
}

const commandLineDestination = process.argv.map(destinationLink).find(value => value !== undefined)

BrowserHost.configure(app)
app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir') || join(app.getPath('appData'), 'Berry Language Machine'))
app.setAppLogsPath(join(app.getPath('userData'), 'logs'))
app.commandLine.appendSwitch('log-file', join(app.getPath('logs'), 'chromium.log'))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  let window, assets, resident, machine, browser
  const clients = new Map()
  let deliverDestination
  let rendererReady = false
  const pendingDestinations = commandLineDestination ? [commandLineDestination] : []
  const queueDestination = value => {
    const destination = destinationLink(value)
    if (!destination) return
    if (deliverDestination) void deliverDestination(destination)
    else if (pendingDestinations.length < 16) pendingDestinations.push(destination)
  }
  app.on('open-url', (event, value) => { event.preventDefault(); queueDestination(value) })
  app.on('second-instance', (_event, commandLine) => {
    const destination = commandLine.map(destinationLink).find(value => value !== undefined)
    if (destination) queueDestination(destination)
    else resident?.open()
  })
  app.on('window-all-closed', () => { if (!resident) app.quit() })
  app.whenReady().then(async () => {
    app.setAsDefaultProtocolClient('berry')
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
        for (const client of clients.values()) if (!client.window.isDestroyed()) client.window.webContents.send('machine:status', machine.startup)
      },
      credentials: async () => {
        if (process.env.OPENROUTER_API_KEY) return { openrouter: process.env.OPENROUTER_API_KEY }
        try { return { openrouter: safeStorage.decryptString(await readFile(credentials)) } }
        catch (error) { if (error.code === 'ENOENT') return null; throw error }
      },
    })
    clients.set(window.webContents.id, { window, browser, main: true })
    window.setMenu(null)
    const resume = () => { if (!window.isDestroyed()) window.webContents.send('app:resume') }
    powerMonitor.on('resume', resume)
    window.once('closed', () => powerMonitor.removeListener('resume', resume))
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== assets.url) event.preventDefault() })
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    const trusted = event => {
      const client = clients.get(event.sender.id)
      if (!client || event.senderFrame !== event.sender.mainFrame
        || new URL(event.senderFrame.url).origin !== assets.url) throw new Error('Untrusted desktop request')
      return client
    }
    // Errors are application data across IPC; Electron's invocation wrapper is
    // not a useful user-facing explanation.
    const local = async operation => {
      try { return { connection: await operation() } }
      catch (error) { return { error: error instanceof Error ? error.message : 'Local machine could not start' } }
    }
    const createSecondary = async destination => {
      destination = destinationLink(destination)
      if (!destination) throw new Error('Invalid window destination')
      const child = new BrowserWindow({ width: 1140, height: 860, minWidth: 390, minHeight: 540, title: 'Berry', icon,
        backgroundColor: '#f2f4f7', autoHideMenuBar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload: join(app.getAppPath(), 'preload.cjs') } })
      // The machine's browser resource is attached to the main shell. A
      // secondary agent window must not create a second browser owner or move
      // the user's live page implicitly.
      clients.set(child.webContents.id, { window: child, browser: undefined, main: false })
      child.setMenu(null)
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      child.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== assets.url) event.preventDefault() })
      child.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      child.once('closed', () => {
        clients.delete(child.webContents.id)
      })
      const url = new URL(assets.url)
      url.searchParams.set('berryDestination', destination)
      url.searchParams.set('berryView', randomUUID())
      await child.loadURL(url.toString())
    }
    deliverDestination = async destination => {
      if (!rendererReady) {
        if (pendingDestinations.length < 16) pendingDestinations.push(destination)
        return
      }
      const parsed = new URL(destination)
      if (parsed.searchParams.get('presentation') === 'window') return createSecondary(destination)
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      window.webContents.send('app:destination', destination)
    }
    ipcMain.on('machine:observe', event => { trusted(event); event.sender.send('machine:status', machine.startup) })
    ipcMain.handle('machine:connect', event => { trusted(event); return local(() => machine.ensure()) })
    ipcMain.handle('browser:present', (event, bounds) => {
      const client = trusted(event)
      if (!client.browser) throw new Error('Browser panel is available in the main window')
      client.browser.present(bounds)
    })
    ipcMain.handle('window:open', (event, destination) => { trusted(event); return createSecondary(destination) })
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
      stop: async () => {
        for (const client of [...clients.values()]) if (!client.main) {
          if (!client.window.isDestroyed()) client.window.destroy()
        }
        await machine.stop(); await browser.close(); await assets.close()
      },
    })
    await window.loadURL(assets.url)
    rendererReady = true
    const destinations = pendingDestinations.splice(0)
    for (const destination of destinations) await deliverDestination(destination)
  }).catch(async error => { dialog.showErrorBox('Berry could not start', error.message); await machine?.stop(); await browser?.close(); await assets?.close(); app.quit() })
}
