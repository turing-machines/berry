import { app, BrowserWindow, ipcMain, Menu, nativeTheme, net, protocol, screen, session, shell, webContents } from "electron"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { buildAnnouncement, startAnnouncing } from "./announce.ts"
import { createAttachBridge } from "./attach-pane.ts"
import type { PaneMemoryPort } from "./attach-pane.ts"
import { readPaneMemory, rememberUrl, recallUrl, writePaneMemory, type PaneMemory } from "./pane-memory.ts"
import { DEFAULT_WINDOW_STATE, readWindowState, writeWindowState, type WindowState } from "./window-state.ts"
import { SHELL_CAPABILITIES } from "./capabilities.ts"
import { BOOT_CHROME, chromeAppearanceOf, overlayColors } from "./chrome.ts"
import { resolveConfig } from "./config.ts"
import { contentTypeOf, resolveBundlePath } from "./serve.ts"
import { runAttachSmoke, smokeWireGuest } from "./smoke.ts"

/**
 * The Berry desktop shell — a THIN Electron host for the one web
 * glass (research/glass-market.md): it loads the same bundle the
 * hosted web serves, announces its capabilities to the machine, and
 * adds NOTHING product-shaped. The Expensify grave is the standing
 * law here: a desktop that merely duplicates the web dies, so this
 * process may only ever grow CAPABILITIES behind the shell-api seam —
 * today: hosting attach-road views as in-dock panes.
 *
 * Security canon rendered (Electron checklist, verified 2026-08):
 * sandbox + contextIsolation on, no nodeIntegration, ONE preload
 * exposing only the typed capability face, permissions denied by
 * default, window.open denied (external http(s) goes to the OS
 * browser), navigation fenced to the app's own origins, and every
 * ipc ask validated against the app window's own webContents.
 */

declare const SHELL_VERSION: string

// One name everywhere: userData (and so the persisted config.json)
// lives under "Berry" on every OS, packaged or not.
app.setName("Berry")

// The glass IS the chrome: no native menu bar stands over it (macOS
// keeps the system menu — it owns the edit accelerators), and the OS
// title bar hides below (createWindow), leaving the thin resize frame.
if (process.platform !== "darwin") Menu.setApplicationMenu(null)

const storedConfig = (): unknown => {
  try {
    return JSON.parse(readFileSync(join(app.getPath("userData"), "config.json"), "utf8"))
  } catch {
    return undefined
  }
}

/** One debounced userData file per store — losing one loses a
 * convenience, never a fact; a failed write loses persistence, never
 * the shell. Quit FLUSHES every store (before-quit below): the last
 * debounce window is exactly the state the next launch wakes on. */
const userDataFile = (name: string): Readonly<{ read: () => string | null; write: (text: string) => void }> => {
  const path = (): string => join(app.getPath("userData"), name)
  let pending: NodeJS.Timeout | undefined
  let latest: string | undefined
  const flush = (): void => {
    if (pending !== undefined) clearTimeout(pending)
    pending = undefined
    try {
      if (latest !== undefined) writeFileSync(path(), latest, "utf8")
    } catch {}
    latest = undefined
  }
  const store = {
    read: () => {
      try {
        return readFileSync(path(), "utf8")
      } catch {
        return null
      }
    },
    write: (text: string) => {
      latest = text
      if (pending !== undefined) return
      pending = setTimeout(flush, 300)
      pending.unref?.()
    },
  }
  app.once("before-quit", flush)
  return store
}
const CONFIG = resolveConfig(process.argv, process.env, storedConfig())
const MACHINE_URL = CONFIG.machineUrl
const DEV_APP_URL = CONFIG.appUrl
const SMOKE = process.env["BERRY_SMOKE"] === "1"

// The bundle rides its own scheme: raw file:// breaks SPA routing and
// asset resolution (the electron-serve pattern); `standard` makes
// relative URLs resolve, `secure`+`supportFetchAPI` make the page a
// first-class web context.
protocol.registerSchemesAsPrivileged([{ scheme: "berry", privileges: { standard: true, secure: true, supportFetchAPI: true } }])

const rendererRoot = (): string => (app.isPackaged ? join(process.resourcesPath, "renderer") : join(__dirname, "..", "renderer"))

const allowedNavigation = (url: string): boolean => {
  if (DEV_APP_URL !== undefined && url.startsWith(DEV_APP_URL)) return true
  return url.startsWith("berry://app/")
}

