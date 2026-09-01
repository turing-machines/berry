// The desktop shell, the legacy's canon: hosts the exported universal
// web client and nothing more — one codebase serves web, mobile and
// this window; the shell gives it a native frame and a clean origin.
//
// THE THIN FRAME: the OS title bar hides, the client's own header
// (marked as the drag region in the bundle) stands as the top, and only
// the native caption buttons remain — painted with the appearance the
// client REPORTS over chrome:theme. The colors are NOT the shell's to
// know: the client hands its resolved appearance (scheme + chrome colors
// from the one palette) and the shell paints verbatim — until the first
// report it wears its two BOOT literals, guessed by the system.
const { app, BrowserWindow, ipcMain, nativeTheme, net, protocol, screen, session, shell, webContents } = require("electron")
const fs = require("node:fs")
const path = require("node:path")
const { pathToFileURL } = require("node:url")
const { externalHttpUrl } = require("./external-url.cjs")

// berry://app is an origin no web page can bear, so the server's endpoint can
// grant it structurally instead of by list.
protocol.registerSchemesAsPrivileged([
  { scheme: "berry", privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

const RENDERER = path.join(__dirname, "renderer")

/** The client header stands ~38 CSS px; the caption strip matches so the
 * buttons sit on the header. */
const OVERLAY_HEIGHT = 38

/** The shell's boot guess before the client reports — boot colors, NOT a
 * design system: the reported appearance replaces them, never derives here. */
const BOOT_CHROME = {
  light: { scheme: "light", background: "#ffffff", ink: "#5b6270" },
  dark: { scheme: "dark", background: "#1b2029", ink: "#aab3c0" },
}

const overlayColors = (appearance) => ({ color: appearance.background, symbolColor: appearance.ink, height: OVERLAY_HEIGHT })

/** The tolerant ipc reader: a real color scheme and two plausible color strings
 * cross — junk has no representation. `mode` is the user's CHOICE
 * (Electron's own three-state canon: system | light | dark); an absent
 * or foreign mode falls back to the resolved scheme. */
const chromeAppearanceOf = (raw) => {
  if (typeof raw !== "object" || raw === null) return undefined
  const held = raw
  if (held.scheme !== "light" && held.scheme !== "dark") return undefined
  const color = (value) => typeof value === "string" && value.length > 0 && value.length <= 64
  if (!color(held.background) || !color(held.ink)) return undefined
  const mode = held.mode === "system" || held.mode === "light" || held.mode === "dark" ? held.mode : held.scheme
  return { scheme: held.scheme, background: held.background, ink: held.ink, mode }
}

// WINDOW STATE: where the window stood — an eye preference, tolerant
// and BOUNDED on the way back (a garbage rectangle must not open the
// window off every display; the restore clamps against the real screen).
const stateFile = () => path.join(app.getPath("userData"), "window-state.json")
const readWindowState = () => {
  const fallback = { width: 1280, height: 860, maximized: false }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(stateFile(), "utf8"))
  } catch {
    return fallback
  }
  if (typeof parsed !== "object" || parsed === null || parsed.v !== 1) return fallback
  const int = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined)
  const width = int(parsed.width)
  const height = int(parsed.height)
  if (width === undefined || height === undefined || width < 320 || height < 320) return fallback
  const x = int(parsed.x)
  const y = int(parsed.y)
  return { ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }), width, height, maximized: parsed.maximized === true }
}
const saveWindowState = (window) => {
  try {
    const maximized = window.isMaximized()
    const bounds = window.getNormalBounds()
    fs.writeFileSync(stateFile(), JSON.stringify({ v: 1, ...bounds, maximized }))
  } catch {
    /* an eye preference: losing it loses an arrangement, never a fact */
  }
}

