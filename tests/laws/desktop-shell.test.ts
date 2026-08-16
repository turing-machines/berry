import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { spawn } from "node:child_process"
import type { ChildProcessWithoutNullStreams } from "node:child_process"

/** WSLg maps even a HIDDEN Electron window onto the host desktop — a
 * Chromium window flashing on every smoke run. The ozone headless
 * platform keeps the whole shell off the display (CDP and offscreen
 * rendering still work); xvfb-run, when installed, isolates it one
 * step further. */
const spawnShell = (bin: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams => {
  const xvfb = "/usr/bin/xvfb-run"
  const args = ["--ozone-platform=headless", "--no-sandbox", "."]
  const stdio: ("ignore" | "pipe")[] = ["ignore", "pipe", "pipe"]
  return (existsSync(xvfb) ? spawn(xvfb, ["-a", bin, ...args], { cwd, env, stdio }) : spawn(bin, args, { cwd, env, stdio })) as ChildProcessWithoutNullStreams
}
import { join } from "node:path"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { setTimeout as sleepMs } from "node:timers/promises"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import { AttachRegister } from "../../machine/display/attach.ts"
import { handleAttachUpgrade } from "../../server/display/attach-door.ts"
import { originAllowed } from "../../server/http.ts"
import { buildAnnouncement } from "../../clients/desktop/src/announce.ts"
import { clampBounds } from "../../clients/desktop/src/bounds.ts"
import { BOOT_CHROME, chromeAppearanceOf, OVERLAY_HEIGHT, overlayColors } from "../../clients/desktop/src/chrome.ts"
import { DEFAULT_MACHINE_URL, resolveConfig } from "../../clients/desktop/src/config.ts"
import { EMPTY_PANE_MEMORY, readPaneMemory, recallUrl, rememberUrl, writePaneMemory } from "../../clients/desktop/src/pane-memory.ts"
import { DEFAULT_WINDOW_STATE, readWindowState, writeWindowState } from "../../clients/desktop/src/window-state.ts"
import { DEFAULT_DOOR_PORT } from "../../server/wire.ts"
import { resolveServerUrl } from "../../clients/packages/protocol/server-url.ts"
import { createCdpFacade } from "../../clients/desktop/src/cdp-facade.ts"
import type { DebuggerEvent, DebuggerLike } from "../../clients/desktop/src/cdp-facade.ts"
import { START_PAGE_URL } from "../../clients/desktop/src/pane-page.ts"
import { contentTypeOf, resolveBundlePath } from "../../clients/desktop/src/serve.ts"
import { shellOf } from "../../clients/packages/shell-api/shell-api.ts"

/**
 * The desktop shell (research/glass-market.md): a thin Electron
 * capability host for the one web glass. Witnessed here are its PURE
 * laws — the bundle server's traversal-unrepresentable resolution and
 * SPA routing, the honest announcement, the capability seam's
 * degradation — plus a boot smoke through the real Electron when its
 * binary is installed (stated, never silent, when it is not).
 */

const desktop = new URL("../../clients/desktop/", import.meta.url).pathname

test("the bundle server's laws: traversal is unrepresentable, SPA routes serve the app, assets pass through typed", () => {
  const root = "/bundle"
  assert.equal(resolveBundlePath(root, "/"), "/bundle/index.html")
  assert.equal(resolveBundlePath(root, "/settings/profile"), "/bundle/index.html", "a route without an extension is the SPA's, not the filesystem's")
  assert.equal(resolveBundlePath(root, "/assets/app.js"), "/bundle/assets/app.js")
  assert.equal(resolveBundlePath(root, "/../../etc/shadow.txt"), undefined, "a .. segment has no representation")
  assert.equal(resolveBundlePath(root, "/%2e%2e/%2e%2e/etc/passwd.txt"), undefined, "encoded traversal decodes before the law applies")
  assert.equal(resolveBundlePath(root, "/a%00.js"), undefined, "a null byte never reaches the filesystem")
  assert.equal(contentTypeOf("/bundle/index.html"), "text/html; charset=utf-8")
  assert.equal(contentTypeOf("/bundle/assets/app.js"), "text/javascript; charset=utf-8")
  assert.equal(contentTypeOf("/bundle/data.bin"), "application/octet-stream")
})

test("the shell announces itself honestly: version stated, the render roster enumerated, hosting ability never overstated, the offer structural", () => {
  const capabilities = { attachHost: false, attachOffer: "desktop-pane", attachWire: "cdp/1.3", attachPresentation: "in-dock" }
  const announcement = buildAnnouncement("0.1.0", capabilities)
  assert.equal(announcement.client, "berry-desktop")
  assert.match(announcement.statement, /0\.1\.0/)
  assert.match(announcement.statement, /renders pages, embed views and cast views/, "the roster is enumerated — a live line once confabulated which transports a client renders from prose")
  assert.match(announcement.statement, /not offered/, "the model must not be taught a hosting ability the shell lacks")
  assert.equal(announcement.attach, undefined, "no ability, no offer — an offer is a promise")
  const hosting = buildAnnouncement("0.2.0", { ...capabilities, attachHost: true })
  assert.match(hosting.statement, /in-dock/)
  assert.deepEqual(hosting.attach, [{ offer: "desktop-pane", wire: "cdp/1.3", presentation: "in-dock" }], "the offer rides structurally — the model copies its name into the spawn ask")
})

test("the capability seam degrades: no shell face (or a malformed one) reads as hosted web", () => {
  const held = globalThis as { berryShell?: unknown }
  delete held.berryShell
  assert.equal(shellOf(), undefined)
  held.berryShell = { shell: "someone-else", version: "1" }
  assert.equal(shellOf(), undefined, "a foreign face is no shell")
  held.berryShell = { shell: "berry-desktop", version: "0.1.0", capabilities: { attachHost: false } }
  assert.equal(shellOf()?.capabilities.attachHost, false)
  delete held.berryShell
})

test("the shell's config ladder: argv over env over stored over default; only explicit choices are explicit; junk has no representation", () => {
  const stored = { machine: "http://stored.example:1/" }
  assert.deepEqual(resolveConfig(["--machine=https://arg.example"], { BERRY_URL: "http://env.example" }, stored), {
    machineUrl: "https://arg.example",
    explicitMachine: true,
  })
  assert.equal(resolveConfig([], { BERRY_URL: "http://env.example/" }, stored).machineUrl, "http://env.example", "env next, trailing slash stripped")
  assert.equal(resolveConfig([], {}, stored).machineUrl, "http://stored.example:1", "the persisted config is a real rung")
  const bare = resolveConfig([], {}, undefined)
  assert.equal(bare.machineUrl, DEFAULT_MACHINE_URL)
  assert.equal(bare.explicitMachine, false, "a fallback is not a choice")
  assert.equal(resolveConfig(["--machine=ftp://x"], {}, { machine: 42 }).explicitMachine, false, "junk protocols and shapes have no representation")
  assert.equal(resolveConfig(["--app-url=http://localhost:8081"], {}, undefined).appUrl, "http://localhost:8081")
})

test("the shell's bare default IS the machine door — the twin witness pins the cross-wall restatement (7787, the recall port, once stood here)", () => {
  assert.equal(DEFAULT_MACHINE_URL, `http://127.0.0.1:${DEFAULT_DOOR_PORT}`)
})

test("pane memory: the last address survives by identity, a different line wipes everything, junk has no representation", () => {
  // The reader is charitable: nothing, garbage and foreign shapes are empty.
  assert.deepEqual(readPaneMemory(null), EMPTY_PANE_MEMORY)
  assert.deepEqual(readPaneMemory("not json {"), EMPTY_PANE_MEMORY)
  assert.deepEqual(readPaneMemory(JSON.stringify({ v: 9, line: "l1", urls: {} })), EMPTY_PANE_MEMORY)
  // Remember and recall, bound to the exact line.
  const held = rememberUrl(EMPTY_PANE_MEMORY, "l1", "main/Client browser", "https://example.com/app")
  assert.equal(recallUrl(held, "l1", "main/Client browser"), "https://example.com/app")
  assert.equal(recallUrl(held, "l2", "main/Client browser"), undefined, "a stale line's memory is nobody's")
  assert.equal(recallUrl(held, "", "main/Client browser"), undefined, "an unproven line recalls nothing")
  // A round trip keeps the memory whole; junk urls drop alone.
  const read = readPaneMemory(writePaneMemory(held))
  assert.deepEqual(read, held)
  assert.deepEqual(readPaneMemory(JSON.stringify({ v: 1, line: "l1", urls: { a: "data:text/html,x", b: "https://kept.example/" } })).urls, { b: "https://kept.example/" })
  // Unrememberable addresses change nothing — the start page has no memory.
  assert.equal(rememberUrl(held, "l1", "main/Client browser", "data:text/html,start"), held)
  assert.equal(rememberUrl(held, "l1", "main/Client browser", "about:blank"), held)
  // §5.13: a DIFFERENT line drops every held address whole — a reset
  // machine's panes must not wake on a dead line's pages (a second
  // name witnesses the wipe: an overwrite of one name would hide it).
  const two = rememberUrl(held, "l1", "workers/Docs browser", "https://docs.example/")
  const reset = rememberUrl(two, "l2", "main/Client browser", "https://fresh.example/")
  assert.deepEqual(reset, { line: "l2", urls: { "main/Client browser": "https://fresh.example/" } })
  assert.equal(recallUrl(reset, "l1", "workers/Docs browser"), undefined)
  assert.equal(recallUrl(reset, "l2", "workers/Docs browser"), undefined)
})

test("window state: the reader is charitable and bounded — a garbage rectangle reads as the default, a real one survives whole", () => {
  assert.deepEqual(readWindowState(null), DEFAULT_WINDOW_STATE)
  assert.deepEqual(readWindowState("junk"), DEFAULT_WINDOW_STATE)
  assert.deepEqual(readWindowState(JSON.stringify({ v: 1, width: 10, height: 10 })), DEFAULT_WINDOW_STATE, "an absurd size has no representation")
  const stood = { x: 120, y: 40, width: 1440, height: 900, maximized: true }
  assert.deepEqual(readWindowState(writeWindowState(stood)), stood)
  const floated = readWindowState(JSON.stringify({ v: 1, x: "left", y: 40.6, width: 1440.4, height: 900 }))
  assert.deepEqual(floated, { y: 41, width: 1440, height: 900, maximized: false }, "a broken coordinate drops alone; fractions settle to pixels")
})

test("the native chrome is PAINTED, never derived: the glass's reported appearance crosses verbatim; junk has no representation", () => {
  // The wall stands: the shell reaches only shell-api, so the chrome
  // colors arrive as data — whatever the glass computes from its one
  // palette is applied 1:1, never re-derived shell-side.
  assert.deepEqual(overlayColors({ scheme: "dark", background: "#101418", ink: "#aab3c0" }), { color: "#101418", symbolColor: "#aab3c0", height: OVERLAY_HEIGHT })
  assert.equal(chromeAppearanceOf({ scheme: "dark", background: "#1b2029", ink: "#aab3c0" })?.scheme, "dark")
  assert.equal(chromeAppearanceOf({ scheme: "solarized", background: "#fff", ink: "#000" }), undefined)
  assert.equal(chromeAppearanceOf({ scheme: "dark", background: "", ink: "#000" }), undefined, "an empty color is nobody's paint")
  assert.equal(chromeAppearanceOf("dark"), undefined)
  assert.equal(chromeAppearanceOf(7), undefined)
  // The boot literals are boot colors (the backgroundColor's standing),
  // one guess per sky, replaced by the first report.
  assert.equal(BOOT_CHROME.light.scheme, "light")
  assert.equal(BOOT_CHROME.dark.scheme, "dark")
})

test("the server-url ladder serves all three models: shell choice, baked dev address, hosted page origin, local default", () => {
  assert.equal(resolveServerUrl("https://machine.example", "http://127.0.0.1:4400", "https://glass.example", "http://127.0.0.1:7787"), "https://machine.example")
  assert.equal(resolveServerUrl(undefined, "http://127.0.0.1:4400", "https://glass.example", "http://127.0.0.1:7787"), "http://127.0.0.1:4400")
  assert.equal(resolveServerUrl(undefined, undefined, "https://glass.example", "http://127.0.0.1:7787"), "https://glass.example", "hosted: the doors live where the page came from")
  assert.equal(resolveServerUrl(undefined, undefined, "berry://app", "http://127.0.0.1:7787"), "http://127.0.0.1:7787", "the shell scheme is no machine address")
  assert.equal(resolveServerUrl(undefined, undefined, undefined, "http://127.0.0.1:7787"), "http://127.0.0.1:7787")
})

test("the door's origin wall knows the shell: berry://app is granted structurally, the web threat model unchanged", () => {
  assert.equal(originAllowed("berry://app", []), true, "no web page can bear the shell's origin")
  assert.equal(originAllowed("http://localhost:8081", []), true)
  assert.equal(originAllowed(undefined, []), true)
  assert.equal(originAllowed("https://evil.example", []), false)
  assert.equal(originAllowed("berry://other", []), false, "only the app's own path-authority")
  assert.equal(originAllowed("https://glass.example", ["https://glass.example"]), true, "berry-cloud grants its origins by composition")
})

// --- the per-pane CDP facade: the driver gets one pane, never the glass ---

const fakeDebugger = () => {
  const sent: Array<{ method: string; params: unknown; sessionId?: string }> = []
  let handler: ((event: DebuggerEvent) => void) | undefined
  const like: DebuggerLike = {
    sendCommand: async (method, params, sessionId) => {
      sent.push({ method, params, ...(sessionId === undefined ? {} : { sessionId }) })
      if (method === "Boom.fail") throw new Error("boom")
      return { echo: method }
    },
    onMessage: (h) => (handler = h),
    onDetach: () => undefined,
  }
  return { like, sent, emit: (event: DebuggerEvent) => handler?.(event) }
}

const facadeRig = () => {
  const target = fakeDebugger()
  const outputs: Array<{ id?: number; method?: string; params?: { sessionId?: string; targetInfo?: { targetId?: string; url?: string } }; sessionId?: string; result?: unknown; error?: { message: string } }> = []
  const facade = createCdpFacade(target.like, { targetId: "t1", url: "about:start", userAgent: "UA", chromeVersion: "150.0.0.0" }, (text) => outputs.push(JSON.parse(text) as never))
  return { target, outputs, facade }
}

test("the facade terminates the browser level: version answered, one target discovered, a session minted on auto-attach", () => {
  const { outputs, facade } = facadeRig()
  facade.fromDriver('{"id":1,"method":"Browser.getVersion"}')
  assert.equal((outputs[0]?.result as { product: string }).product, "Chrome/150.0.0.0")
  facade.fromDriver('{"id":2,"method":"Target.getTargets"}')
  assert.equal(((outputs[1]?.result as { targetInfos: unknown[] }).targetInfos).length, 1)
  facade.fromDriver('{"id":3,"method":"Target.setAutoAttach","params":{"autoAttach":true,"flatten":true}}')
  const attached = outputs.find((entry) => entry.method === "Target.attachedToTarget")
  assert.ok(attached?.params?.sessionId !== undefined, "auto-attach mints the top session")
  // Chromium's invariant, bought on a live desktop: a page target's id
  // IS its main frame's id, and the target states its real url — a
  // minted id made Playwright detach the page it was about to drive.
  assert.equal(attached?.params?.targetInfo?.targetId, "t1")
  assert.equal(attached?.params?.targetInfo?.url, "about:start")
  facade.fromDriver('{"id":4,"method":"Target.getBrowserContexts"}')
  assert.deepEqual(outputs.find((entry) => entry.id === 4)?.result, { browserContextIds: [] })
})

test("the session bijection: minted-session commands forward bare, nested sessions pass verbatim, top events wear the minted session", async () => {
  const { target, outputs, facade } = facadeRig()
  facade.fromDriver('{"id":1,"method":"Target.attachToTarget","params":{"targetId":"t1"}}')
  // the attachedToTarget event lands BEFORE the reply — find by id
  const session = (outputs.find((entry) => entry.id === 1)?.result as { sessionId: string }).sessionId
  facade.fromDriver(JSON.stringify({ id: 2, sessionId: session, method: "Page.enable" }))
  await sleepMs(0) // forwarded replies settle a microtask later
  assert.deepEqual(target.sent[0], { method: "Page.enable", params: undefined })
  assert.equal(outputs.find((entry) => entry.id === 2)?.sessionId, session, "the reply rides the caller's session")
  // A nested session (an OOPIF the target spawned) passes through 1:1.
  facade.fromDriver('{"id":3,"sessionId":"nested-7","method":"Runtime.enable"}')
  await sleepMs(0)
  assert.deepEqual(target.sent[1], { method: "Runtime.enable", params: undefined, sessionId: "nested-7" })
  // The target's own top-level event wears the minted session; a
  // nested event keeps its own.
  target.emit({ method: "Page.loadEventFired", params: { at: 1 } })
  assert.equal(outputs.find((entry) => entry.method === "Page.loadEventFired")?.sessionId, session)
  target.emit({ method: "Runtime.consoleAPICalled", params: {}, sessionId: "nested-7" })
  assert.equal(outputs.find((entry) => entry.method === "Runtime.consoleAPICalled")?.sessionId, "nested-7")
})

test("the pane's life is never the driver's: Browser.close and Target.createTarget refuse teaching whose it is; unknown methods and failures answer errors", async () => {
  const { target, outputs, facade } = facadeRig()
  facade.fromDriver('{"id":1,"method":"Browser.close"}')
  assert.match(outputs[0]?.error?.message ?? "", /view law|withdraw the view/)
  facade.fromDriver('{"id":2,"method":"Target.createTarget","params":{"url":"about:blank"}}')
  assert.match(outputs[1]?.error?.message ?? "", /one pane, one view/)
  facade.fromDriver('{"id":3,"method":"Browser.grantPermissions"}')
  assert.match(outputs[2]?.error?.message ?? "", /Browser\.grantPermissions/)
  facade.fromDriver('{"id":4,"method":"Target.attachToTarget","params":{"targetId":"t1"}}')
  const session = (outputs.find((entry) => entry.id === 4)?.result as { sessionId: string }).sessionId
  facade.fromDriver(JSON.stringify({ id: 5, sessionId: session, method: "Boom.fail" }))
  await sleepMs(0)
  assert.equal(outputs.find((entry) => entry.id === 5)?.error?.message, "boom", "a debugger failure crosses as a protocol error, never silence")
  // The pane's LIFE has three doors and all refuse: Browser.close,
  // Target.closeTarget, and the one session-level interception —
  // Page.close would kill the pane's content under a living view.
  facade.fromDriver('{"id":6,"method":"Target.closeTarget","params":{"targetId":"t1"}}')
  assert.match(outputs.find((entry) => entry.id === 6)?.error?.message ?? "", /may not close the pane/)
  facade.fromDriver(JSON.stringify({ id: 7, sessionId: session, method: "Page.close" }))
  assert.match(outputs.find((entry) => entry.id === 7)?.error?.message ?? "", /disconnect instead of closing the page/)
  assert.ok(!target.sent.some((entry) => entry.method === "Page.close"), "the close never reaches the page")
})

test("a fresh pane is never a dead page: the start page is self-contained, states readiness, and hands the human a way in", () => {
  assert.ok(START_PAGE_URL.startsWith("data:text/html"), "no network, nothing to break")
  const page = decodeURIComponent(START_PAGE_URL.slice(START_PAGE_URL.indexOf(",") + 1))
  assert.match(page, /Search or enter address/, "the human has no URL bar — this page is their way in")
  assert.match(page, /never lands on the record/, "the pane states the input law")
  assert.ok(!/src=|href=|fetch\(|import/.test(page), "self-contained: no external reach")
})

test("a pane rectangle is clamped before the compositor: malformed rects have no representation", () => {
  assert.deepEqual(clampBounds({ x: 10.7, y: -5, width: 300.2, height: 200 }), { x: 10, y: 0, width: 300, height: 200 })
  assert.equal(clampBounds({ x: Number.NaN, y: 0, width: 10, height: 10 }), undefined)
  assert.equal(clampBounds({ x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 10 }), undefined)
  assert.equal(clampBounds("nonsense"), undefined)
  assert.equal(clampBounds({ x: 0, y: 0, width: 99999999, height: 10 })?.width, 16384)
})

test("smoke: the shell boots through its fences and states readiness", { timeout: 60_000 }, async (t) => {
  const bin = join(desktop, "node_modules", ".bin", "electron")
  const dist = join(desktop, "dist", "main.cjs")
  if (!existsSync(bin) || !existsSync(dist)) {
    t.skip("electron not installed or shell not bundled — `npm --prefix clients/desktop install && npm --prefix clients/desktop run bundle`")
    return
  }
  const ready = await new Promise<{ event: string; scope: string; version: string; capabilities: { attachHost: boolean }; paneDriven: boolean }>((resolve, reject) => {
    const child = spawnShell(bin, desktop, { ...process.env, BERRY_SMOKE: "1" })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`the shell never stated readiness: ${stderr}`))
    }, 45_000)
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
      for (const line of stdout.split("\n")) {
        try {
          const parsed = JSON.parse(line) as { event?: string; scope?: string }
          if (parsed.event === "ready" && parsed.scope === "desktop-shell") {
            clearTimeout(timer)
            resolve(parsed as never)
            return
          }
        } catch {
          continue
        }
      }
    })
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.once("error", reject)
    child.once("exit", (code) => {
      if (!stdout.includes("desktop-shell")) reject(new Error(`shell exited ${code} before readiness: ${stderr}`))
    })
  })
  assert.equal(ready.version, "0.2.1")
  assert.equal(ready.capabilities.attachHost, true, "the shell hosts attach panes and says so")
  assert.equal(ready.paneDriven, true, "a real pane answered the driver's protocol through the per-pane facade")
})

