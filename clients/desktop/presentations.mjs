import {randomUUID} from 'node:crypto'
import {readFile, writeFile, rename} from 'node:fs/promises'

// Native handles belong here; machine work never does. The shared codec is
// supplied by the desktop entry so this owner can also be tested without Electron.
export class Presentations {
  #options
  #views = new Map()
  #saved = new Map()
  #writes = Promise.resolve()
  #closed = false

  constructor(options) { this.#options = options }
  async restore() {
    try {
      const saved = JSON.parse(await readFile(this.#options.file, 'utf8'))
      if (!Array.isArray(saved)) throw new Error('Invalid saved presentations')
      for (const item of saved) {
        const target = item.id === 'main' && item.target === undefined ? undefined : this.#options.destination(item.target)
        if (typeof item.id !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(item.id)) throw new Error('Invalid saved view identity')
        const bounds = item.bounds && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(item.bounds[key]))
          && item.bounds.width > 0 && item.bounds.height > 0 ? item.bounds : undefined
        this.#saved.set(target ? JSON.stringify(target) : 'main', {id: item.id, target, bounds})
      }
    } catch (error) { if (error.code !== 'ENOENT') this.#options.failed(error) }
  }
  #persist() {
    // A saved view may own an unconfirmed delivery. Do not evict its identity
    // merely because more destinations have been opened since then.
    const content = JSON.stringify([...this.#saved.values()])
    this.#writes = this.#writes.catch(() => {}).then(async () => {
      await writeFile(this.#options.file + '.tmp', content, {mode: 0o600})
      await rename(this.#options.file + '.tmp', this.#options.file)
    }).catch(error => this.#options.failed(error))
  }
  trusted(event) {
    if (!event.sender || event.sender.isDestroyed()) throw new Error('Untrusted desktop request')
    const view = this.#views.get(event.sender.id)
    if (!view || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame
      || new URL(event.senderFrame.url).origin !== this.#options.origin) throw new Error('Untrusted desktop request')
    return view
  }
  // The view whose own subframe sent a message, which only its relayed drags
  // and its answers to the view's inspections may.
  framed(event) {
    const view = event.sender && !event.sender.isDestroyed() ? this.#views.get(event.sender.id) : undefined
    const frame = event.senderFrame
    return view && frame && frame !== event.sender.mainFrame && frame.top === event.sender.mainFrame
      && new URL(event.sender.mainFrame.url).origin === this.#options.origin ? view : undefined
  }
  broadcast(channel, value) {
    for (const view of this.#views.values()) if (!view.window.isDestroyed() && !view.window.webContents.isDestroyed()) view.window.webContents.send(channel, value)
  }
  async create(target, connection = null, reuse = true, foreground = true) {
    if (this.#closed) return {status: 'cancelled'}
    const selected = target === undefined ? undefined : this.#options.destination(target)
    const key = selected ? JSON.stringify(selected) : 'main'
    const previous = reuse && [...this.#views.values()].find(view => view.key === key)
    if (previous) {
      if (foreground) { if (previous.window.isMinimized()) previous.window.restore(); previous.window.show(); previous.window.focus() }
      return {status: 'reused', placement: selected ? 'independent' : 'main', view: previous}
    }
    const id = selected ? (reuse ? this.#saved.get(key)?.id : undefined) ?? randomUUID() : 'main'
    const descriptor = {id, dedicated: !!selected, ...(selected ? {destination: selected} : {}), bounds: this.#saved.get(key)?.bounds}
    const window = this.#options.createWindow(descriptor)
    const sender = window.webContents
    const senderId = sender.id
    const view = {id, window, key, target: selected, connection}
    this.#views.set(senderId, view)
    const retain = () => {
      if (window.isDestroyed()) return
      this.#saved.delete(key)
      this.#saved.set(key, {id, target: selected, bounds: window.getNormalBounds()})
      this.#persist()
    }
    let geometry
    const changed = () => {clearTimeout(geometry); geometry = setTimeout(retain, 200)}
    window.on('resize', changed); window.on('move', changed)
    retain()
    if (process.platform !== 'darwin') window.setMenu(null)
    sender.setWindowOpenHandler(() => ({action: 'deny'}))
    sender.on('will-navigate', (event, url) => { if (new URL(url).origin !== this.#options.origin) event.preventDefault() })
    // A cross-origin iframe's load event cannot prove that Chromium admitted
    // the document. Report native failures to this view without weakening CSP.
    sender.on('did-fail-load', (_event, code, message, url, mainFrame) => {
      if (mainFrame || code === -3 || sender.isDestroyed()) return
      try {
        if (new URL(sender.getURL()).origin !== this.#options.origin) return
        sender.send('view:frame-failure', {url, code, message})
      } catch { /* A closing view has no trusted renderer to notify. */ }
    })
    // BrowserAudio requests capture only after an explicit connection and host
    // claim. No prior permission check grants capture or embedded-frame access.
    sender.session.setPermissionCheckHandler(() => false)
    sender.session.setPermissionRequestHandler((contents, permission, callback, details) => {
      let allowed = false
      try {
        if (!this.#closed && permission === 'media' && details.isMainFrame === true
          && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'
          && new URL(details.requestingUrl).origin === this.#options.origin) {
          this.trusted({sender: contents, senderFrame: contents.mainFrame})
          allowed = true
        }
      } catch { /* Unknown frames and malformed requests retain denial. */ }
      callback(allowed)
    })
    window.on('close', event => {clearTimeout(geometry); retain(); if (!event?.defaultPrevented) this.#options.disposed?.(view)})
    window.once('closed', () => {
      clearTimeout(geometry)
      this.#views.delete(senderId)
      this.#options.disposed?.(view)
    })
    sender.on('render-process-gone', () => { if (!window.isDestroyed()) window.setTitle('Berry · View interrupted') })
    try {
      await window.loadURL(this.#options.origin)
      if (window.isDestroyed() || !this.#views.has(senderId)) return {status: 'cancelled'}
      if (foreground) window.show()
      return {status: 'presented', placement: selected ? 'independent' : 'main', view}
    } catch (error) {
      if (window.isDestroyed() || !this.#views.has(senderId)) return {status: 'cancelled'}
      this.#options.disposed?.(view)
      window.destroy()
      return {status: 'failed', message: error instanceof Error ? error.message : 'Could not open view'}
    }
  }
  connectionFor(target) {
    const selected = this.#options.destination(target)
    return [...this.#views.values()].find(view => view.identity?.machineId === selected.machineId
      && view.identity.generation === selected.generation && view.connection)?.connection ?? null
  }
  async close() {
    this.#closed = true
    for (const view of [...this.#views.values()]) if (!view.window.isDestroyed()) {
      this.#options.disposed?.(view)
      view.window.destroy()
    }
    await this.#writes
  }
}