const createWindow = (): BrowserWindow => {
  // The window wakes where it stood (window-state.ts, an eye
  // preference — no record line involved), clamped onto a real
  // display so a detached monitor's rectangle cannot hide the shell.
  const windowFile = userDataFile("window-state.json")
  const stored = readWindowState(windowFile.read())
  const area = screen.getDisplayMatching({ x: stored.x ?? 0, y: stored.y ?? 0, width: stored.width, height: stored.height }).workArea
  const width = Math.min(stored.width, area.width)
  const height = Math.min(stored.height, area.height)
  const placed = stored.x !== undefined && stored.y !== undefined
  const x = placed ? Math.min(Math.max(stored.x as number, area.x), area.x + area.width - width) : undefined
  const y = placed ? Math.min(Math.max(stored.y as number, area.y), area.y + area.height - height) : undefined
  const window = new BrowserWindow({
    width,
    height,
    ...(x === undefined || y === undefined ? {} : { x, y }),
    show: !SMOKE,
    backgroundColor: "#101014",
    title: "Berry",
    // The thin frame: the OS title bar hides, the glass's own header
    // (marked as the drag region in the bundle) stands as the top,
    // and only the native caption buttons remain, painted with the
    // appearance the glass REPORTS over chrome:theme (chrome.ts).
    // Until that report, the shell's boot literals guess by the system.
    titleBarStyle: "hidden",
    ...(process.platform === "darwin" ? {} : { titleBarOverlay: overlayColors(nativeTheme.shouldUseDarkColors ? BOOT_CHROME.dark : BOOT_CHROME.light) }),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // THE GUEST LIVES IN THE DOM: attach panes are <webview>
      // elements the glass renders — OOPIF content that composites
      // INSIDE the page, under the page's own dialogs. The embedder's
      // will-attach-webview hook below forces every guest's shape.
      webviewTag: true,
      preload: join(__dirname, "preload.cjs"),
      // Only an EXPLICIT machine choice crosses to the renderer — the
      // shell's mere fallback must not override the app's own baked
      // dev address (docs/OVERVIEW.md).
      additionalArguments: [
        ...(CONFIG.explicitMachine ? [`--berry-machine=${MACHINE_URL}`] : []),
        // The system's OWN language preference (BCP-47) — Electron's
        // documented locale APIs; navigator.language in the sandboxed
        // page answers the app bundle's locale (en-US), not the user's.
        `--berry-locale=${app.getPreferredSystemLanguages()[0] ?? app.getSystemLocale()}`,
      ],
    },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: "deny" }
  })
  window.webContents.on("will-navigate", (event, url) => {
    if (allowedNavigation(url)) return
    event.preventDefault()
    if (/^https?:/.test(url)) void shell.openExternal(url)
  })
  // Security canon at the guest door: whatever attributes the page
  // wrote on a <webview>, every guest attaches sandboxed, isolated,
  // preload-free, on the persistent attach partition — remote content
  // never inherits an inch of the shell.
  window.webContents.on("will-attach-webview", (_event, webPreferences, params) => {
    delete (webPreferences as { preload?: string }).preload
    webPreferences.sandbox = true
    webPreferences.contextIsolation = true
    webPreferences.nodeIntegration = false
    params.partition = "persist:attach"
  })
  if (stored.maximized) window.maximize()
  const noteWindowState = (): void => {
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return
    const bounds = window.getNormalBounds()
    const state: WindowState = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, maximized: window.isMaximized() }
    windowFile.write(writeWindowState(state))
  }
  for (const event of ["resize", "move", "maximize", "unmaximize"] as const) window.on(event as "resize", noteWindowState)
  return window
}

