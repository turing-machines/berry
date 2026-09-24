import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { BROWSER_ATTACH, Composition } from "../composition/runtime.ts"
import { BerryServer } from "../server/server.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { parseJson } from "../utils/parse-json.cjs"
import WebSocket from "ws"
import { once } from "node:events"
import { McpClient } from "../seed/mcp/client.ts"
import { jsonObject } from "../utils/json.ts"
import { eraseDirectory } from "../adapters/storage/erase-directory.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendValue } from "../processor/invocation.ts"

const { chromium } = createRequire(import.meta.url)("playwright")
const executable = process.env.BERRY_TEST_CHROMIUM ?? chromium.executablePath()
const until = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error("Browser observation timed out")
}

test("a process browser serves the same CDP page and cast without Desktop", { skip: !existsSync(executable), timeout: 40_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-hosted-browser-"))
  const site = createServer((_req, res) => {
    res.setHeader("content-type", "text/html")
    res.end('<!doctype html><title>Hosted fixture</title><style>body{margin:0}button{width:150px;height:80px}input{display:block}</style><button onclick="this.textContent=\'Clicked\'">Click me</button><input aria-label="Note"><a href="/popup" target="_blank">Popup</a><script>console.error("fixture console error")</script>')
  })
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve))
  const sitePort = (site.address() as { port: number }).port
  const runtime = new Composition({
    environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "fixture", LOG: "off" },
    computer: { spawn: async () => { throw new Error("fixture cannot run machine tools") }, reset: () => eraseDirectory(join(root, "workspace")) },
    files: new FileSystem({ root: join(root, "workspace"), create: true }),
    models: { create: () => ({ generate: async () => ({ items: [], finishReason: "stop" }) }) },
    catalog: ModelCatalog.fromText("providers:\n  fixture:\n    protocol: openai\n    auth_env: UNUSED\nmodels:\n  fixture:\n    provider: fixture\n    wire: fixture\n    max_output: 128\n"),
    browserCommand: [process.execPath, join(import.meta.dirname, "../adapters/browser/chromium-host.ts"), executable, "--no-sandbox", "--profile-root", join(root, "browser-profile")],
  })
  await runtime.ready
  const server = new BerryServer({ runtime })
  await server.listen(0)
  t.after(async () => { await runtime.shutdown(); await server.close(); site.closeAllConnections(); await new Promise<void>(resolve => site.close(() => resolve())); rmSync(root, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${server.address()!.port}`
  const session = runtime.browsers.open(randomUUID(), `http://127.0.0.1:${sitePort}`)
  const view = session.snapshot().view!
  assert.ok(view)
  const frames: any[] = []
  const viewer = new WebSocket(`${base.replace("http", "ws")}/cast/${view}/view`)
  viewer.on("message", data => { const message = parseJson(data.toString()) as any; if (message.event === "frame") frames.push(message.value) })
  t.after(() => viewer.terminate())
  await once(viewer, "open")
  for (let n = 0; n < 1000; n++) {
    viewer.send(JSON.stringify({ action: "geometry", value: { width: 640 + n % 64, height: 480 } }))
    viewer.send(JSON.stringify({ action: "input", value: { kind: "mouse", type: "mouseMoved", x: n % 200, y: 20, buttons: 0 } }))
  }
  assert.deepEqual(runtime.casts.list(), [], "embedded browser is not duplicated in Screens")
  await until(() => session.snapshot().connected || !!session.snapshot().error)
  assert.equal(session.snapshot().error, undefined)
  const attached = await chromium.connectOverCDP(`${base.replace("http", "ws")}/browser/${session.driveToken}/drive`, { noDefaults: true, timeout: 10_000 })
  t.after(() => attached.close())
  const page = attached.contexts()[0].pages()[0]
  await page.waitForLoadState("domcontentloaded", { timeout: 5000 })
  assert.equal(await page.evaluate("document.title"), "Hosted fixture", "frame initialization precedes its main execution context")
  assert.equal(await page.title(), "Hosted fixture")
  // Chromium tells the automation what the page said before it listened, and the relay keeps the page's errors.
  assert.deepEqual(session.consoleErrors(), ["fixture console error"])
  // The model's open of the page that stands loads it afresh in its session, the automation still on it.
  const memory = volatileMemory()
  const argument = appendValue(memory, { action: "open", url: `http://127.0.0.1:${sitePort}`, title: "Hosted fixture" })
  const reloaded = jsonObject(parseJson(new TextDecoder().decode(memory.get(await runtime.browsers.execute(memory, { request: argument, tool: argument, argument, slot: 0 }))!.data())), "reloaded receipt")
  assert.equal(reloaded["id"], session.id)
  assert.match(String(reloaded["reloaded"]), /loaded afresh at its address in that session, whose automation drives it still/)
  assert.deepEqual(reloaded["consoleErrors"], ["fixture console error"], "the reloaded page said it again, and it stands once")
  assert.equal(runtime.browsers.list().length, 1)
  assert.equal(await page.evaluate("document.title"), "Hosted fixture", "the automation drives the reloaded page")
  assert.equal((await page.screenshot()).subarray(1, 4).toString(), "PNG")
  await page.getByRole("button").click()
  assert.equal(await page.getByRole("button").innerText(), "Clicked")
  await page.getByRole("link").click()
  await until(() => page.url().endsWith("/popup"))
  assert.equal(attached.contexts()[0].pages().length, 1)
  await attached.close()
  const driver = new WebSocket(`${base.replace("http", "ws")}/browser/${session.driveToken}/drive`)
  t.after(() => driver.terminate())
  await once(driver, "open")
  let serial = 0
  const call = (method: string, params = {}): Promise<any> => new Promise((resolve, reject) => {
    const id = ++serial
    const timer = setTimeout(() => { driver.off("message", read); reject(new Error("CDP reply timed out")) }, 5000)
    const read = (bytes: WebSocket.RawData): void => {
      const reply = parseJson(bytes.toString()) as any
      if (reply.id !== id) return
      clearTimeout(timer); driver.off("message", read)
      if (reply.error) reject(new Error(reply.error.message))
      else resolve(reply.result)
    }
    driver.on("message", read)
    driver.send(JSON.stringify({ id, method, params }))
  })
  const input = async (action: string, body: unknown) => {
    const reply = await fetch(`${base}/cast/${view}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    assert.equal(reply.status, 200, await reply.text())
  }
  await input("geometry", { width: 640, height: 480 })
  await until(() => frames.some(frame => frame.width === 640 && frame.height === 480))
  assert.equal(Buffer.from(frames.at(-1).data, "base64").subarray(0, 2).toString("hex"), "ffd8")
  const pixels = await call("Runtime.evaluate", { expression: `new Promise(resolve => { const image = new Image(); image.onload = () => resolve([image.naturalWidth, image.naturalHeight]); image.src = ${JSON.stringify(`data:image/jpeg;base64,${frames.at(-1).data}`)} })`, awaitPromise: true, returnByValue: true })
  assert.deepEqual(pixels.result.value, [640, 480], "encoded pixels match the declared viewport, not the original Chromium window")
  await input("input", { kind: "mouse", type: "mousePressed", x: 30, y: 90, button: "left" })
  await input("input", { kind: "mouse", type: "mouseReleased", x: 30, y: 90, button: "left" })
  await input("input", { kind: "key", type: "keyDown", key: "a", code: "KeyA", text: "a", modifiers: 0 })
  await input("input", { kind: "key", type: "keyUp", key: "a", code: "KeyA", text: "a", modifiers: 0 })
  await assert.rejects(call("Runtime.evaluate", { expression: "1" }), /user is controlling/)
  runtime.casts.find(view, "view")!.viewer("focus", { present: false })
  assert.equal((await call("Runtime.evaluate", { expression: "document.querySelector('input').value" })).result.value, "a", "human input reaches the same page the model reads")
  await call("Runtime.evaluate", { expression: "document.cookie='berry_test=retained; Max-Age=3600; Path=/'; localStorage.setItem('identity-fixture','retained')" })
  await assert.rejects(call("Page.close"), /owns this page/)
  await assert.rejects(call("Emulation.setDeviceMetricsOverride", { width: 2, height: 2, deviceScaleFactor: 1, mobile: false }), /Glass owns/)
  driver.close()
  await once(driver, "close")
  const second = await chromium.connectOverCDP(`${base.replace("http", "ws")}/browser/${session.driveToken}/drive`, { noDefaults: true, timeout: 10_000 })
  t.after(() => second.close())
  await second.contexts()[0].pages()[0].waitForLoadState("domcontentloaded", { timeout: 5000 })
  assert.equal(await second.contexts()[0].pages()[0].evaluate("document.title"), "Hosted fixture", "reconnection preserves reply/event ordering")
  assert.equal(await second.contexts()[0].pages()[0].title(), "Hosted fixture", "a new driver can read the standing page")
  await second.close()
  const mcp = new McpClient(process.execPath, [join(dirname(createRequire(import.meta.url).resolve("@playwright/mcp/package.json")), "cli.js"),
    "--cdp-endpoint", `${base.replace("http", "ws")}/browser/${session.driveToken}/drive`, "--output-dir", root], root)
  t.after(() => mcp.close())
  await mcp.start()
  // The pinned server reads its pages on a tab tool's first call alone: the composition attaches it with the
  // connection, so a tool that takes the current tab as it finds it, called first, finds the page.
  assert.equal(jsonObject(await mcp.execute(JSON.stringify({ id: 0, timeoutMs: 5000, ...BROWSER_ATTACH })), "attach result")["ok"], true)
  assert.equal(session.snapshot().driving, true, "the attached server drives the page")
  for (const [index, call] of [
    { tool: "browser_wait_for", args: { time: 0.1 } },
    { tool: "browser_snapshot", args: { filename: "snapshot.md" } },
    { tool: "browser_evaluate", args: { function: "() => ({title: document.title, note: document.querySelector('input').value})", filename: "dataset.json" } },
    { tool: "browser_take_screenshot", args: { filename: "evidence.png" } },
  ].entries()) {
    const result = jsonObject(await mcp.execute(JSON.stringify({ id: index + 1, timeoutMs: 5000, ...call })), "MCP result")
    assert.equal(result["ok"], true, JSON.stringify(result))
  }
  assert.match(readFileSync(join(root, "snapshot.md"), "utf8"), /textbox "Note".*: a/)
  assert.deepEqual(parseJson(readFileSync(join(root, "dataset.json"), "utf8")), { title: "Hosted fixture", note: "a" })
  assert.equal(readFileSync(join(root, "evidence.png")).subarray(1, 4).toString(), "PNG")
  await mcp.close()
  const ended = once(viewer, "close")
  runtime.browsers.close(session.id)
  await ended
  assert.equal(runtime.casts.find(view, "view"), undefined)
  await until(() => !second.isConnected())
  await runtime.reset()
  const reopened = runtime.browsers.open(randomUUID(), `http://127.0.0.1:${sitePort}`)
  const restored = await chromium.connectOverCDP(`${base.replace("http", "ws")}/browser/${reopened.driveToken}/drive`, { noDefaults: true, timeout: 10_000 })
  try {
    const page = restored.contexts()[0].pages()[0]
    // A late CDP attachment may miss lifecycle events; observe the standing DOM.
    await page.getByRole("button", { name: "Click me", exact: true }).waitFor()
    assert.match(await page.evaluate("document.cookie"), /berry_test=retained/)
    assert.equal(await page.evaluate("localStorage.getItem('identity-fixture')"), "retained")
  } finally { await restored.close() }
})

test("a missing browser executable reports a bounded failure and retires its display", { timeout: 20_000 }, async () => {
  const { ProcessBrowserHost } = await import("../adapters/browser/process-browser.ts")
  const { Casts } = await import("../world/cast.ts")
  const { Browsers } = await import("../world/browser.ts")
  const options = { token: randomUUID, clock: () => performance.now(), later: (callback: () => void, ms: number) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer) }, limit: 2 }
  const casts = new Casts(options)
  const host = new ProcessBrowserHost(["/missing/berry-browser"], casts)
  const browsers = new Browsers({ ...options, door: "http://127.0.0.1", open: session => host.open(session) })
  const session = browsers.open("failure", "https://example.com")
  await until(() => !!session.snapshot().error)
  assert.equal(session.snapshot().connected, false)
  assert.equal(casts.find(session.snapshot().view!, "view"), undefined)
  browsers.shutdown()
  await host.close()
})

test("a browser process that exits says its code and its stderr, and one that never stood is said as the machine's state", { timeout: 20_000 }, async () => {
  const { ProcessBrowserHost } = await import("../adapters/browser/process-browser.ts")
  const { Casts } = await import("../world/cast.ts")
  const { Browsers } = await import("../world/browser.ts")
  const options = { token: randomUUID, clock: () => performance.now(), later: (callback: () => void, ms: number) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer) }, limit: 4 }
  const ended = async (script: string): Promise<string> => {
    const casts = new Casts(options)
    const host = new ProcessBrowserHost([process.execPath, "-e", script], casts)
    const browsers = new Browsers({ ...options, door: "http://127.0.0.1", open: session => host.open(session) })
    const session = browsers.open("scripted", "https://example.com")
    await until(() => !!session.snapshot().error)
    browsers.shutdown()
    await host.close()
    return session.snapshot().error!
  }
  // Chromium's refusal of a profile another host locked, as the host process passes it on (hosted 2026-09-19).
  const refused = await ended("process.stderr.write('Chromium exited (21): The profile appears to be in use by another Chromium process (100) on another computer (46dd084776fd).\\n'); process.exit(21)")
  assert.match(refused, /^The browser cannot start on this machine, and opening again ends the same way until the cause is removed: its host process exited with code 21: Chromium exited \(21\): The profile appears to be in use/)
  assert.doesNotMatch(refused, /open it again/)
  assert.ok(refused.length <= 500)
  assert.match(await ended("process.exit(0)"), /^The browser cannot start on this machine.*its host process exited with code 0, its stderr empty$/)
  assert.match(await ended("process.kill(process.pid, 'SIGKILL')"), /its host process was ended by SIGKILL, its stderr empty$/)
  // A page that stood and then lost its process is no standing state: the process's ending alone.
  assert.match(await ended("console.log(JSON.stringify({ kind: 'ready' })); setTimeout(() => { process.stderr.write('out of memory\\n'); process.exit(3) }, 50)"), /^Browser process exited with code 3: out of memory$/)
})
