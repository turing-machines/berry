import { spawn } from "node:child_process"
import { isAbsolute } from "node:path"
import { createRequire } from "node:module"
import type { Readable, Writable } from "node:stream"
import { parseJson } from "../../utils/parse-json.cjs"
import { BrowserControls } from "./browser-controls.ts"
import { BrowserProfile } from "./browser-profile.ts"

const { PageProtocol } = createRequire(import.meta.url)("./page-protocol.cjs")
const executable = process.argv[2]
if (!executable || !isAbsolute(executable)) throw new Error("Pass an absolute Chromium executable")
const args = process.argv.slice(3)
const profileAt = args.indexOf("--profile-root")
const profileRoot = profileAt < 0 ? undefined : args.splice(profileAt, 2)[1]
if (profileAt >= 0 && !profileRoot || args.some(arg => arg !== "--no-sandbox")) throw new Error("Unknown browser host option")
const profile = new BrowserProfile(profileRoot)
const chromium = spawn(executable, [
  "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check",
  "--disable-dev-shm-usage", "--disable-background-networking", "--disable-extensions",
  // This page executes machine work even without a visible Glass window.
  "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
  "--disable-popup-blocking", "--window-size=1280,800", "--force-device-scale-factor=1",
  `--user-data-dir=${profile.directory}`, ...args, "--no-startup-window",
], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], detached: true })
const input = chromium.stdio[3] as Writable, output = chromium.stdio[4] as Readable
let ended = false, status = 0, serial = 0, mainSession = "", mainTarget = "", protocol: any
let diagnostics = ""
// A start says each step as it reaches it, and a start that stalls says the step it stalled on before the machine's
// wall falls: four opens "ran and wrote nothing" for 60 s each while the navigation to the machine's own page door
// waited on a SYN the host firewall dropped (Stan staging trace 2026-09-23).
let step = "starting Chromium", startWall: ReturnType<typeof setTimeout> | undefined
let geometry = { width: 1280, height: 800 }, revision = 0, viewers = false
let renderTimer: ReturnType<typeof setTimeout> | undefined
const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>()
const send = (value: unknown): void => {
  if (ended) return
  const line = JSON.stringify(value) + "\n"
  if (Buffer.byteLength(line) > 16 * 1024 * 1024 || process.stdout.writableLength > 16 * 1024 * 1024) { close(); return }
  process.stdout.write(line)
}
const close = (): void => {
  if (ended) return
  // Let Chromium flush cookies and local storage before the terminal bound.
  try { input.write(JSON.stringify({ id: ++serial, method: "Browser.close" }) + "\0") } catch {}
  ended = true
  clearTimeout(lease); clearTimeout(renderTimer); clearTimeout(startWall)
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("Browser ended")) }
  pending.clear()
  const finish = (): void => { try { profile.close() } finally { process.exit(status) } }
  if (chromium.pid === undefined || chromium.exitCode !== null || chromium.signalCode !== null) finish()
  else { chromium.once("exit", finish); setTimeout(() => { try { if (chromium.pid) process.kill(-chromium.pid, "SIGKILL") } catch {}; finish() }, 3000) }
}
const fault = (error: unknown): void => { send({ kind: "fault", message: error instanceof Error ? error.message : String(error) }); close() }
const reach = (value: string): void => { step = value; send({ kind: "milestone", value }) }
let lease = setTimeout(close, 15_000)
process.stdin.once("end", close)
process.stdin.once("error", close)
process.stdout.once("error", close)
process.once("SIGTERM", close)
process.once("SIGINT", close)
// Chromium going away on its own is this process's failure, said on the road every process has: its exit code and its
// stderr. A broken pipe used to close first and silently, so a Chromium that refused its profile (exit 21) reached the
// machine as an exit 0 with nothing written, and the tool said "open it again" seven times (hosted 2026-09-19).
const died = (code: number, what: string): void => { status = code; process.stderr.write(what + "\n"); close() }
chromium.once("spawn", () => reach("Chromium launched"))
chromium.once("error", error => died(1, `Chromium could not be run: ${error.message}`))
chromium.once("exit", (code, signal) => { if (!ended || status) died(code || 1, `Chromium exited (${signal ?? code}): ${diagnostics.slice(-1200).trim()}`) })
chromium.stderr?.on("data", (bytes: Buffer) => { diagnostics = (diagnostics + bytes.toString()).slice(-8192) })
for (const pipe of [input, output]) pipe.on("error", error => { if (!ended) died(1, `Chromium's control pipe failed: ${error.message}`) })