void app.whenReady().then(async () => {
  // Permissions stay denied by default, with ONE carved exception:
  // the app window's OWN microphone — the glass's call assembly
  // captures speech for a live head, and a deny-all here once left
  // every desktop call mute and unhangable (the panel could neither
  // carry audio nor reach its joined state). Media asks pass only
  // from the app's own origin and only when they name audio alone.
  const appOrigin = (url: string): boolean => url.startsWith("berry://app") || (DEV_APP_URL !== undefined && url.startsWith(DEV_APP_URL))
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const media = details as Partial<Electron.MediaAccessPermissionRequest>
    const audioOnly = (media.mediaTypes ?? ["audio"]).every((kind) => kind === "audio")
    callback(permission === "media" && appOrigin(details.requestingUrl ?? "") && audioOnly)
  })
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => permission === "media" && appOrigin(requestingOrigin))
  // The attach panes' persistent partition hosts FOREIGN content —
  // the full deny stands, checks included.
  session.fromPartition("persist:attach").setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.fromPartition("persist:attach").setPermissionCheckHandler(() => false)

  protocol.handle("berry", async (request) => {
    const target = resolveBundlePath(rendererRoot(), new URL(request.url).pathname)
    if (target === undefined || !existsSync(target)) return new Response("not found", { status: 404 })
    const bytes = await net.fetch(pathToFileURL(target).href)
    return new Response(bytes.body, { status: bytes.status, headers: { "content-type": contentTypeOf(target) } })
  })

  const window = createWindow()

  // The in-dock attach host, driven by the PRODUCT through the ipc
  // seam — every ask validated as the app window's own (canon #17),
  // every rectangle clamped before it reaches the compositor.
  // The panes' native session memory (pane-memory.ts): last address
  // per product identity, one userData file, line change wipes whole.
  const paneFile = userDataFile("pane-memory.json")
  let paneMemory: PaneMemory = readPaneMemory(paneFile.read())
  const memory: PaneMemoryPort = {
    recall: (line, name) => recallUrl(paneMemory, line, name),
    remember: (line, name, url) => {
      const next = rememberUrl(paneMemory, line, name, url)
      if (next === paneMemory) return
      paneMemory = next
      paneFile.write(writePaneMemory(paneMemory))
    },
  }
  const bridge = createAttachBridge((event) => {
    if (!window.isDestroyed()) window.webContents.send("attach:event", event)
  }, memory)
  const fromApp = (event: Electron.IpcMainInvokeEvent): boolean => event.sender === window.webContents
  // The session identity is charitable: a foreign shape hosts without
  // memory rather than refusing the pane.
  const sessionOf = (raw: unknown): Readonly<{ line: string; name: string }> | undefined => {
    if (typeof raw !== "object" || raw === null) return undefined
    const held = raw as { line?: unknown; name?: unknown }
    return typeof held.line === "string" && held.line !== "" && typeof held.name === "string" && held.name !== "" ? { line: held.line, name: held.name } : undefined
  }
  ipcMain.handle("attach:connect", async (event, url: unknown, guestId: unknown, rawSession: unknown) => {
    if (!fromApp(event) || typeof url !== "string" || typeof guestId !== "number") return { ok: false, error: "refused" }
    // The guest must be a <webview> of the app window itself, on the
    // attach partition the sanitizer forces — an id naming anything
    // else (the app page, a devtools target) never binds.
    const guest = webContents.fromId(guestId)
    if (guest === undefined || guest.isDestroyed() || guest.hostWebContents !== window.webContents) return { ok: false, error: "the guest is not an attach pane of this window" }
    return bridge.connect(url, guest, sessionOf(rawSession), SHELL_CAPABILITIES.attachOffer)
  })
  ipcMain.handle("attach:wake", (event, rawSession: unknown) => {
    if (!fromApp(event)) return undefined
    return bridge.wake(sessionOf(rawSession))
  })
  // The glass reports its RESOLVED appearance (the user's pinned
  // theme, or the system's under "system", with the chrome colors
  // computed from the one palette) and the caption strip is painted
  // verbatim — the window's native chrome never contradicts the page
  // it frames, and the shell never learns the design system. macOS
  // has no overlay to recolor (the traffic lights are the system's)
  // — hence the catch.
  ipcMain.handle("chrome:theme", (event, raw: unknown) => {
    const appearance = chromeAppearanceOf(raw)
    if (!fromApp(event) || appearance === undefined) return
    try {
      window.setTitleBarOverlay(overlayColors(appearance))
    } catch {}
  })
  // A renderer that navigates away (dev reload included) orphans its
  // asks — the guests die with the page's DOM; the bindings die here.
  window.webContents.on("did-navigate", () => bridge.disposeAll())
  window.once("closed", () => bridge.disposeAll())

  const stopAnnouncing = startAnnouncing(MACHINE_URL, buildAnnouncement(SHELL_VERSION, SHELL_CAPABILITIES))
  app.once("before-quit", stopAnnouncing)

  if (SMOKE) {
    // The smoke road: boot the whole shell — fences, preload, window —
    // then drive a REAL pane through the per-pane CDP facade, and
    // state the evidence on stdout. With BERRY_SMOKE_WIRE set, the
    // shell ALSO hosts that machine wire as a pane and stays alive so
    // a witness can drive the WHOLE chain from the other side.
    await window.loadURL("data:text/html,<title>berry smoke</title>ok")
    const paneDriven = await runAttachSmoke(window)
    const wire = process.env["BERRY_SMOKE_WIRE"]
    if (wire !== undefined) {
      // The harness guest: smoke runs without the glass DOM, so the
      // wire binds to a harness-owned view through the SAME one
      // bridge the product's webview guests use.
      const hosted = await smokeWireGuest(window, wire, bridge)
      console.log(JSON.stringify({ event: "ready", scope: "desktop-shell", version: SHELL_VERSION, capabilities: SHELL_CAPABILITIES, paneDriven, wireHosted: hosted.ok, ...(hosted.error === undefined ? {} : { wireError: hosted.error }) }))
      return // alive for the driver; the witness ends this process
    }
    console.log(JSON.stringify({ event: "ready", scope: "desktop-shell", version: SHELL_VERSION, capabilities: SHELL_CAPABILITIES, paneDriven }))
    app.quit()
    return
  }

  if (DEV_APP_URL !== undefined) {
    await window.loadURL(DEV_APP_URL)
    return
  }
  if (!existsSync(join(rendererRoot(), "index.html"))) {
    // The mend must be performable at the point of failure.
    await window.loadURL(
      "data:text/html,<title>Berry</title><body style='font:14px system-ui;color:%23555;padding:24px'>No renderer bundle. Build it once: <code>npm --prefix clients/desktop run renderer</code> — or run the dev stack and start the shell with <code>npm run desktop</code>.</body>",
    )
    return
  }
  await window.loadURL("berry://app/")
})

app.on("window-all-closed", () => app.quit())
