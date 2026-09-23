// The desktop shell hosts the exported universal
// web client and nothing more — one codebase serves web, mobile and
// this window; the shell gives it a native frame and a clean origin.
//
// the thin frame: the OS title bar hides, the client's own header
// (marked as the drag region in the bundle) stands as the top, and only
// the native caption buttons remain — painted with the appearance the
// client REPORTS over chrome:theme. The colors are NOT the shell's to
// know: the client hands its resolved appearance (scheme + chrome colors
// from the one palette) and the shell paints verbatim — until the first
// report it wears its two BOOT literals, guessed by the system.
const { app, BrowserWindow, Menu, Notification, Tray, desktopCapturer, nativeImage, ipcMain, nativeTheme, net, protocol, screen, session, shell, webContents, safeStorage, dialog } = require("electron")
const fs = require("node:fs")
const path = require("node:path")
const { pathToFileURL } = require("node:url")
const { externalHttpUrl } = require("./utils/url.cjs")
const { parseJson } = require("./utils/parse-json.cjs")
const { BrowserHosts } = require("./browser-host.cjs")
const { openAccountBrowser } = require("./account-browser.cjs")
const { LocalDesktop } = require("./local-desktop.cjs")
const { DesktopPreferences } = require("./desktop-preferences.cjs")
const { DesktopJournal } = require("./desktop-journal.cjs")
const { ResidentDesktop } = require("./resident-desktop.cjs")
const { MiniBar, mirrorOf } = require("./mini-bar.cjs")
const { DesktopUpdates } = require("./desktop-updates.cjs")
const { DesktopPresentation } = require("./desktop-presentation.cjs")
const { UpdateCommand } = require("./updates/command.cjs")
const { packageArchive } = require("./updates/archives.cjs")
const { UpdateCandidate } = require("./updates/candidate.cjs")
// Honor an explicit native profile directory before selecting credentials,
// instance ownership or runtime state (also permits isolated acceptance runs).
const dataDirectory = app.commandLine.getSwitchValue("user-data-dir")
if (dataDirectory) {
  if (!path.isAbsolute(dataDirectory)) throw new Error("user-data-dir must be absolute")
  fs.mkdirSync(dataDirectory, { recursive: true })
  app.setPath("userData", dataDirectory)
}
// The distribution names the Cloud this installation pairs with; the tray's dev switch points the same machine at a
// Cloud a developer runs on this computer (Settings → Desktop holds that address).
const DISTRIBUTION = require("./distribution.json")
const SINGLE = app.requestSingleInstanceLock()
if (!SINGLE) app.quit()
let localRuntime
let resident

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
  dark: { scheme: "dark", background: "#292428", ink: "#b1a5ad" },
}

const overlayColors = (appearance) => ({ color: appearance.background, symbolColor: appearance.ink, height: OVERLAY_HEIGHT })

/** The tolerant ipc reader: a real color scheme and two plausible color strings
 * cross — junk has no representation. `mode` is the user's CHOICE
 * (Electron's own three-state canon: system | light | dark); an absent
 * or foreign mode falls back to the resolved scheme. */
// Windows shows a toast only for an app with an Application User Model ID behind a
// Start Menu shortcut; the id is the builder's appId, and an unpacked build writes the
// shortcut once so it notifies like an installed one.
const APP_USER_MODEL_ID = "dev.berry.machine"
const ensureStartMenuShortcut = () => {
  if (process.platform !== "win32" || !app.isPackaged) return
  const link = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "Berry.lnk")
  try { if (!fs.existsSync(link)) shell.writeShortcutLink(link, "create", { target: process.execPath, appUserModelId: APP_USER_MODEL_ID, description: "Berry" }) } catch {}
}
// The page's notice is the only thing the shell posts: bounded plain words, never markup.
const noticeOf = (raw) => {
  if (typeof raw !== "object" || raw === null) return undefined
  const text = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit
  if (!text(raw.id, 128) || !text(raw.title, 64) || !text(raw.body, 512)) return undefined
  const interrupt = typeof raw.interrupt === "number" && raw.interrupt >= 0 && raw.interrupt <= 1 ? raw.interrupt : undefined
  return { id: raw.id, kind: "reply", title: raw.title, body: raw.body, ...(text(raw.session, 128) ? { session: raw.session } : {}), ...(interrupt === undefined ? {} : { interrupt }) }
}