function cdp(method: string, params: unknown = {}, sessionId?: string): Promise<any> {
  if (ended || pending.size >= 64) return Promise.reject(new Error("Browser command capacity unavailable"))
  const id = ++serial
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error("Browser command timed out")); close() }, 60_000)
    pending.set(id, { resolve, reject, timer })
    const bytes = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0"
    if (Buffer.byteLength(bytes) > 8 * 1024 * 1024 || input.writableLength > 8 * 1024 * 1024) { fault(new Error("Chromium input exceeds its bound")); return }
    input.write(bytes)
  })
}
let buffer = ""
output.setEncoding("utf8")
async function receive(): Promise<void> {
  for await (const chunk of output) {
    buffer += chunk
    if (Buffer.byteLength(buffer) > 16 * 1024 * 1024) throw new Error("Chromium output exceeds its bound")
    let at: number
    while ((at = buffer.indexOf("\0")) >= 0) {
      const message = parseJson(buffer.slice(0, at)) as any
      buffer = buffer.slice(at + 1)
      if (message.id !== undefined) {
        const item = pending.get(message.id)
        if (!item) continue
        pending.delete(message.id); clearTimeout(item.timer)
        if (message.error) item.reject(new Error(String(message.error.message)))
        else item.resolve(message.result)
        // A pipe chunk can contain a command reply followed by dependent events.
        // Drain the complete protocol promise chain before forwarding those events;
        // otherwise clients see execution contexts before their frame-tree reply.
        await new Promise<void>(resolve => setImmediate(resolve))
      } else if (!message.sessionId && message.method === "Target.targetCreated" && mainTarget && message.params.targetInfo.type === "page" && message.params.targetInfo.targetId !== mainTarget) {
        void cdp("Target.closeTarget", { targetId: message.params.targetInfo.targetId }).catch(fault)
      } else if (message.sessionId && protocol) {
        if (message.sessionId === mainSession && message.method === "Page.windowOpen" && /^https?:\/\//.test(message.params.url)) {
          void cdp("Page.navigate", { url: message.params.url }, mainSession).catch(fault)
        }
        protocol.event(message.method, message.params, message.sessionId === mainSession ? undefined : message.sessionId)
      }
    }
  }
}
void receive().catch(fault)

