import { BrowserWindow, WebContentsView, session, Menu } from 'electron'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { BrowserDownloads } from './browser-downloads.mjs'
import { WebSocketServer } from 'ws'

// Only these unprivileged guest targets are exposed to Playwright. Never enable
// Electron's process-wide debugging endpoint: it also exposes the app renderer.
export class BrowserHost {
  #window
  #primary
  #observed = new WeakSet()
  #session
  #renderWindow
  #http = createServer((_request, response) => { response.writeHead(404); response.end() })
  #sockets = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
  #wire
  #tabs = new Map()
  #opening = new Set()
  #active
  #bounds
  #attach = false
  #closed = false
  #downloads
  #path = '/' + randomBytes(32).toString('hex')

  static configure(app) {
    if (app.isReady()) throw new Error('Configure the guest browser before Electron is ready')
    const feature = 'CDPScreenshotNewSurface'
    if (app.commandLine.getSwitchValue('disable-features').split(',').includes(feature)) {
      throw new Error(`${feature} is required for native guest screenshots`)
    }
    // Playwright enables this Chromium path in its own launcher. Attaching to
    // Electron does not: the older path can hang on native child surfaces.
    const features = new Set(app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean))
    features.add(feature)
    app.commandLine.appendSwitch('enable-features', [...features].join(','))
  }

  constructor(window, profile) {
    this.#window = this.#primary = window
    this.#session = session.fromPath(profile)
    this.#downloads = new BrowserDownloads(this.#session, event => this.#send(event), page =>
      this.#wire && [...this.#tabs.values()].find(tab => tab.view.webContents === page))
    this.#session.setPermissionRequestHandler((_page, _permission, callback) => callback(false))
    this.#session.setPermissionCheckHandler(() => false)
    this.#session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !/^(https?|wss?|data|blob|about):/.test(details.url) })
    })
    this.#http.on('upgrade', (request, socket, head) => {
      if (request.url !== this.#path || request.headers.origin || this.#wire || this.#closed) { socket.destroy(); return }
      this.#sockets.handleUpgrade(request, socket, head, wire => this.#connect(wire))
    })
    this.#watch(window)
  }

  async listen() {
    await new Promise((resolve, reject) => { this.#http.once('error', reject); this.#http.listen(0, '127.0.0.1', resolve) })
    return `ws://127.0.0.1:${this.#http.address().port}${this.#path}`
  }

  #watch(window) {
    if (this.#observed.has(window)) return
    this.#observed.add(window)
    // In-page routing retains the renderer and its mount. Only replacement of
    // the owning document invalidates its native guest bounds.
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) this.present(null, window) })
    for (const event of ['show', 'hide', 'minimize', 'restore']) window.on(event, () => {if (this.#window === window) this.#layout()})
  }

  detach(window) {
    if (this.#window !== window || this.#closed) return
    this.#bounds = undefined
    this.#layout()
    this.#window = this.#primary
  }

  present(bounds, window = this.#primary) {
    if (bounds !== null && (!bounds || Object.keys(bounds).sort().join(',') !== 'height,width,x,y'
      || Object.values(bounds).some(value => !Number.isFinite(value) || value < 0 || value > 16384))) {
      throw new Error('Invalid browser view bounds')
    }
    if (this.#closed || window.isDestroyed()) return
    if (bounds === null && window !== this.#window) return
    if (bounds && window !== this.#window) {
      if (this.#bounds && !this.#window.isDestroyed() && this.#window.isVisible() && !this.#window.isMinimized()) {
        throw new Error('Browser is displayed in another window. Close its browser dock before moving it here.')
      }
      this.#watch(window)
      this.#window = window
    }
    if (bounds) {
      const [width, height] = this.#window.getContentSize()
      const zoom = this.#window.webContents.getZoomFactor()
      const x = Math.min(width, Math.round(bounds.x * zoom)), y = Math.min(height, Math.round(bounds.y * zoom))
      this.#bounds = { x, y, width: Math.max(0, Math.min(width - x, Math.round(bounds.width * zoom))),
        height: Math.max(0, Math.min(height - y, Math.round(bounds.height * zoom))) }
    } else this.#bounds = undefined
    this.#layout()
  }

  // A still of the page shown in the dock, so a selection can be drawn over it
  // while the native page is hidden. Only a shown page is captured: a hidden
  // guest's capture can hang.
  async still(window) {
    const tab = this.#active
    if (this.#closed || window !== this.#window || !tab || tab.owner !== this.#window || !this.#bounds
      || window.isDestroyed() || !window.isVisible() || window.isMinimized()) throw new Error('The browser page is not shown')
    let timer
    try {
      const image = await Promise.race([tab.view.webContents.capturePage(),
        new Promise((_resolve, reject) => {timer = setTimeout(() => reject(new Error('The browser page could not be captured in time')), 10000)})])
      if (image.isEmpty()) throw new Error('The browser page could not be captured')
      return image.toPNG()
    } finally {clearTimeout(timer)}
  }

  // An image a page shows, read with this browser's session: its bytes and media type.
  async image(url) {
    if (this.#closed) throw new Error('The browser is closed')
    const response = await this.#session.fetch(url, {signal: AbortSignal.timeout(15000)})
    const mediaType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!response.ok || !mediaType.startsWith('image/')) {
      await response.body?.cancel()
      throw new Error(response.ok ? 'The dropped address is not an image' : `The image could not be read (${response.status})`)
    }
    if (Number(response.headers.get('content-length')) > 16777216) {await response.body?.cancel(); throw new Error('The image is larger than 16 MiB')}
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > 16777216) throw new Error('The image is larger than 16 MiB')
    return {bytes, mediaType}
  }

  #layout() {
    if (this.#closed) return
    for (const tab of this.#tabs.values()) {
      const presented = tab === this.#active && !!this.#bounds?.width && !!this.#bounds?.height
      const visible = presented && !this.#window.isDestroyed() && this.#window.isVisible() && !this.#window.isMinimized()
      const bounds = presented ? this.#bounds : tab.view.getBounds()
      // Hiding a previously shown native owner can stop its compositor even
      // with backgroundThrottling disabled. Keep the same live guests attached
      // to an initially hidden render owner. It is never shown or focused, and
      // only the presented guest moves into the user's real native dock.
      if (!visible) this.#renderWindow ??= new BrowserWindow({show: false, width: 1280, height: 800,
        focusable: false, skipTaskbar: true,
        webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false,
          backgroundThrottling: false, paintWhenInitiallyHidden: true}})
      const owner = visible ? this.#window : this.#renderWindow
      if (tab.owner !== owner) {
        tab.owner.contentView.removeChildView(tab.view)
        owner.contentView.addChildView(tab.view)
        tab.owner = owner
      }
      tab.view.setBounds(visible ? bounds : {...bounds, x: 0, y: 0})
      tab.view.setVisible(true)
    }
  }

  async #create() {
    if (this.#closed || this.#tabs.size + this.#opening.size >= 24) throw new Error('Browser tab limit reached')
    const view = new WebContentsView({ webPreferences: { session: this.#session,
      nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } })
    const page = view.webContents, owner = this.#window
    const finished = Promise.withResolvers()
    const opening = {view, finished: finished.promise}
    this.#opening.add(opening)
    let admitted = false, attached = false
    const active = () => {
      if (this.#closed || page.isDestroyed() || owner.isDestroyed()) throw new Error('Browser guest opening was closed')
    }
    try {
      // Electron 44's native dialog manager opens a window-modal message box even
      // when CDP owns the response, and does not implement CDP's UI cleanup hook.
      // Keep Chromium's real pending dialog and let the connected driver answer
      // it. Do not auto-accept, replace window.confirm, or block the user's shell.
      // This version-pinned bridge is confined to our unprivileged guest pages.
      const nativeDialogs = page.listeners('-run-dialog')
      if (nativeDialogs.length !== 1) {
        throw new Error('Unsupported Electron guest dialog handler')
      }
      page.removeListener('-run-dialog', nativeDialogs[0])
      const dialogs = new Set()
      const dismissDialogs = () => {
        const pending = [...dialogs]
        dialogs.clear()
        for (const answer of pending) answer(false, '')
      }
      page.on('-run-dialog', (_info, answer) => {
        if (!this.#wire) answer(false, '')
        else dialogs.add(answer)
      })
      page.on('-cancel-dialogs', dismissDialogs)
      page.debugger.on('detach', dismissDialogs)
      view.setBounds({ x: 0, y: 0, width: 1280, height: 800 })
      view.setVisible(false)
      owner.contentView.addChildView(view)
      attached = true
      const allowed = url => url === 'about:blank' || /^https?:/.test(url)
      page.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault() })
      page.setWindowOpenHandler(({ url }) => {
        if (allowed(url)) void page.loadURL(url).catch(() => {})
        return { action: 'deny' }
      })
      page.on('context-menu', (_event, params) => {
        const template = params.isEditable ? [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' },
          { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] : [{ role: 'copy', enabled: !!params.selectionText }]
        Menu.buildFromTemplate(template).popup({ window: this.#window })
      })
      await page.loadURL('about:blank')
      active()
      await this.#debugger(page)
      active()
      const { targetInfo } = await page.debugger.sendCommand('Target.getTargetInfo')
      active()
      const { frameTree } = await page.debugger.sendCommand('Page.getFrameTree')
      active()
      const tab = { view, owner, id: targetInfo.targetId, frameId: frameTree.frame.id,
        session: `page-${targetInfo.targetId}`, children: new Set(), dismissDialogs }
      this.#tabs.set(tab.id, tab)
      this.#active ??= tab
      page.debugger.on('message', (_event, method, params, sessionId) => {
        if (method === 'Page.javascriptDialogClosed') dialogs.clear()
        if (method === 'Page.frameNavigated' && !sessionId && !params.frame.parentId) tab.frameId = params.frame.id
        if (method === 'Target.attachedToTarget') tab.children.add(params.sessionId)
        if (method === 'Target.detachedFromTarget') tab.children.delete(params.sessionId)
        this.#send({ method, params, sessionId: sessionId || tab.session })
      })
      page.once('destroyed', () => {
        dialogs.clear()
        this.#tabs.delete(tab.id)
        if (this.#active === tab) this.#active = this.#tabs.values().next().value
        if (!tab.owner.isDestroyed()) tab.owner.contentView.removeChildView(view)
        this.#send({ method: 'Target.detachedFromTarget', params: { sessionId: tab.session, targetId: tab.id } })
        this.#layout()
      })
      if (this.#attach) this.#attached(tab)
      this.#layout()
      admitted = true
      return tab
    } finally {
      try {
        if (!admitted) {
          try {if (attached && !owner.isDestroyed()) owner.contentView.removeChildView(view)}
          finally {if (!page.isDestroyed()) page.close({waitForBeforeUnload: false})}
        }
      } finally {
        this.#opening.delete(opening)
        finished.resolve()
      }
    }
  }

  #info(tab) {
    return { targetId: tab.id, type: 'page', title: tab.view.webContents.getTitle(),
      url: tab.view.webContents.getURL(), browserContextId: 'guest', attached: true, canAccessOpener: false }
  }
  #attached(tab) {
    this.#send({ method: 'Target.attachedToTarget', params: { sessionId: tab.session, targetInfo: this.#info(tab), waitingForDebugger: false } })
  }
  #send(value) {
    if (!this.#wire || this.#wire.readyState !== 1) return
    if (this.#wire.bufferedAmount > 16 * 1024 * 1024) this.#wire.terminate()
    else this.#wire.send(JSON.stringify(value))
  }

  async #debugger(page) {
    if (page.debugger.isAttached()) page.debugger.detach()
    page.debugger.attach('1.3')
    // Own focus emulation even for drivers using noDefaults. Hidden guests
    // otherwise stop animation frames and ordinary actionability checks hang.
    // Never focus or show the user's window. Reapply after driver reconnect.
    await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {enabled: true})
  }

  #connect(wire) {
    this.#wire = wire
    // A replacement driver needs fresh Runtime/Network enable events for pages
    // retained after a backend disconnect. The guests themselves remain alive.
    const ready = Promise.all([...this.#tabs.values()].map(async tab => {
      await this.#debugger(tab.view.webContents)
      tab.children.clear()
    }))
    void ready.catch(() => wire.terminate())
    let pending = 0
    wire.on('error', () => wire.terminate())
    wire.on('close', () => {
      if (this.#wire === wire) {
        this.#wire = undefined; this.#attach = false
        this.#downloads.disconnect()
        for (const tab of this.#tabs.values()) tab.dismissDialogs()
      }
    })
    wire.on('message', bytes => {
      let command
      try { command = JSON.parse(bytes.toString()) } catch { wire.close(1003); return }
      if (!command || !Number.isSafeInteger(command.id) || typeof command.method !== 'string') { wire.close(1003); return }
      const reply = value => { if (this.#wire === wire) this.#send({ id: command.id, ...(command.sessionId ? { sessionId: command.sessionId } : {}), ...value }) }
      if (pending >= 64) { reply({ error: { code: -32000, message: 'Browser command limit reached' } }); return }
      pending++
      let timer
      void Promise.race([ready.then(() => this.#command(command)), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Browser command timed out')), 30000)
      })]).then(result => reply({ result }), error => reply({ error: { code: -32000, message: error.message } }))
        .finally(() => { pending--; clearTimeout(timer) })
    })
  }

  async #command({ method, params = {}, sessionId }) {
    if (sessionId) {
      const tab = [...this.#tabs.values()].find(tab => tab.session === sessionId || tab.children.has(sessionId))
      if (!tab) throw new Error('Browser session is no longer available')
      const page = tab.view.webContents
      if (method === 'Page.bringToFront') { this.#active = tab; this.#layout(); return {} }
      if (method === 'Page.close') { page.close({ waitForBeforeUnload: false }); return {} }
      if (method.startsWith('Browser.') || method.startsWith('Target.') && !['Target.setAutoAttach', 'Target.detachFromTarget', 'Target.getTargetInfo'].includes(method)) {
        throw new Error('Command is outside the guest browser')
      }
      return page.debugger.sendCommand(method, params, sessionId === tab.session ? undefined : sessionId)
    }
    if (method === 'Browser.getVersion') {
      return { protocolVersion: '1.3', product: `Chrome/${process.versions.chrome}`, revision: '',
        userAgent: this.#session.getUserAgent(), jsVersion: process.versions.v8 }
    }
    if (method === 'Browser.setDownloadBehavior') {
      this.#downloads.configure(params)
      return {}
    }
    if (method === 'Browser.cancelDownload') {
      this.#downloads.cancel(params)
      return {}
    }
    if (method === 'Target.setAutoAttach') {
      this.#attach = !!params.autoAttach
      if (this.#attach) for (const tab of this.#tabs.values()) this.#attached(tab)
      return {}
    }
    if (method === 'Target.getTargetInfo') {
      if (params.targetId) {
        const tab = this.#tabs.get(params.targetId)
        if (!tab) throw new Error('Unknown browser target')
        return { targetInfo: this.#info(tab) }
      }
      return { targetInfo: { targetId: 'browser', type: 'browser', title: '', url: '', attached: true } }
    }
    if (method === 'Target.getTargets') return { targetInfos: [...this.#tabs.values()].map(tab => this.#info(tab)) }
    if (method === 'Target.createTarget') {
      if (params.url !== 'about:blank' || params.browserContextId) throw new Error('Create an empty guest tab in the default context')
      return { targetId: (await this.#create()).id }
    }
    if (method === 'Target.closeTarget') {
      const tab = this.#tabs.get(params.targetId)
      if (!tab) throw new Error('Unknown browser target')
      tab.view.webContents.close({ waitForBeforeUnload: false })
      return { success: true }
    }
    throw new Error(`Unsupported guest browser command: ${method}`)
  }

  async close() {
    this.#closed = true
    this.#downloads.close()
    const opening = [...this.#opening]
    for (const {view} of opening) if (!view.webContents.isDestroyed()) view.webContents.close({waitForBeforeUnload: false})
    for (const tab of [...this.#tabs.values()]) tab.view.webContents.close({ waitForBeforeUnload: false })
    this.#renderWindow?.destroy()
    this.#wire?.terminate()
    this.#sockets.close()
    await new Promise(resolve => this.#http.close(resolve))
    await Promise.all(opening.map(item => item.finished))
    await this.#session.cookies.flushStore()
  }
}