const chromeAppearanceOf = (raw) => {
  if (typeof raw !== "object" || raw === null) return undefined
  const held = raw
  if (held.scheme !== "light" && held.scheme !== "dark") return undefined
  const color = (value) => typeof value === "string" && value.length > 0 && value.length <= 64
  if (!color(held.background) || !color(held.ink)) return undefined
  const mode = held.mode === "system" || held.mode === "light" || held.mode === "dark" ? held.mode : held.scheme
  // Guest scrollbar rules come from the client's palette: printable, bounded, and never a stylesheet
  // the page could not have written itself (a user-origin sheet, so a site's own scrollbars still win).
  const guestCss = typeof held.guestCss === "string" && held.guestCss.length <= 4096 && /^[\x20-\x7e]*$/.test(held.guestCss) ? held.guestCss : ""
  return { scheme: held.scheme, background: held.background, ink: held.ink, mode, guestCss }
}

// Window state: where the window stood — an eye preference, tolerant
// and BOUNDED on the way back (a garbage rectangle must not open the
// window off every display; the restore clamps against the real screen).
const stateFile = () => path.join(app.getPath("userData"), "window-state.json")
const readWindowState = () => {
  const fallback = { width: 1280, height: 860, maximized: false, theme: "system" }
  let parsed
  try {
    parsed = parseJson(fs.readFileSync(stateFile(), "utf8"))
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
  return { ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }), width, height, maximized: parsed.maximized === true, theme: ["light", "dark"].includes(parsed.theme) ? parsed.theme : "system" }
}
const saveWindowState = (window) => {
  try {
    const maximized = window.isMaximized()
    const bounds = window.getNormalBounds()
    fs.writeFileSync(stateFile(), JSON.stringify({ v: 1, ...bounds, maximized, theme: nativeTheme.themeSource }))
  } catch {
    /* an eye preference: losing it loses an arrangement, never a fact */
  }
}

// Everything the shell and Glass say is kept from before the first window: logs/desktop.log beside the machine.
if (SINGLE) new DesktopJournal(path.join(app.getPath("userData"), "logs")).follow(app, url => url.startsWith("berry://app/"))

