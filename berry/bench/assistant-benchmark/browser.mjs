// The rehearsal's physical page host: WebArena's, without accounts. Berry drives the shared PageProtocol via MCP as in
// production; this host only witnesses: a minimal HAR (no bodies), every main-frame page with its status and title,
// and the last page's picture. It evades nothing: no stealth, no proxy, no spoofed identity. A wall is recorded.
import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import WebSocket from "ws"

const require = createRequire(import.meta.url)
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright")
const { PageProtocol } = require("../../adapters/browser/page-protocol.cjs")

async function host(config) {
  const record = join(config.directory, "browser")
  mkdirSync(record, { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), "berry-assistant-benchmark-browser-"))
  const id = randomUUID()
  writeFileSync(join(record, id + ".started"), "started\n")
  let context, page, socket, protocol, mainSession, closed = false, serial = 0, pictured
  const pending = new Map()
  const send = value => { if (!closed) process.stdout.write(JSON.stringify(value) + "\n") }
  // The last page stands on disk as soon as it loads: the machine gives a closing host five seconds and no more.
  const picture = async () => {
    if (!page || page.isClosed()) return
    const state = { time: new Date().toISOString(), url: page.url(), title: await page.title().catch(() => "") }
    await page.screenshot({ path: join(record, id + ".png"), timeout: 1500 }).then(() => { state.screenshot = id + ".png" }, () => {})
    writeFileSync(join(record, id + ".final.json"), JSON.stringify(state, null, 2) + "\n")
  }
  const close = async () => {
    if (closed) return
    closed = true
    clearTimeout(lease); clearTimeout(pictured)
    const bound = setTimeout(() => process.exit(1), 4500)
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("Browser ended")) }
    pending.clear()
    try {
      if (context) {
        await picture().catch(() => {})
        await context.close() // Playwright writes the HAR here.
        writeFileSync(join(record, id + ".complete"), "closed\n")
      }
    } finally {
      socket?.terminate()
      rmSync(profile, { recursive: true, force: true })
      clearTimeout(bound)
      process.exit(0)
    }
  }
  const fault = error => {
    if (closed) return
    writeFileSync(join(record, id + ".error"), String(error))
    send({ kind: "fault", message: String(error) }); void close()
  }
  let lease = setTimeout(() => void close(), 15_000)
  function cdp(method, params = {}, sessionId) {
    if (closed || pending.size >= 64) return Promise.reject(new Error("Browser command capacity unavailable"))
    const id = ++serial
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("CDP timeout")); fault("CDP timeout") }, 30_000)
      pending.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }
  async function boot(url) {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: config.chromium, headless: true, viewport: { width: 1280, height: 800 },
      args: ["--remote-debugging-port=0", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
      recordHar: { path: join(record, id + ".har"), content: "omit", mode: "minimal" },
    })
    page = context.pages()[0]
    // Every main-frame document with the status the site answered and the title it stood under: the walls are read here.
    page.on("response", response => {
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame())
        appendFileSync(join(record, id + ".pages.jsonl"), JSON.stringify({ time: new Date().toISOString(), event: "document", url: response.url(), status: response.status() }) + "\n")
    })
    page.on("load", () => { void (async () => {
      appendFileSync(join(record, id + ".pages.jsonl"), JSON.stringify({ time: new Date().toISOString(), event: "load", url: page.url(), title: await page.title().catch(() => "") }) + "\n")
      clearTimeout(pictured); pictured = setTimeout(() => void picture().catch(() => {}), 1200)
    })().catch(() => {}) })
    const inspect = await context.newCDPSession(page)
    const { targetInfo } = await inspect.send("Target.getTargetInfo")
    await inspect.detach()
    const [port, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").trim().split("\n")
    socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { maxPayload: 16 * 1024 * 1024 })
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject) })
    socket.on("error", fault)
    socket.on("message", data => {
      const message = JSON.parse(data.toString())
      if (message.id !== undefined) {
        const item = pending.get(message.id)
        if (!item) return
        clearTimeout(item.timer); pending.delete(message.id)
        if (message.error) item.reject(new Error(message.error.message))
        else item.resolve(message.result)
      } else if (message.sessionId && protocol) {
        protocol.event(message.method, message.params, message.sessionId === mainSession ? undefined : message.sessionId)
      }
    })
    mainSession = (await cdp("Target.attachToTarget", { targetId: targetInfo.targetId, flatten: true })).sessionId
    const command = (method, params, sessionId) => cdp(method, params, method === "Browser.getVersion" ? undefined : sessionId ?? mainSession)
    protocol = new PageProtocol({ debugger: { sendCommand: command },
      captureScreenshot: params => command("Page.captureScreenshot", params) }, value => send({ kind: "cdp", value }))
    // Like the production host, a popup navigates the owned page; each browser open owns one page.
    context.on("page", popup => { void (async () => {
      await popup.waitForLoadState("domcontentloaded").catch(() => {})
      const url = popup.url()
      await popup.close()
      if (/^https?:/.test(url)) await page.goto(url)
    })().catch(fault) })
    await page.goto(url, { waitUntil: "commit", timeout: 30_000 })
    send({ kind: "ready" })
  }
  let ready
  const lines = createInterface({ input: process.stdin })
  lines.on("line", line => {
    try {
      const message = JSON.parse(line)
      if (message.kind === "heartbeat") { clearTimeout(lease); lease = setTimeout(() => void close(), 15_000) }
      else if (message.kind === "start" && !ready) { ready = boot(message.url); void ready.catch(fault) }
      else if (message.kind === "command") {
        const value = message.value
        void ready.then(() => protocol.command(value)).then(
          result => send({ kind: "cdp", value: { id: value.id, result } }),
          error => send({ kind: "cdp", value: { id: value.id, error: { code: -32000, message: String(error) } } }),
        )
      } else if (!["viewers", "geometry", "end"].includes(message.kind)) throw new Error("Unsupported benchmark host message")
    } catch (error) { fault(error) }
  })
  lines.once("close", () => void close())
  process.once("SIGTERM", () => void close())
  process.once("SIGINT", () => void close())
}

if (process.argv[2] === "--executable") console.log(chromium.executablePath())
else if (process.argv[2] === "--host") await host(JSON.parse(readFileSync(process.argv[3], "utf8")))