async function boot(url: string): Promise<void> {
  mainTarget = (await cdp("Target.createTarget", { url: "about:blank" })).targetId
  mainSession = (await cdp("Target.attachToTarget", { targetId: mainTarget, flatten: true })).sessionId
  reach("page attached")
  const command = (method: string, params?: unknown, sessionId?: string): Promise<any> =>
    cdp(method, params, method === "Browser.getVersion" ? undefined : sessionId ?? mainSession)
  protocol = new PageProtocol({ debugger: { sendCommand: command }, captureScreenshot: async (params: any) => {
    if (params.clip && (![params.clip.x, params.clip.y, params.clip.width, params.clip.height, params.clip.scale].every(Number.isFinite) ||
      params.clip.width <= 0 || params.clip.height <= 0 || params.clip.scale <= 0 || params.clip.width * params.clip.height * params.clip.scale ** 2 > 16_777_216)) throw new Error("Screenshot exceeds its pixel bound")
    return command("Page.captureScreenshot", params)
  } }, (value: unknown) => send({ kind: "cdp", value }))
  await command("Emulation.setDeviceMetricsOverride", { ...geometry, deviceScaleFactor: 1, mobile: false })
  // Downloads are tenant files. The page never chooses a host filesystem path.
  await cdp("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: process.cwd() })
  await cdp("Target.setDiscoverTargets", { discover: true })
  await command("Page.enable")
  // A popup navigates this owned page; it cannot create an unbounded tab tree.
  await command("Page.setWebLifecycleState", { state: "active" })
  // The address alone: the path of an own page carries the browser's drive capability.
  reach(`navigating to ${new URL(url).host}`)
  const navigation = await command("Page.navigate", { url })
  if (navigation.errorText) throw new Error(`Browser navigation failed: ${navigation.errorText}`)
  clearTimeout(startWall)
  send({ kind: "ready" })
  void render()
}

async function render(): Promise<void> {
  if (ended) return
  try {
    const version = revision, size = geometry
    if (viewers && revision % 2 === 0 && process.stdout.writableLength < 1_048_576) {
      const metrics = await cdp("Page.getLayoutMetrics", {}, mainSession)
      const viewport = metrics.cssVisualViewport ?? metrics.visualViewport
      const frame = await cdp("Page.captureScreenshot", { format: "jpeg", quality: 70, captureBeyondViewport: false,
        clip: { x: viewport.pageX, y: viewport.pageY, ...size, scale: 1 } }, mainSession)
      if (version === revision) send({ kind: "frame", value: { ...size, data: frame.data } })
    }
  } catch (error) { fault(error) }
  if (!ended) renderTimer = setTimeout(() => void render(), 250)
}

async function control(kind: string, value: any): Promise<void> {
  if (kind === "geometry") {
    if (![value?.width, value?.height].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 4096)) throw new Error("Invalid browser geometry")
    if (value.width === geometry.width && value.height === geometry.height) return
    revision += 1
    await cdp("Emulation.setDeviceMetricsOverride", { width: value.width, height: value.height, deviceScaleFactor: 1, mobile: false }, mainSession)
    geometry = { width: value.width, height: value.height }
    revision += 1
  } else if (kind === "viewers") viewers = value?.count === 1
  else if (kind === "input") {
    if (value.kind === "mouse") {
      const { kind: _kind, ...params } = value
      if (!["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"].includes(params.type) || ![params.x, params.y].every(Number.isFinite)) throw new Error("Invalid browser pointer input")
      await cdp("Input.dispatchMouseEvent", { ...params, ...(params.type === "mousePressed" || params.type === "mouseReleased" ? { clickCount: 1 } : {}) }, mainSession)
    } else if (value.kind === "key") {
      const { kind: _kind, ...params } = value
      if (params.type === "insertText") {
        if (typeof params.text !== "string" || params.text.length > 4096) throw new Error("Invalid browser text input")
        await cdp("Input.insertText", { text: params.text }, mainSession)
      } else {
        if (!["keyDown", "keyUp"].includes(params.type) || typeof params.key !== "string" || params.key.length > 100) throw new Error("Invalid browser key input")
        await cdp("Input.dispatchKeyEvent", { ...params, text: params.type === "keyDown" && !(params.modifiers & 7) ? params.text : "" }, mainSession)
      }
    } else throw new Error("Invalid browser input")
  } else if (kind !== "end") throw new Error("Unknown browser control")
}

let lines = "", controls: BrowserControls | undefined, active = 0
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk: string) => {
  try {
    lines += chunk
    if (Buffer.byteLength(lines) > 8 * 1024 * 1024) throw new Error("Browser input exceeds its bound")
    let at: number
    while ((at = lines.indexOf("\n")) >= 0) {
      const message = parseJson(lines.slice(0, at)) as any; lines = lines.slice(at + 1)
      if (message.kind === "heartbeat") { clearTimeout(lease); lease = setTimeout(close, 15_000); continue }
      if (!controls) {
        if (message.kind !== "start" || typeof message.url !== "string" || !/^https?:\/\//.test(message.url)) throw new Error("Browser needs an initial HTTP(S) page")
        if (!Number.isSafeInteger(message.within) || message.within < 1000 || message.within > 600_000) throw new Error("Browser start needs its bound in milliseconds")
        const within: number = message.within, address = new URL(message.url).host
        startWall = setTimeout(() => fault(new Error(step.startsWith("navigating")
          ? `Chromium launched and attached its page, and ${address} did not answer its navigation within ${within} ms`
          : `The browser start stalled at "${step}" for ${within} ms`)), within)
        controls = new BrowserControls(boot(message.url), control, fault)
      } else if (message.kind === "command") {
        if (++active > 32) throw new Error("Browser command limit reached")
        const command = message.value
        void controls.barrier().then(async () => {
          if (/^(Emulation\.(set|clear)DeviceMetricsOverride|Page\.(start|stop)Screencast)$/.test(command.method)) throw new Error("Glass owns the browser viewport")
          return protocol.command(command)
        }).then(result => send({ kind: "cdp", value: { id: command.id, result } }), error => send({ kind: "cdp", value: { id: command.id, error: { code: -32000, message: String(error.message) } } }))
          .finally(() => { active -= 1 })
      } else {
        controls.push(message.kind, message.value)
      }
    }
  } catch (error) { fault(error) }
})