app.whenReady().then(() => {
  // The pane guests' persistent partition hosts FOREIGN content — the
  // full permission deny stands, checks included.
  session.fromPartition("persist:attach").setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.fromPartition("persist:attach").setPermissionCheckHandler(() => false)

  protocol.handle("berry", (request) => {
    const url = new URL(request.url)
    const file = url.pathname === "/" || url.pathname === "" || url.pathname === "/memory" ? "/index.html" : decodeURIComponent(url.pathname)
    return net.fetch(pathToFileURL(path.join(RENDERER, file)).toString())
  })

  const stored = readWindowState()
  const area = screen.getDisplayMatching({ x: stored.x ?? 0, y: stored.y ?? 0, width: stored.width, height: stored.height }).workArea
  const width = Math.min(stored.width, area.width)
  const height = Math.min(stored.height, area.height)
  const placed = stored.x !== undefined && stored.y !== undefined
  const x = placed ? Math.min(Math.max(stored.x, area.x), area.x + area.width - width) : undefined
  const y = placed ? Math.min(Math.max(stored.y, area.y), area.y + area.height - height) : undefined

  const boot = nativeTheme.shouldUseDarkColors ? BOOT_CHROME.dark : BOOT_CHROME.light
  const win = new BrowserWindow({
    width,
    height,
    ...(x === undefined || y === undefined ? {} : { x, y }),
    title: "Berry",
    backgroundColor: boot.background,
    autoHideMenuBar: true,
    titleBarStyle: "hidden",
    ...(process.platform === "darwin" ? {} : { titleBarOverlay: overlayColors(boot) }),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // THE GUEST LIVES IN THE DOM (the legacy's canon): pane views are
      // <webview> elements the glass renders — OOPIF content that
      // composites INSIDE the page, under the page's own dialogs. The
      // will-attach-webview hook below forces every guest's shape.
      webviewTag: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  })
  if (stored.maximized) win.maximize()

  // Security canon at the guest door: whatever attributes the page
  // wrote on a <webview>, every guest attaches sandboxed, isolated,
  // preload-free, on the persistent attach partition — remote content
  // never inherits an inch of the shell.
  win.webContents.on("will-attach-webview", (_event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.sandbox = true
    webPreferences.contextIsolation = true
    webPreferences.nodeIntegration = false
    params.partition = "persist:attach"
  })

  // THE PANE BRIDGE: for each pane view the glass hosts, bind the
  // machine's HOST wire to one guest webContents and bridge the driving
  // protocol through the guest's own debugger (Chrome DevTools
  // Protocol) — the driver gets exactly one pane, never the glass. The
  // wire carries flat JSON: {id, method, params} down becomes one
  // debugger command answered {id, result}/{id, error}; debugger events
  // go up as {method, params}. Death disconnects both ways.
  const paneBindings = new Map()
  const hostPane = (guest, wireUrl) =>
    new Promise((resolve) => {
      paneBindings.get(wireUrl)?.()
      // a pane never spawns windows: a popup would live outside the
      // dock; target=_blank and window.open navigate the pane itself
      guest.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) void guest.loadURL(url)
        return { action: "deny" }
      })
      try {
        if (!guest.debugger.isAttached()) guest.debugger.attach("1.3")
      } catch (error) {
        resolve({ ok: false, error: `debugger attach failed: ${error instanceof Error ? error.message : String(error)}` })
        return
      }
      const wire = new WebSocket(wireUrl)
      const send = (value) => {
        if (wire.readyState === WebSocket.OPEN) wire.send(JSON.stringify(value))
      }
      const dispose = () => {
        if (paneBindings.get(wireUrl) === dispose) paneBindings.delete(wireUrl)
        try {
          if (guest.isDestroyed() === false && guest.debugger.isAttached()) guest.debugger.detach()
        } catch {}
        try {
          wire.close()
        } catch {}
      }
      guest.debugger.on("message", (_event, method, params) => send({ method, params }))
      guest.debugger.on("detach", dispose)
      guest.once("destroyed", dispose)
      wire.addEventListener("open", () => {
        paneBindings.set(wireUrl, dispose)
        resolve({ ok: true })
      })
      wire.addEventListener("error", () => {
        dispose()
        resolve({ ok: false, error: "the machine's pane wire refused the connection" })
      })
      wire.addEventListener("close", dispose)
      wire.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return
        let command
        try {
          command = JSON.parse(event.data)
        } catch {
          return
        }
        if (typeof command !== "object" || command === null || typeof command.method !== "string") return
        const id = command.id
        guest.debugger
          .sendCommand(command.method, command.params ?? {})
          .then((result) => send({ id, result }))
          .catch((error) => send({ id, error: { message: error instanceof Error ? error.message : String(error) } }))
      })
    })
  ipcMain.handle("pane:host", (event, guestId, wireUrl) => {
    if (event.sender !== win.webContents || typeof guestId !== "number" || typeof wireUrl !== "string" || !/^wss?:\/\//.test(wireUrl)) {
      return { ok: false, error: "refused" }
    }
    // the guest must be a <webview> of the app window itself — an id
    // naming anything else (the app page, a devtools target) never binds
    const guest = webContents.fromId(guestId)
    if (guest === undefined || guest.isDestroyed() || guest.hostWebContents !== win.webContents) {
      return { ok: false, error: "the guest is not a pane of this window" }
    }
    return hostPane(guest, wireUrl)
  })

  // The client reports its RESOLVED appearance (the pinned theme, or the
  // system's under "system") and the caption strip is painted verbatim —
  // the window's native chrome never contradicts the page it frames.
  // macOS has no overlay to recolor (the traffic lights are the
  // system's) — hence the catch.
  ipcMain.handle("chrome:theme", (_event, raw) => {
    const appearance = chromeAppearanceOf(raw)
    if (appearance === undefined) return
    // The MODE pins Chromium's theme, never the resolved scheme:
    // themeSource drives prefers-color-scheme in EVERY renderer — the
    // glass page and the browser guests alike — so "system" must stay
    // "system" or the glass's own matchMedia reads the pin back and the
    // OS is never heard again (Electron's dark-mode canon).
    nativeTheme.themeSource = appearance.mode
    win.setBackgroundColor(appearance.background)
    try {
      win.setTitleBarOverlay(overlayColors(appearance))
    } catch {}
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    const outside = externalHttpUrl(url)
    if (outside !== undefined) void shell.openExternal(outside)
    return { action: "deny" }
  })
  for (const event of ["close", "resized", "moved", "maximize", "unmaximize"]) {
    win.on(event, () => saveWindowState(win))
  }
  void win.loadURL("berry://app/index.html")
})

app.on("window-all-closed", () => app.quit())
