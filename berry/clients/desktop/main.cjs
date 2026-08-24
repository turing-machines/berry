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
const { app, BrowserWindow, ipcMain, nativeTheme, net, protocol, screen, shell } = require("electron")
const fs = require("node:fs")
const path = require("node:path")
const { pathToFileURL } = require("node:url")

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
 * cross — junk has no representation. */
const chromeAppearanceOf = (raw) => {
  if (typeof raw !== "object" || raw === null) return undefined
  const held = raw
  if (held.scheme !== "light" && held.scheme !== "dark") return undefined
  const color = (value) => typeof value === "string" && value.length > 0 && value.length <= 64
  return color(held.background) && color(held.ink) ? { scheme: held.scheme, background: held.background, ink: held.ink } : undefined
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
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, "preload.cjs") },
  })
  if (stored.maximized) win.maximize()

  // The client reports its RESOLVED appearance (the pinned theme, or the
  // system's under "system") and the caption strip is painted verbatim —
  // the window's native chrome never contradicts the page it frames.
  // macOS has no overlay to recolor (the traffic lights are the
  // system's) — hence the catch.
  ipcMain.handle("chrome:theme", (_event, raw) => {
    const appearance = chromeAppearanceOf(raw)
    if (appearance === undefined) return
    nativeTheme.themeSource = appearance.scheme
    win.setBackgroundColor(appearance.background)
    try {
      win.setTitleBarOverlay(overlayColors(appearance))
    } catch {}
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: "deny" }
  })
  for (const event of ["close", "resized", "moved", "maximize", "unmaximize"]) {
    win.on(event, () => saveWindowState(win))
  }
  void win.loadURL("berry://app/index.html")
})

app.on("window-all-closed", () => app.quit())