test("the whole chain: a driver crosses the machine relay into the shell's pane and the real page answers", { timeout: 60_000 }, async (t) => {
  const bin = join(desktop, "node_modules", ".bin", "electron")
  const dist = join(desktop, "dist", "main.cjs")
  if (!existsSync(bin) || !existsSync(dist)) {
    t.skip("electron not installed or shell not bundled — `npm --prefix clients/desktop install && npm --prefix clients/desktop run bundle`")
    return
  }
  // The machine's part: the real attach register and door.
  let chainMint = 0
  const attaches = new AttachRegister({ mint: () => `chaintoken-${(chainMint += 1)}-0123456789ab` })
  const server = createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })
  server.on("upgrade", (req, socket) => {
    handleAttachUpgrade(attaches, req, socket, new URL(req.url ?? "/", "http://t"))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  const main = headNameFrom("main")
  const procId = processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [] }, provenance: { kind: "machine", data: null }, parents: [] }).id)
  const opened = attaches.provision(main, procId, { offer: "desktop-pane", label: "Chain", raise: false })
  const chainDrive = opened.drivePath.slice("/attach/".length)
  const session = attaches.driveSession(chainDrive)
  assert.ok(session !== undefined)

  // The shell's part: host that wire as a real pane and stay alive.
  const shell = spawnShell(bin, desktop, { ...process.env, BERRY_SMOKE: "1", BERRY_SMOKE_WIRE: `http://127.0.0.1:${port}${opened.path}` })
  let logs = ""
  shell.stdout.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))
  shell.stderr.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))
  try {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline && !session.hostConnected()) await sleepMs(100)
    assert.ok(session.hostConnected(), `the shell never took host tenancy: ${logs}`)
    // The tenancy flips at WS open, inside host(); the ready line
    // prints after host() resolves — wait for it, never race it.
    const readyWall = Date.now() + 10_000
    while (Date.now() < readyWall && !logs.includes('"wireHosted":true')) await sleepMs(100)
    assert.match(logs, /"wireHosted":true/)

    // The driver's part: pure protocol through the relay, as any
    // foreign tool would connect.
    const driver = new WebSocket(`ws://127.0.0.1:${port}/attach/${chainDrive}`)
    const answers: string[] = []
    driver.addEventListener("message", (event) => {
      if (typeof event.data === "string") answers.push(event.data)
    })
    await new Promise<void>((resolve, reject) => {
      driver.addEventListener("open", () => resolve())
      driver.addEventListener("error", () => reject(new Error("driver connect failed")))
    })
    const until = async (condition: () => boolean): Promise<void> => {
      const wall = Date.now() + 15_000
      while (Date.now() < wall && !condition()) await sleepMs(50)
      assert.ok(condition(), `chain answer never arrived: ${answers.join(" | ")} :: ${logs}`)
    }
    driver.send('{"id":1,"method":"Browser.getVersion"}')
    await until(() => answers.some((line) => line.includes('"Chrome/')))
    driver.send('{"id":2,"method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}}')
    await until(() => answers.some((line) => line.includes("Target.attachedToTarget")))
    const attachedLine = answers.find((line) => line.includes("Target.attachedToTarget"))
    const chainSession = (JSON.parse(attachedLine ?? "{}") as { params?: { sessionId?: string } }).params?.sessionId
    assert.ok(chainSession !== undefined)
    driver.send(JSON.stringify({ id: 3, sessionId: chainSession, method: "Page.navigate", params: { url: "data:text/html,<title>WIRE-42</title>chained" } }))
    await until(() => answers.some((line) => line.includes('"id":3') && line.includes("result")))
    // The evaluate races the navigation's commit — poll until the new
    // document's title answers.
    let evaluateId = 100
    const wall = Date.now() + 15_000
    while (Date.now() < wall && !answers.some((line) => line.includes("WIRE-42"))) {
      evaluateId += 1
      driver.send(JSON.stringify({ id: evaluateId, sessionId: chainSession, method: "Runtime.evaluate", params: { expression: "document.title", returnByValue: true } }))
      await sleepMs(300)
    }
    assert.ok(answers.some((line) => line.includes("WIRE-42")), `the driven title never answered: ${answers.slice(-3).join(" | ")}`)
    driver.close()
  } finally {
    const gone = new Promise<void>((resolve) => shell.once("exit", () => resolve()))
    shell.kill("SIGTERM")
    await Promise.race([gone, sleepMs(3000).then(() => shell.kill("SIGKILL"))])
    server.close()
    server.closeAllConnections?.()
  }
})