app.whenReady().then(() => {
  if (!SINGLE) return
  // The pane guests' persistent partition hosts FOREIGN content — the
  // full permission deny stands, checks included.
  session.fromPartition("persist:attach").setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.fromPartition("persist:attach").setPermissionCheckHandler(() => false)
  // The guests browse under the shell's own name. A user agent claiming Chrome while the client hints say Chromium
  // and no Sec-CH-UA header is sent is the contradiction sign-in gates refuse (probe 2026-09-18 with Electron 44:
  // Google's identifier step answered the honest identity with "Couldn't find this account" and the Chrome-shaped
  // one with "This browser or app may not be secure"; the person had signed in here before the identity was changed
  // on 2026-09-16). YouTube's "confirm you're not a bot" met anonymous viewing; a signed-in viewer is not asked.

  const appSession = session.defaultSession
  appSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const trusted = contents.getURL().startsWith("berry://app/")
    // Glass copies a message's text on the person's gesture: a sanitized clipboard write, never a read.
    // A display request asks for media with no media types (Electron 44, probed 2026-09-23): on Windows it is Glass
    // asking for what the computer plays, which the display handler below answers with the loopback alone.
    callback(trusted && (permission === "clipboard-sanitized-write" || (permission === "media" && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio")
      || (permission === "media" && details.mediaTypes?.length === 0 && process.platform === "win32")))
  })
  appSession.setPermissionCheckHandler((contents, permission, origin, details) =>
    !!contents && contents.getURL().startsWith("berry://app/") && origin === "berry://app" && (permission === "clipboard-sanitized-write" || (permission === "media" && details.mediaType === "audio")))
  // A recording in Glass hears what the computer plays, digitally, beside the microphone: the display request is
  // answered with the system's loopback, and the screen Chromium requires beside it, which Glass drops unseen. Only
  // Glass's own page is answered, and only on Windows, where the loopback is the system's; a guest never is.
  if (process.platform === "win32") appSession.setDisplayMediaRequestHandler((request, callback) => {
    // The request's origin is spelled with its trailing slash, "berry://app/".
    if (!request.frame?.url?.startsWith("berry://app/") || !request.securityOrigin?.startsWith("berry://app") || !request.audioRequested) { callback({}); return }
    desktopCapturer.getSources({ types: ["screen"] }).then(sources => callback(sources[0] ? { video: sources[0], audio: "loopback" } : {}), () => callback({}))
  })
  appSession.protocol.handle("berry", (request) => {
    const url = new URL(request.url)
    if (url.hostname !== "app") return new Response("Not found", { status: 404 })
    const file = url.pathname === "/" || url.pathname === "" ? "/index.html" : decodeURIComponent(url.pathname)
    const root = RENDERER
    const target = path.resolve(root, `.${file}`)
    if (!target.startsWith(`${root}${path.sep}`)) return new Response("Not found", { status: 404 })
    const machine = localRuntime?.origin
    const account = localRuntime?.accountOrigin
    const metas = `${machine ? `<meta name="berry-server" content="${machine}"><meta name="berry-profile" content="/profile">` : ""}${account ? `<meta name="berry-account" content="${account}">` : ""}`
    if (file === "/index.html" && metas) return new Response(fs.readFileSync(target, "utf8").replace("<head>", `<head>${metas}`), { headers: { "content-type": "text/html; charset=utf-8" } })
    return net.fetch(pathToFileURL(target).toString())
  })

  Menu.setApplicationMenu(process.platform === "darwin"
    ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]) : null)
  app.setAppUserModelId(APP_USER_MODEL_ID)
  ensureStartMenuShortcut()
  const stored = readWindowState()
  nativeTheme.themeSource = stored.theme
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
      // The guest lives in the DOM: pane views are
      // <webview> elements the glass renders — OOPIF content that
      // composites INSIDE the page, under the page's own dialogs. The
      // will-attach-webview hook below forces every guest's shape.
      webviewTag: true,
      preload: path.join(__dirname, "preload.cjs"),
      backgroundThrottling: false,
    },
  })
  if (stored.maximized) win.maximize()
  const preferences = new DesktopPreferences(path.join(app.getPath("userData"), "desktop-preferences.json"))
  localRuntime = new LocalDesktop({ window: win, directory: app.getPath("userData"), resources: process.resourcesPath,
    environment: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, LANG: process.env.LANG },
    storage: safeStorage, accountOrigin: preferences.cloud(DISTRIBUTION.accountOrigin), distributionOrigin: DISTRIBUTION.accountOrigin,
    fetch: appSession.fetch.bind(appSession), open: (url, signal) => openAccountBrowser(url, signal, url => shell.openExternal(url)) })
  // The shell is the one source of whether the person can see the page: background throttling is off so a recording
  // and its socket live behind the tray, and that pins the page's own visibility to "visible" for good.
  const attention = () => win.isVisible() && !win.isMinimized()
  // The call or the recording the page holds follows the person out of the window: while it lasts and the window is
  // hidden or minimized, its row floats above everything as a window of its own, the page's mirror through this process.
  const miniBarStateFile = path.join(app.getPath("userData"), "mini-bar-state.json")
  const miniBar = new MiniBar({
    BrowserWindow, screen, platform: process.platform, preload: path.join(__dirname, "preload.cjs"), url: "berry://app/index.html?minibar",
    state: {
      read: () => { try { const parsed = parseJson(fs.readFileSync(miniBarStateFile, "utf8")); return typeof parsed === "object" && parsed !== null && parsed.v === 1 ? parsed : undefined } catch { return undefined } },
      write: position => { try { fs.writeFileSync(miniBarStateFile, JSON.stringify({ v: 1, ...position })) } catch { /* an arrangement, never a fact */ } },
    },
    attention, anchor: () => win.getBounds(),
    control: action => { if (action === "open") resident?.open(); else if (!win.webContents.isDestroyed()) win.webContents.send("media:control", action) },
  })
  ipcMain.on("media:session", (event, raw) => {
    if (event.sender !== win.webContents) return
    const mirror = mirrorOf(raw)
    if (mirror !== undefined) miniBar.session(mirror)
  })
  ipcMain.on("media:control", (event, action) => { if (miniBar.owns(event.sender)) miniBar.control(action) })
  ipcMain.on("minibar:ready", event => miniBar.ready(event.sender))
  ipcMain.on("minibar:size", (event, raw) => { if (miniBar.owns(event.sender)) miniBar.size(raw) })
  app.once("before-quit", () => miniBar.close())
  const tellAttention = () => {
    if (!win.webContents.isDestroyed()) win.webContents.send("desktop:attention", attention())
    miniBar.refresh()
  }
  for (const event of ["show", "hide", "minimize", "restore", "focus"]) win.on(event, tellAttention)
  ipcMain.handle("attention:get", event => event.sender === win.webContents ? attention() : true)
  // Flipping the Cloud in the developer tray re-pairs the same local machine with the other account server.
  const applyCloud = () => { resident.refresh(); return localRuntime.retarget(preferences.cloud(DISTRIBUTION.accountOrigin)) }
  {
    const icon = nativeImage.createFromPath(path.join(__dirname, "assets", "strawberry.png")).resize({ width: process.platform === "darwin" ? 18 : 32 })
    if (process.platform === "darwin") icon.setTemplateImage(true)
    resident = new ResidentDesktop({ app, window: win, Tray, Menu, icon, preferences,
      ensure: () => localRuntime.ensure(), stop: () => localRuntime.stop(), settings: () => localRuntime.openSettings(),
      retarget: applyCloud, diagnostics: () => { void shell.openExternal(`${preferences.read().devCloudOrigin}/__dev`) } })
    const command = new UpdateCommand(process.env)
    const archive = packageArchive({ platform: process.platform, arch: process.arch, command,
      tool: path.join(process.resourcesPath, "runtime", "archive", process.platform === "win32" ? "7z.exe" : "7zz"), installed: path.resolve(process.resourcesPath, "..", "..") })
    const updates = new DesktopUpdates({ updater: require("electron-updater").autoUpdater, runtime: localRuntime,
      candidate: new UpdateCandidate({ archive, command, directory: path.join(app.getPath("userData"), "updates"), platform: process.platform, arch: process.arch }),
      presentation: new DesktopPresentation({ contents: win.webContents, ipc: ipcMain }),
      version: app.getVersion(), enabled: app.isPackaged && DISTRIBUTION.updatesEnabled === true && (process.platform !== "linux" || !!process.env.APPIMAGE),
      automatic: preferences.read().automaticUpdates, save: automaticUpdates => preferences.write({ automaticUpdates }),
      notify: state => { if (!win.webContents.isDestroyed()) win.webContents.send("desktop:update-state", state) } })
    ipcMain.handle("desktop:updates", (event, action, value) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
          !(event.senderFrame.url.startsWith("berry://app/") || new URL(event.senderFrame.url).origin === localRuntime.accountOrigin)) throw new Error("Updates require the application window")
      if (action === undefined) return updates.state
      if (!["check", "download", "install", "cancel", "automatic"].includes(action)) throw new Error("Unknown update action")
      return updates.action(action, value)
    })
    app.once("before-quit", () => updates.close())
    updates.start()
    ipcMain.handle("desktop:preferences", (event, value) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
          !(event.senderFrame.url.startsWith("berry://app/") || new URL(event.senderFrame.url).origin === localRuntime.accountOrigin)) throw new Error("Desktop settings require the application window")
      const before = preferences.cloud(DISTRIBUTION.accountOrigin)
      const result = value === undefined ? preferences.read() : preferences.write(value)
      resident.refresh()
      if (preferences.cloud(DISTRIBUTION.accountOrigin) !== before) void applyCloud().catch(() => {})
      return { ...result, cloud: preferences.cloud(DISTRIBUTION.accountOrigin) }
    })
    ipcMain.handle("desktop:export-data", async event => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
        !(event.senderFrame.url.startsWith("berry://app/") || new URL(event.senderFrame.url).origin === localRuntime.accountOrigin)) throw new Error("Export requires the application window")
      const selected = await dialog.showSaveDialog(win, { title: "Export Berry data", defaultPath: `berry-${Date.now()}.tar.gz`, filters: [{ name: "Berry archive", extensions: ["tar.gz"] }] })
      if (selected.canceled || !selected.filePath) return { saved: false }
      await localRuntime.exportData(selected.filePath)
      return { saved: true }
    })
  }
  // Security canon at the guest door: whatever attributes the page
  // wrote on a <webview>, every guest attaches sandboxed, isolated,
  // preload-free, on the persistent attach partition — remote content
  // never inherits an inch of the shell.
  win.webContents.on("will-attach-webview", (_event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.sandbox = true
    webPreferences.contextIsolation = true
    webPreferences.nodeIntegration = false
    webPreferences.backgroundThrottling = false
    params.partition = "persist:attach"
  })

  // A browser guest scrolls like the glass around it: the client's palette rules, keyed by the
  // color scheme themeSource pins, are inserted as a user sheet into every guest document.
  const guests = new Set()
  let guestCss = ""
  const dress = guest => {
    if (guestCss === "" || guest.isDestroyed()) return
    guest.insertCSS(guestCss, { cssOrigin: "user" }).catch(() => {})
  }
  win.webContents.on("did-attach-webview", (_event, guest) => {
    guests.add(guest)
    guest.on("dom-ready", () => dress(guest))
    guest.once("destroyed", () => guests.delete(guest))
  })

  const browserHosts = new BrowserHosts(WebSocket)
  ipcMain.handle("account:social", (event, provider) => localRuntime.socialSignIn(event, provider))
  ipcMain.handle("account:social-cancel", event => localRuntime.cancelSignIn(event))
  win.once("closed", () => browserHosts.close())
  ipcMain.handle("pane:host", (event, guestId, wireUrl) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || typeof guestId !== "number" || typeof wireUrl !== "string" || !/^wss?:\/\/[^/]+\/browser\/[^/]+\/host\?client=/.test(wireUrl)) {
      return { ok: false, error: "refused" }
    }
    // the guest must be a <webview> of the app window itself — an id
    // naming anything else (the app page, a devtools target) never binds
    const guest = webContents.fromId(guestId)
    if (guest === undefined || guest.isDestroyed() || guest.hostWebContents !== win.webContents) {
      return { ok: false, error: "the guest is not a pane of this window" }
    }
    const target = new URL(wireUrl.replace(/^ws/, "http"))
    if (target.origin !== localRuntime.origin || !event.senderFrame.url.startsWith("berry://app/")) return { ok: false, error: "refused" }
    return browserHosts.bind(guest, wireUrl)
  })
  // The account page runs inside berry://app; the shell carries its requests to the account origin with the
  // session it holds, so no page ever leaves the app. Only /api routes, bounded bodies, JSON or a download.
  ipcMain.handle("account:request", async (event, raw) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || !event.senderFrame.url.startsWith("berry://app/") || !localRuntime) throw new Error("refused")
    const origin = localRuntime.accountOrigin
    if (typeof raw !== "object" || raw === null || typeof raw.url !== "string" || !raw.url.startsWith(`${origin}/api/`) || raw.url.includes("\\")) throw new Error("refused")
    const method = ["GET", "POST", "PUT", "DELETE"].includes(raw.method) ? raw.method : "GET"
    // A voice sample rides the account road too: fifteen seconds of PCM as base64, under one megabyte.
    const bodyBound = raw.url === `${origin}/api/account/voice/enroll` ? 1048576 : 65536
    const body = typeof raw.body === "string" && raw.body.length <= bodyBound ? raw.body : undefined
    const header = name => typeof raw.headers?.[name] === "string" && raw.headers[name].length <= 128 ? { [name]: raw.headers[name] } : {}
    const response = await appSession.fetch(raw.url, { method, credentials: "include", redirect: "error", signal: AbortSignal.timeout(300_000),
      headers: { origin, ...header("content-type"), ...header("idempotency-key") }, ...(body === undefined ? {} : { body }) })
    const type = response.headers.get("content-type") ?? "application/octet-stream"
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > 64 * 1024 * 1024) throw new Error("account response too large")
    const textual = /^(?:application\/json|text\/)/.test(type)
    return { status: response.status, contentType: type, body: textual ? bytes.toString("utf8") : bytes.toString("base64"), encoding: textual ? "utf8" : "base64" }
  })
  ipcMain.handle("account:workspace", async event => {
    if (!localRuntime) return { handled: false }
    return { handled: true, ...await localRuntime.workspace(event) }
  })
  ipcMain.handle("account:sign-out", async event => {
    if (!localRuntime) return { handled: false }
    return { handled: true, ...await localRuntime.signOut(event) }
  })
  ipcMain.handle("pane:release", (event, wireUrl) => {
    if (event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame && typeof wireUrl === "string") browserHosts.release(wireUrl)
  })
  ipcMain.handle("machine:reset-presentation", async event => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error("Reset requires the application window")
    browserHosts.close()
    for (const guest of webContents.getAllWebContents()) {
      if (guest.hostWebContents === win.webContents && guest.getType() === "webview") guest.close()
    }
    const attached = session.fromPartition("persist:attach")
    // Browser sign-ins belong to the user, outside the reset machine generation.
    await attached.clearCache()
    await win.webContents.session.clearCache()
    nativeTheme.themeSource = "system"
    if (win.isMaximized()) win.unmaximize()
    win.setSize(1280, 860)
    win.center()
  })

  // The client reports its RESOLVED appearance (the pinned theme, or the
  // system's under "system") and the caption strip is painted verbatim —
  // the window's native chrome never contradicts the page it frames.
  // macOS has no overlay to recolor (the traffic lights are the
  // system's) — hence the catch.
  ipcMain.handle("chrome:preference", event => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return undefined
    return nativeTheme.themeSource
  })
  ipcMain.handle("notice:show", (event, raw) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
    const notice = noticeOf(raw)
    if (notice === undefined || !Notification.isSupported()) return
    // A notice the machine judged quiet is posted without a sound; undecided, it sounds as it always did.
    const shown = new Notification({ title: notice.title, body: notice.body, silent: notice.interrupt !== undefined && notice.interrupt < 0.5 })
    shown.on("click", () => {
      if (resident) resident.open(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus() }
      if (!win.webContents.isDestroyed()) win.webContents.send("notice:open", notice)
    })
    shown.show()
  })
  ipcMain.handle("chrome:theme", (event, raw) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
    const appearance = chromeAppearanceOf(raw)
    if (appearance === undefined) return
    // The MODE pins Chromium's theme, never the resolved scheme:
    // themeSource drives prefers-color-scheme in EVERY renderer — the
    // glass page and the browser guests alike — so "system" must stay
    // "system" or the glass's own matchMedia reads the pin back and the
    // OS is never heard again (Electron's dark-mode canon).
    nativeTheme.themeSource = appearance.mode
    if (appearance.guestCss !== guestCss) { guestCss = appearance.guestCss; for (const guest of guests) dress(guest) }
    saveWindowState(win)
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
  void localRuntime.restore()
}).catch(error => {
  dialog.showErrorBox("Berry could not start", error instanceof Error ? error.message : "Desktop startup failed")
  app.quit()
})

app.on("window-all-closed", () => { if (!resident) app.quit() })
