import {credentialEnvironment} from './generated/credentials.mjs'
import {requireCompleteDeployment} from './generated/deployment.mjs'
import {desktopProcess, desktopQuit} from './generated/lifetime.mjs'
import {macArtifact} from './signature.mjs'
import {app, BrowserWindow, dialog, Menu, Tray, nativeImage, ipcMain, safeStorage, powerMonitor, shell, screen, Notification, nativeTheme, protocol} from 'electron'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {readFile, writeFile, mkdir, rm, stat} from 'node:fs/promises'
import {realpathSync} from 'node:fs'
import {serveAssets} from './assets.mjs'
import {DesktopMachine, backendEnvironmentKeys} from './machine.mjs'
import {Resident, quitAfter} from './resident.mjs'
import {BrowserHost} from './browser.mjs'
import {Presentations} from './presentations.mjs'
import {destination, destinationURL, parseDestination} from './generated/destination.mjs'
import {connection as readConnection} from './generated/connection.mjs'
import {defaultStyle, styles} from './generated/styles.mjs'
import {shortcutContent} from './shortcuts.mjs'
import {installApplicationMenu} from './menu.mjs'
import {NodeLogging} from './generated/node-logging.mjs'
import {logError, parseLog} from './generated/log.mjs'

BrowserHost.configure(app)
// Windows reach the local machine's event streams through DesktopMachine.relay.
protocol.registerSchemesAsPrivileged([{scheme: 'berry-machine', privileges: {standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true}}])
const profile = app.commandLine.getSwitchValue('user-data-dir')
app.setPath('userData', profile || join(app.getPath('appData'), 'Berry Language Machine'))
app.setAppLogsPath(join(app.getPath('userData'), 'logs'))
app.commandLine.appendSwitch('log-file', join(app.getPath('logs'), 'chromium.log'))
// Glyphs use grayscale antialiasing, as on macOS: Windows' LCD subpixel text
// tinted thin icon strokes, such as the attach "+", red and blue.
app.commandLine.appendSwitch('disable-lcd-text')
const activations = []
let activate
let invalidActivation
const receive = raw => {
  try {
    const target = parseDestination(raw)
    if (activate) void activate(target).catch(error => console.error('Destination opening failed:', error.message))
    else if (activations.length < 32) activations.push(target)
  } catch (error) {
    if (activate) dialog.showErrorBox('Could not open agent link', error.message)
    else invalidActivation = error.message
  }
}
app.on('open-url', (event, raw) => {event.preventDefault(); receive(raw)})
for (const raw of process.argv.filter(value => value.startsWith('berry://'))) receive(raw)
const executable = realpathSync(process.execPath)
const quit = process.argv.includes('--berry-quit')
// Starting at sign-in is the person's OS setting, read from the OS itself.
// Such a launch keeps Berry in the tray: the machine runs, no window opens.
const loginArgs = ['--berry-background']
const loginItem = () => app.getLoginItemSettings(process.platform === 'win32' ? {args: loginArgs} : undefined)
const background = () => process.platform === 'win32' ? process.argv.includes(loginArgs[0]) : process.platform === 'darwin' && loginItem().wasOpenedAtLogin
let available = true
if (app.isPackaged && process.platform === 'darwin' && !quit) {
  try {requireCompleteDeployment(join(app.getPath('userData'), 'machine'))}
  catch (error) {available = false; console.error(error.message)}
}
if (!available || !app.requestSingleInstanceLock({quit, executable}) || quit) app.quit()
else {
  let assets, resident, machine, browser, presentations, logging, lifetime
  // Every quit, during startup or after it, runs this one teardown. Each part
  // closes after the parts that use it: the windows before the machine they
  // show, so none sees its machine vanish; the tray, which shows the machine
  // stopping, and the browser it drives after the machine; the log last.
  // A stop that cannot be confirmed is recorded; the quit still ends the app.
  quitAfter(app, async () => {
    try {await presentations?.close(); await machine?.stop(); resident?.close(); await browser?.close(); await assets?.close()}
    catch (error) {logging?.log.scope('desktop').emit('error', 'backend.failed', logError(error))}
    finally {await logging?.close(); await lifetime?.close()}
  })
  app.on('second-instance', (_event, args, _directory, request) => {
    if (desktopQuit(request, executable)) {app.quit(); return}
    const links = args.filter(value => value.startsWith('berry://'))
    if (links.length) for (const raw of links) receive(raw)
    else resident?.open()
  })
  app.on('window-all-closed', () => {if (!resident) app.quit()})
  app.whenReady().then(async () => {
    if (app.isPackaged) requireCompleteDeployment(join(process.resourcesPath, '..'))
    const artifactId = !app.isPackaged ? undefined : process.platform === 'win32' ? 'sha256:' + createHash('sha256')
      .update(await readFile(join(process.resourcesPath, '..', '.berry-desktop-files.json'))).digest('hex')
      : process.platform === 'darwin' ? await macArtifact(join(process.resourcesPath, '../..')) : undefined
    lifetime = await desktopProcess(join(app.getPath('userData'), 'desktop-process.json'), executable, artifactId)
    logging = new NodeLogging({service: 'desktop', file: join(app.getPath('logs'), 'desktop.jsonl'), level: process.env.BERRY_LOG, artifactId})
    const log = logging.log.scope('desktop')
    const clientPort = app.commandLine.getSwitchValue('client-port')
    if (clientPort && (!/^\d+$/.test(clientPort) || Number(clientPort) > 65535)) throw new Error('Invalid client port')
    assets = await serveAssets(join(app.getAppPath(), 'renderer'), clientPort ? Number(clientPort) : 17891)
    const directory = app.getPath('userData'), credentials = join(directory, 'credentials.bin')
    await mkdir(directory, {recursive: true, mode: 0o700})
    const icon = nativeImage.createFromPath(join(app.getAppPath(), 'icon.png'))
    const geometry = bounds => {
      if (!bounds) return {width: 1140, height: 860}
      const area = screen.getDisplayMatching(bounds).workArea
      const width = Math.max(390, Math.min(Math.round(bounds.width), area.width)), height = Math.max(320, Math.min(Math.round(bounds.height), area.height))
      return {width, height, x: Math.max(area.x, Math.min(Math.round(bounds.x), area.x + area.width - width)), y: Math.max(area.y, Math.min(Math.round(bounds.y), area.y + area.height - height))}
    }
    const createWindow = descriptor => {
      // The page reports its own style's colors once it draws (view:colors);
      // until then the window opens in the default style's palette.
      const color = styles[defaultStyle].palettes[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']
      const window = new BrowserWindow({...geometry(descriptor.bounds), minWidth: 390, minHeight: 320, title: 'Berry', icon,
        show: false, backgroundColor: color.ground, autoHideMenuBar: true,
        titleBarStyle: 'hidden',
        ...(process.platform === 'darwin' ? {trafficLightPosition: {x: 12, y: 16}} : {titleBarOverlay: {
          color: color.panel, symbolColor: color.ink, height: 48}}),
        // Compile-cache the client bundle on its first run rather than after V8's heat heuristic.
        // The preload also runs, isolated, in the pages a window shows, to relay their drags.
        webPreferences: {nodeIntegration: false, contextIsolation: true, sandbox: true, nodeIntegrationInSubFrames: true, preload: join(app.getAppPath(), 'preload.cjs'), v8CacheOptions: 'bypassHeatCheck',
          additionalArguments: ['--berry-view=' + Buffer.from(JSON.stringify(descriptor)).toString('base64'),
            '--berry-log-level=' + (process.env.BERRY_LOG ?? 'info')]}})
      window.webContents.on('render-process-gone', (_event, details) => log.emit('error', 'renderer.exited', {
        outcome: 'failed', reason: details.reason, exitCode: details.exitCode >= 0 ? details.exitCode : undefined}))
      window.webContents.on('unresponsive', () => log.emit('warn', 'renderer.unresponsive'))
      window.webContents.on('responsive', () => log.emit('info', 'renderer.responsive'))
      return window
    }
    const browserListening = Promise.withResolvers()
    void browserListening.promise.catch(() => {})
    const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT', 'LANG', 'LC_ALL', 'LC_CTYPE', ...backendEnvironmentKeys]
      .flatMap(key => process.env[key] ? [[key, process.env[key]]] : []))
    machine = new DesktopMachine({directory: join(directory, 'machine'), origin: assets.url, artifactId,
      runtime: join(process.resourcesPath, 'runtime'), environment, browserEndpoint: browserListening.promise, changed: () => {
        log.emit(machine.status === 'Failed' ? 'error' : 'info', 'backend.status', {phase: machine.startup.phase, outcome: machine.status})
        resident?.refresh(); presentations?.broadcast('machine:status', machine.startup)
      },
      keyProtection: async (operation, value) => {
        if (!safeStorage.isEncryptionAvailable() || process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') throw new Error('OS key protection is unavailable')
        return operation === 'seal' ? safeStorage.encryptString(Buffer.from(value).toString('base64')) : Buffer.from(safeStorage.decryptString(Buffer.from(value)), 'base64')
      },
      credentialsImported: () => rm(credentials, {force: true}),
      credentials: async () => {
        const selected = credentialEnvironment(process.env)
        if (!selected.OPENROUTER_API_KEY) {
          try {selected.OPENROUTER_API_KEY = safeStorage.decryptString(await readFile(credentials))}
          catch (error) {if (error.code !== 'ENOENT') throw error}
        }
        return selected
      }})
    protocol.handle('berry-machine', request => machine.relay(request, assets.url))
    // An ordinary launch always opens the local machine. Start it before the shell
    // window so the runtime loads meanwhile; the first client request joins this
    // attempt and its outcome. Boot waits for the browser endpoint below.
    let launching = !activations.length && !invalidActivation ? machine.ensure() : undefined
    void launching?.catch(() => {})
    const window = createWindow({id: 'main', dedicated: false})
    // A cold destination keeps the primary shell dormant. Initialize its native
    // document without loading the client or starting an unrelated backend.
    await window.loadURL('about:blank')
    browser = new BrowserHost(window, join(directory, 'browser'))
    browserListening.resolve(await browser.listen().catch(error => {browserListening.reject(error); throw error}))
    presentations = new Presentations({origin: assets.url, file: join(directory, 'views.json'), destination,
      createWindow: descriptor => {
        if (descriptor.id !== 'main') return createWindow(descriptor)
        if (descriptor.bounds) window.setBounds(geometry(descriptor.bounds))
        return window
      },
      disposed: view => browser.detach(view.window), failed: error => log.emit('error', 'presentation.failed', logError(error))})
    await presentations.restore()
    // Only the authenticated top-level renderer may supply bounded diagnostic
    // records. It retains its own run/sequence; no machine authority is exposed.
    const diagnosticRates = new WeakMap()
    ipcMain.handle('app:diagnostic', (event, line) => {
      const view = presentations.trusted(event)
      if (typeof line !== 'string' || line.length > 8192) return false
      const now = performance.now(), prior = diagnosticRates.get(view)
      const rate = prior && now - prior.started < 1000 ? prior : {started: now, count: 0}
      diagnosticRates.set(view, rate)
      if (++rate.count > 128) {
        if (rate.count === 129) log.emit('warn', 'renderer.logging-limited', {capacity: 128})
        return false
      }
      const record = parseLog(line)
      if (!record || record.attributes.service !== 'client') return false
      logging.write({...record, attributes: {...record.attributes, artifactId}})
      return true
    })
    powerMonitor.on('resume', () => presentations.broadcast('app:resume'))
    const local = async operation => {
      try {return {connection: await operation()}}
      catch (error) {return {error: error instanceof Error ? error.message : 'Local machine could not start'}}
    }
    ipcMain.on('machine:observe', event => {
      try {presentations.trusted(event); event.sender.send('machine:status', machine.startup)}
      catch (error) {log.emit('warn', 'renderer.observation-refused', logError(error))}
    })
    ipcMain.handle('machine:connect', event => {
      const view = presentations.trusted(event)
      return local(async () => {
        const pending = launching
        launching = undefined
        if (pending) await pending
        const connection = await machine.ensure(); view.connection = connection; return connection
      })
    })
    ipcMain.handle('view:connection', async event => {
      const view = presentations.trusted(event)
      if (view.connection || !view.target) return view.connection
      // A cold link starts the local backend only if its retained identity matches.
      try {
        const saved = JSON.parse(await readFile(join(directory, 'machine', 'connection.json'), 'utf8'))
        if (saved.machineId === view.target.machineId) {const connection = await machine.ensure(); view.connection = connection; return connection}
      } catch (error) {if (error.code !== 'ENOENT') throw error}
      return null
    })
    ipcMain.handle('view:save', (event, connection, identity) => {
      const view = presentations.trusted(event)
      if (connection !== null) {
        connection = readConnection(connection)
        if (!identity || typeof identity.machineId !== 'string' || !Number.isSafeInteger(identity.generation)) throw new Error('Missing verified machine identity')
      }
      view.connection = connection
      view.identity = connection ? identity : undefined
    })
    ipcMain.handle('view:open', async (event, value) => {
      const source = presentations.trusted(event), target = destination(value)
      if (!source.connection || source.identity?.machineId !== target.machineId || source.identity.generation !== target.generation) throw new Error('Connect to the destination machine before opening another view')
      const {view: _view, ...result} = await presentations.create(target, source.connection)
      return result
    })
    ipcMain.handle('view:close', event => {const view = presentations.trusted(event); if (view.target) view.window.close()})
    ipcMain.handle('view:colors', (event, value) => {
      const view = presentations.trusted(event)
      if (!value || typeof value !== 'object' || !/^#[\da-f]{6}$/i.test(value.background) || !/^#[\da-f]{6}$/i.test(value.foreground)) throw new Error('Invalid window colors')
      view.window.setBackgroundColor(value.background)
      if (process.platform !== 'darwin') view.window.setTitleBarOverlay({color: value.background, symbolColor: value.foreground, height: 48})
    })
    // Shows the connected local machine's working folder, only as a folder: a
    // path that is not a directory is never opened, so nothing can run.
    ipcMain.handle('view:files', async event => {
      const view = presentations.trusted(event), folder = machine.workspace
      if (!folder || !machine.owns(view.connection, view.identity?.machineId)) throw new Error('Files are shown only for the machine on this computer')
      if (!(await stat(folder)).isDirectory()) throw new Error('The working folder is unavailable')
      const failure = await shell.openPath(folder)
      if (failure) throw new Error(failure)
    })
    // A picture answers with its bytes or the reason it has none, which the
    // window shows as it is, without the IPC wrapper's own wording.
    const picture = async (operation, produce) => {
      const started = performance.now()
      try {
        const value = await produce()
        log.emit('info', operation, {outcome: 'completed', durationMs: Math.round(performance.now() - started)})
        return {value}
      } catch (error) {
        log.emit('warn', operation, {outcome: 'failed', durationMs: Math.round(performance.now() - started), ...logError(error)})
        return {error: error instanceof Error ? error.message : 'The picture could not be taken'}
      }
    }
    const bounded = (value, size) => typeof value === 'string' && value.length <= size
    // A page a frame reports: its web address and title.
    const pageOf = value => bounded(value?.url, 8192) && /^https?:/i.test(value.url)
      ? {url: value.url, title: typeof value.title === 'string' ? value.title.slice(0, 200) : ''} : undefined
    // A drag a page in a window hands over (see preload.cjs) reaches that
    // window's own page in its coordinates, with what was dragged.
    ipcMain.on('view:drag', (event, value) => {
      const view = presentations.framed(event)
      if (!view || !value || !['start', 'move', 'end', 'cancel'].includes(value.phase) || !Number.isFinite(value.x) || !Number.isFinite(value.y)) return
      const bounds = view.window.getContentBounds(), zoom = event.sender.getZoomFactor()
      const drag = {phase: value.phase, x: (value.x - bounds.x) / zoom, y: (value.y - bounds.y) / zoom}
      if (value.phase === 'start') {
        if (typeof value.image === 'string' && value.image.length <= 20971520) drag.image = value.image
        else if (typeof value.text === 'string' && value.text.length <= 102400) drag.text = value.text
        else return
        // Dragged text names its page, the element holding it and the text around it.
        const page = pageOf(value.page), quote = value.quote
        if (page && bounded(value.element, 1024) && quote && bounded(quote.exact, 102400) && bounded(quote.before, 64) && bounded(quote.after, 64))
          Object.assign(drag, {page, element: value.element, quote: {before: quote.before, exact: quote.exact, after: quote.after}})
      }
      event.sender.send('view:drag', drag)
    })
    // What a page a window shows in one of its frames, named by the frame's
    // name, shows at a point of its viewport, as that frame's page answers
    // within a bound (see preload.cjs). No answer is not knowing, not a failure.
    const inspections = new Map()
    let inspection = 0
    ipcMain.on('view:inspected', (event, value) => {
      const pending = presentations.framed(event) && Number.isSafeInteger(value?.id) ? inspections.get(value.id) : undefined
      if (!pending || pending.frame !== event.senderFrame) return
      inspections.delete(value.id); clearTimeout(pending.timer)
      const page = pageOf(value)
      pending.resolve({value: page && Number.isFinite(value.scrollX) && Number.isFinite(value.scrollY)
        ? {...page, scrollX: value.scrollX, scrollY: value.scrollY, ...(bounded(value.element, 1024) ? {element: value.element} : {})} : null})
    })
    ipcMain.handle('view:inspect', (event, name, point) => {
      presentations.trusted(event)
      const frame = typeof name === 'string' ? event.sender.mainFrame.frames.find(child => child.name === name) : undefined
      if (!frame || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return {value: null}
      const id = ++inspection
      return new Promise(resolve => {
        inspections.set(id, {frame, resolve, timer: setTimeout(() => {inspections.delete(id); resolve({value: null})}, 2000)})
        frame.send('view:inspect', {id, x: point.x, y: point.y})
      })
    })
    // An image dragged out of a page is read by its address through the
    // desktop's browser, with its session, wherever the page showed it.
    ipcMain.handle('view:image', (event, address) => {
      presentations.trusted(event)
      return picture('fetch.image', () => {
        if (typeof address !== 'string' || address.length > 8192) throw new Error('Drop an image with a bounded web address')
        const url = new URL(address)
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Only images from web pages can be dropped')
        return browser.image(url.href)
      })
    })
    // An area of the window's own page, as the person sees it: CSS pixels in,
    // a PNG at the display's scale out. A minimized window still renders its
    // page for a capture, kept hidden from the page; a hidden window's capture
    // never answers, so it is refused at once. Every capture is bounded.
    ipcMain.handle('view:capture', (event, area) => {
      const view = presentations.trusted(event)
      return picture('capture.area', async () => {
        if (!area || Object.keys(area).sort().join(',') !== 'height,width,x,y'
          || Object.values(area).some(value => !Number.isFinite(value) || value < 0 || value > 16384) || area.width < 1 || area.height < 1) throw new Error('Select an area of the window')
        const minimized = view.window.isMinimized()
        if (!minimized && !view.window.isVisible()) throw new Error('Show the window to capture an area of it')
        const zoom = event.sender.getZoomFactor(), scaled = value => Math.round(value * zoom)
        let timer
        try {
          const image = await Promise.race([event.sender.capturePage({x: scaled(area.x), y: scaled(area.y), width: Math.max(1, scaled(area.width)), height: Math.max(1, scaled(area.height))}, {stayHidden: minimized}),
            new Promise((_resolve, reject) => {timer = setTimeout(() => reject(new Error('The area could not be captured in time')), 10000)})])
          if (image.isEmpty()) throw new Error('The area could not be captured')
          return image.toPNG()
        } finally {clearTimeout(timer)}
      })
    })
    ipcMain.handle('view:external', async (event, value) => {
      presentations.trusted(event)
      if (typeof value !== 'string' || value.length > 8192) throw new Error('Select a bounded external web address')
      const url = new URL(value)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('External links require a web address without credentials')
      await shell.openExternal(url.href)
    })
    const notices = new Set()
    ipcMain.handle('notifications:show', (event, value) => {
      presentations.trusted(event)
      if (!value || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 128
        || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 8192) throw new Error('Invalid notification text')
      if (!Notification.isSupported()) return false
      const notice = new Notification({title: value.title, body: value.text})
      notices.add(notice)
      notice.once('close', () => notices.delete(notice))
      notice.once('failed', () => notices.delete(notice))
      notice.once('click', () => {notices.delete(notice); resident?.open()})
      notice.show()
      return true
    })
    ipcMain.handle('view:shortcut', async (event, value) => {
      const view = presentations.trusted(event), target = destination(value)
      if (view.identity?.machineId !== target.machineId || view.identity.generation !== target.generation) throw new Error('Shortcut belongs to another machine')
      const extension = {win32: 'lnk', darwin: 'webloc', linux: 'desktop'}[process.platform]
      if (!extension) return {status: 'unsupported'}
      const result = await dialog.showSaveDialog(view.window, {title: 'Save agent shortcut', defaultPath: join(app.getPath('desktop'), `Berry agent.${extension}`),
        filters: [{name: 'Agent shortcut', extensions: [extension]}]})
      if (result.canceled || !result.filePath || view.window.isDestroyed()) return {status: 'cancelled'}
      const link = destinationURL(target)
      if (process.platform === 'win32') {
        if (!shell.writeShortcutLink(result.filePath, {target: process.execPath, args: `"${link}"`, description: 'Open an agent in Berry'})) throw new Error('Could not save the agent shortcut')
      } else await writeFile(result.filePath, shortcutContent(process.platform, process.execPath, link), {mode: 0o700})
      return {status: 'presented', placement: 'independent'}
    })
    ipcMain.handle('app:start-at-login', (event, value) => {
      presentations.trusted(event)
      if (!['win32', 'darwin'].includes(process.platform)) throw new Error('Starting at sign-in is not available on this system')
      if (value !== undefined) {
        if (typeof value !== 'boolean') throw new Error('Invalid start at sign-in setting')
        app.setLoginItemSettings({openAtLogin: value, ...(process.platform === 'win32' ? {args: loginArgs} : {})})
      }
      return loginItem().openAtLogin
    })
    ipcMain.handle('browser:present', (event, bounds) => {
      const view = presentations.trusted(event)
      if (bounds !== null && !machine.owns(view.connection, view.identity?.machineId)) throw new Error('Embedded browser belongs to the local machine, not this connection')
      browser.present(bounds, view.window)
    })
    ipcMain.handle('browser:still', event => {
      const view = presentations.trusted(event)
      if (!machine.owns(view.connection, view.identity?.machineId)) throw new Error('Embedded browser belongs to the local machine, not this connection')
      return picture('capture.browser', () => browser.still(view.window))
    })
    ipcMain.handle('machine:reopen', (event, machineId) => {
      const view = presentations.trusted(event)
      // The host-issued local connection also identifies a signed-out window;
      // account setup must not read the protected workspace to reopen its host.
      if (!machine.owns(view.connection, machineId)) throw new Error('Reopen belongs to another machine')
      return local(async () => {const connection = await machine.reopen(machineId); view.connection = connection; return connection})
    })
    resident = new Resident({app, window, Tray, Menu, machine, icon: icon.resize({width: process.platform === 'darwin' ? 18 : 32}),
      present: () => presentations.create(undefined),
      failed: error => log.emit('error', 'backend.failed', logError(error))})
    installApplicationMenu(Menu, process.platform, () => resident.open())
    // An explicitly isolated profile must not replace the user's OS association.
    if (app.isPackaged && !profile) app.setAsDefaultProtocolClient('berry')
    activate = async target => {
      const result = await presentations.create(target, presentations.connectionFor(target))
      if (result.status === 'failed') throw new Error(result.message)
    }
    if (!activations.length && !invalidActivation && !background()) {
      const primary = await presentations.create(undefined)
      if (primary.status === 'failed') throw new Error(primary.message)
    }
    for (const target of activations.splice(0)) await activate(target)
    if (invalidActivation) dialog.showErrorBox('Could not open agent link', invalidActivation)
    log.emit('info', 'desktop.ready')
  }).catch(error => {
    logging?.log.scope('desktop').emit('error', 'desktop.failed', logError(error))
    dialog.showErrorBox('Berry could not start', error.message)
    app.quit()
  })
}