test("the standard driving tool crosses whole: Playwright connectOverCDP through the relay finds the pane, drives it, and cannot end its life", { timeout: 90_000 }, async (t) => {
  const bin = join(desktop, "node_modules", ".bin", "electron")
  const dist = join(desktop, "dist", "main.cjs")
  const pwEntry = join(desktop, "node_modules", "playwright-core", "index.mjs")
  if (!existsSync(bin) || !existsSync(dist) || !existsSync(pwEntry)) {
    t.skip("electron/playwright-core not installed or shell not bundled — npm --prefix clients/desktop install && run bundle")
    return
  }
  let pwMint = 0
  const attaches = new AttachRegister({ mint: () => `pwtoken-${(pwMint += 1)}-0123456789abcd` })
  const server = createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })
  server.on("upgrade", (req, socket) => {
    handleAttachUpgrade(attaches, req, socket, new URL(req.url ?? "/", "http://t"))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  const main = headNameFrom("main")
  const procId = processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [] }, provenance: { kind: "machine", data: null }, parents: [] }).id)
  const opened = attaches.provision(main, procId, { offer: "desktop-pane", label: "PW", raise: false })
  const pwDrive = opened.drivePath.slice("/attach/".length)
  const session = attaches.driveSession(pwDrive)
  assert.ok(session !== undefined)
  const shell = spawnShell(bin, desktop, { ...process.env, BERRY_SMOKE: "1", BERRY_SMOKE_WIRE: `http://127.0.0.1:${port}${opened.path}` })
  let logs = ""
  shell.stdout.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))
  shell.stderr.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))
  try {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline && !session.hostConnected()) await sleepMs(100)
    assert.ok(session.hostConnected(), `the shell never took host tenancy: ${logs}`)

    // Resolved against the shell's own node_modules — the repo root
    // holds no playwright; the specifier stays a literal for the walls.
    const requireDesktop = createRequire(join(desktop, "package.json"))
    const { chromium } = requireDesktop("playwright-core") as {
      chromium: {
        connectOverCDP: (endpoint: string, options?: { timeout?: number }) => Promise<{
          contexts: () => Array<{ pages: () => Array<{ url: () => string; goto: (url: string, options?: { timeout?: number }) => Promise<unknown>; title: () => Promise<string> }>; newPage: () => Promise<unknown> }>
          close: () => Promise<void>
        }>
      }
    }
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}/attach/${pwDrive}`, { timeout: 20_000 })
    const context = browser.contexts()[0]
    assert.ok(context !== undefined, "the pane's context is visible to the standard tool")
    const page = context.pages()[0]
    assert.ok(page !== undefined, "the EXISTING pane page is visible — the class where Playwright saw none and demanded Target.createTarget")
    await page.goto("data:text/html,<title>PW-E2E-42</title>driven", { timeout: 20_000 })
    assert.equal(await page.title(), "PW-E2E-42", "the driver's navigation crossed relay, shell and pane")
    await assert.rejects(context.newPage(), /one pane, one view/, "a second page refuses teaching whose the pane is")
    await browser.close().catch(() => undefined)
    assert.ok(session.hostConnected(), "the driver's teardown never ends the pane's life — the view law owns it")
  } finally {
    const gone = new Promise<void>((resolve) => shell.once("exit", () => resolve()))
    shell.kill("SIGTERM")
    await Promise.race([gone, sleepMs(3000).then(() => shell.kill("SIGKILL"))])
    server.close()
    server.closeAllConnections?.()
  }
})
