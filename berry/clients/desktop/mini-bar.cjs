/** The call or the recording as a window of its own while Berry's window is out of sight: the same row the chat
 * header shows, floating above everything, shaped by its component (a transparent frameless window sized to the
 * pill, nothing painted outside it), dragged by its body, remembering where it was. The session lives in the main
 * page; this window is its mirror through main, which alone decides when it shows: a session stands and the person
 * cannot see the main window. */
const CONTROLS = ["mute", "unmute", "stop", "open"]
const MIN_SIDE = 40, MAX_SIDE = 1200
const EDGE = 16

const int = value => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined)

/** What the main page says of its session, or null for none; undefined when the words are not a session's. */
const mirrorOf = raw => {
  if (raw === null) return null
  if (typeof raw !== "object") return undefined
  const word = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit
  if (!["call", "recording"].includes(raw.kind) || !word(raw.title, 64) || !word(raw.connectingWords, 64) || !word(raw.stopLabel, 64)) return undefined
  if (!["connecting", "active"].includes(raw.phase) || typeof raw.muted !== "boolean") return undefined
  const began = int(raw.began)
  return { kind: raw.kind, title: raw.title, connectingWords: raw.connectingWords, stopLabel: raw.stopLabel, phase: raw.phase, muted: raw.muted, ...(began === undefined ? {} : { began }) }
}

class MiniBar {
  #options
  #window
  #session = null
  #size = { width: 360, height: 76 }
  #position

  /** options: BrowserWindow, screen, platform, preload, url, state {read(), write(position)}, attention(), anchor(), control(action) */
  constructor(options) {
    this.#options = options
    const stored = options.state.read()
    const x = int(stored?.x), y = int(stored?.y)
    this.#position = x === undefined || y === undefined ? undefined : { x, y }
  }

  owns(contents) { return this.#alive() && this.#window.webContents === contents }
  get shown() { return this.#alive() && this.#window.isVisible() }
  #alive() { return this.#window !== undefined && !this.#window.isDestroyed() }

  /** The main page's session as it stands, or null: relayed to the bar's page, and the bar shown or hidden by it. */
  session(mirror) {
    this.#session = mirror
    if (this.#alive()) this.#window.webContents.send("media:session", mirror)
    this.refresh()
  }

  /** The bar's page has mounted and asks for the session it may have missed while loading. */
  ready(contents) { if (this.owns(contents)) contents.send("media:session", this.#session) }

  /** Shown while a session stands and the person cannot see the main window; hidden otherwise. */
  refresh() {
    if (this.#session !== null && !this.#options.attention()) this.#show()
    else this.#hide()
  }

  /** The pill's own size, with its shadow's room: the window takes exactly that. */
  size(raw) {
    const width = int(raw?.width), height = int(raw?.height)
    if (width === undefined || height === undefined || width < MIN_SIDE || height < MIN_SIDE || width > MAX_SIDE || height > MAX_SIDE) return
    this.#size = { width, height }
    if (this.#alive()) this.#window.setBounds({ ...this.#place(), width, height })
  }

  /** The pointer over the pill takes the clicks; over the transparent room around it they pass through. */
  hover(inside) { if (this.#alive()) this.#window.setIgnoreMouseEvents(!inside, { forward: true }) }

  control(action) { if (CONTROLS.includes(action)) this.#options.control(action) }

  close() {
    if (this.#alive()) this.#window.destroy()
    this.#window = undefined
  }

  #show() {
    if (!this.#alive()) this.#window = this.#create()
    if (this.#window.isVisible()) return
    this.#window.setBounds({ ...this.#place(), ...this.#size })
    this.#window.showInactive()
  }

  #hide() { if (this.shown) this.#window.hide() }

  #create() {
    const { BrowserWindow, platform, preload, url } = this.#options
    const window = new BrowserWindow({
      width: this.#size.width, height: this.#size.height, show: false, frame: false, transparent: true, backgroundColor: "#00000000",
      hasShadow: false, resizable: false, movable: true, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, title: "Berry",
      // A non-activating panel on macOS: it floats over full-screen apps and every space and never takes the focus
      // from what the person is doing.
      ...(platform === "darwin" ? { type: "panel", hiddenInMissionControl: true } : {}),
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload, backgroundThrottling: false },
    })
    // Above everything: over the Dock and full-screen apps on macOS, over the taskbar elsewhere. Wayland offers no
    // always-on-top at all; there the bar is an ordinary window.
    window.setAlwaysOnTop(true, platform === "darwin" ? "screen-saver" : "pop-up-menu")
    if (platform !== "win32") window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    window.on("moved", () => {
      const bounds = window.getBounds()
      this.#position = { x: bounds.x, y: bounds.y }
      this.#options.state.write(this.#position)
    })
    window.on("closed", () => { this.#window = undefined })
    void window.loadURL(url)
    return window
  }

  /** Where it last stood, kept on the screen it is on; at first, the top right corner of the main window's display. */
  #place() {
    const { screen, anchor } = this.#options
    const size = this.#size
    const wanted = this.#position ?? (() => {
      const area = screen.getDisplayMatching(anchor()).workArea
      return { x: area.x + area.width - size.width - EDGE, y: area.y + EDGE }
    })()
    const area = screen.getDisplayMatching({ ...wanted, ...size }).workArea
    return {
      x: Math.min(Math.max(wanted.x, area.x), Math.max(area.x, area.x + area.width - size.width)),
      y: Math.min(Math.max(wanted.y, area.y), Math.max(area.y, area.y + area.height - size.height)),
    }
  }
}

module.exports = { MiniBar, mirrorOf }
