import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { randomBytes } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import pty from "node-pty"
import { WebSocket, WebSocketServer } from "ws"
import { parseJson } from "../../utils/parse-json.cjs"
import { isJsonObject } from "../../utils/json.ts"
import { TerminalProjection } from "./projection.ts"

const INPUT_BYTES = 64 * 1024
const WIRE_BYTES = 2 * 1024 * 1024
/** The agent's text is one line of the shell's, what a person types before Enter: a program or a file is written
 * with write_file and run by name (desktop 2026-09-16: a script pasted as lines broke PowerShell's parser twice, then
 * rode as forty Add-Content commands in one 3.4 KB line, the person watching a terminal fill with echo). */
const LINE_BYTES = 1024

/** Installed Computer software: a PTY and its own page. Berry sees an ordinary process and browser. */
export async function openTerminal(options: Readonly<{ title?: string; cwd?: string; shell?: string; args?: string[] }> = {}) {
  const title = options.title ?? "Terminal"
  if (!title.trim() || title.length > 200) throw new Error("Terminal title must contain 1..200 characters")
  const require = createRequire(import.meta.url)
  const assets = new Map([
    ["", { type: "text/html; charset=utf-8", bytes: readFileSync(join(import.meta.dirname, "viewer.html")) }],
    ["xterm.js", { type: "text/javascript", bytes: readFileSync(require.resolve("@xterm/xterm")) }],
    ["xterm.css", { type: "text/css", bytes: readFileSync(join(dirname(require.resolve("@xterm/xterm/package.json")), "css/xterm.css")) }],
    ["fit.js", { type: "text/javascript", bytes: readFileSync(require.resolve("@xterm/addon-fit")) }],
  ])
  const token = randomBytes(24).toString("hex"), path = `/${token}/`
  const projection = new TerminalProjection()
  const sockets = new Set<WebSocket>()
  const wss = new WebSocketServer({ noServer: true, maxPayload: INPUT_BYTES, perMessageDeflate: false })
  let origin = "", closed = false, exited: number | undefined, revision = 0, lastOutput = performance.now()
  let closing: Promise<void> | undefined, busy = false
  let finalScreen: ReturnType<TerminalProjection["snapshot"]> | undefined
  const send = (socket: WebSocket, value: unknown): void => {
    const message = JSON.stringify(value)
    if (socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount + Buffer.byteLength(message) > WIRE_BYTES) { socket.close(1009, "Viewer fell behind; reconnect for current state"); return }
    socket.send(message)
  }
  const broadcast = (value: unknown): void => { for (const socket of sockets) send(socket, value) }
  const server = createServer((request, response) => {
    const name = request.url?.startsWith(path) ? request.url.slice(path.length) : undefined
    const asset = name === undefined ? undefined : assets.get(name)
    if (request.method !== "GET" || !asset || request.headers.host !== new URL(origin).host) { response.writeHead(404).end(); return }
    response.writeHead(200, { "content-type": asset.type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'" })
    response.end(asset.bytes)
  })
  server.requestTimeout = 10_000
  server.headersTimeout = 10_000
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Terminal listener has no TCP address")
  origin = `http://127.0.0.1:${address.port}`
  const windows = process.platform === "win32"
  const shell = options.shell ?? (windows ? "powershell.exe" : "/bin/bash")
  let child: pty.IPty
  try {
    child = pty.spawn(shell, options.args ?? (options.shell ? [] : windows ? ["-NoLogo", "-NoProfile"] : ["-i"]), {
      cwd: options.cwd ?? process.cwd(), env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
      cols: 80, rows: 24, name: "xterm-256color",
    })
  } catch (error) { server.close(); wss.close(); projection.dispose(); throw error }
  let finishExit: () => void
  const ended = new Promise<void>(resolve => { finishExit = resolve })
  const close = (): Promise<void> => closing ??= (async () => {
    closed = true
    for (const socket of wss.clients) socket.terminate()
    wss.close()
    server.closeAllConnections()
    const httpClosed = new Promise<void>(resolve => server.close(() => resolve()))
    if (exited === undefined) {
      try { child.kill() } catch { /* The shell may have exited between the observation and signal. */ }
      await Promise.race([ended, delay(500)])
      if (exited === undefined) {
        try { child.kill("SIGKILL") } catch { /* Observed exit below settles cleanup. */ }
        await Promise.race([ended, delay(1000)])
      }
    }
    await projection.flush()
    finalScreen = projection.snapshot()
    projection.dispose()
    await httpClosed
    if (exited === undefined) throw new Error("Terminal shell termination was not observed")
  })()
  const fault = (error: unknown): void => { broadcast({ type: "error", message: String(error) }); void close().catch(() => {}) }
  child.onExit(event => { exited = event.exitCode; finishExit!(); broadcast({ type: "exit", code: exited }); void close().catch(() => {}) })
  // The headless interpreter answers device queries once, independently of how many pages are watching.
  projection.terminal.onData(data => { if (!closed) child.write(data) })
  child.onData(data => {
    if (closed) return
    revision++
    lastOutput = performance.now()
    if (projection.pendingBytes + Buffer.byteLength(data) > WIRE_BYTES) { fault("PTY output exceeded its parser bound"); return }
    if (projection.pendingBytes > INPUT_BYTES) child.pause()
    void projection.write(data).then(() => {
      if (closed) return
      broadcast({ type: "data", data })
      if (projection.pendingBytes < INPUT_BYTES) child.resume()
    }).catch(fault)
  })
  server.on("upgrade", (request, socket, head) => {
    if (closed || request.url !== `${path}ws` || request.headers.host !== new URL(origin).host || (request.headers.origin !== undefined && request.headers.origin !== origin) || wss.clients.size >= 8) { socket.destroy(); return }
    wss.handleUpgrade(request, socket, head, viewer => {
      viewer.on("error", () => viewer.terminate())
      viewer.on("close", () => { sockets.delete(viewer) })
      // Subscribe and replay in one synchronous continuation after all previously observed output was interpreted.
      void projection.flush().then(() => {
        if (closed || viewer.readyState !== WebSocket.OPEN) return
        sockets.add(viewer)
        send(viewer, { type: "init", title, cols: projection.terminal.cols, rows: projection.terminal.rows, data: projection.replay() })
      }).catch(fault)
      viewer.on("message", bytes => {
        try {
          if (!sockets.has(viewer) || closed) throw new Error("Terminal is not ready")
          const value = parseJson(bytes.toString(), { repair: false })
          if (!isJsonObject(value)) throw new Error("Terminal input must be an object")
          if (Object.keys(value).length === 1 && typeof value.text === "string") child.write(value.text)
          else if (Object.keys(value).length === 2 && Number.isSafeInteger(value.cols) && Number.isSafeInteger(value.rows) && Number(value.cols) >= 2 && Number(value.cols) <= 240 && Number(value.rows) >= 2 && Number(value.rows) <= 80) {
            if (sockets.values().next().value !== viewer) return
            const cols = Number(value.cols), rows = Number(value.rows)
            void projection.resize(cols, rows).then(() => {
              if (!closed) broadcast({ type: "resize", cols, rows })
            }).catch(fault)
            child.resize(cols, rows)
          } else throw new Error("Expected text or geometry within 2..240 columns and 2..80 rows")
        } catch (error) { send(viewer, { type: "error", message: String(error) }) }
      })
    })
  })

  const request = async (line: string) => {
    if (closed) throw new Error("Terminal has ended")
    if (busy) throw new Error("Terminal already has an outstanding request")
    if (Buffer.byteLength(line) > INPUT_BYTES) throw new Error("Terminal request exceeds 64 KiB")
    const value = parseJson(line, { repair: false })
    if (!isJsonObject(value) || Object.keys(value).some(key => !["text", "keys", "waitMs", "history"].includes(key))) throw new Error("Expected {text?, keys?, waitMs?, history?}")
    if (value.text !== undefined && typeof value.text !== "string") throw new Error("text must be literal text")
    if (typeof value.text === "string" && /[\r\n]/.test(value.text)) throw new Error("text is one line, what a person types before Enter; keys carry Enter. A program or a file is written with write_file and run by name, never typed into the terminal")
    if (typeof value.text === "string" && Buffer.byteLength(value.text) > LINE_BYTES) throw new Error(`text is at most ${LINE_BYTES} bytes, one command a person would type. A program or a file is written with write_file and run by name`)
    if (value.keys !== undefined && (!Array.isArray(value.keys) || value.keys.length > 256 || value.keys.some(key => typeof key !== "string"))) throw new Error("keys must contain at most 256 named keys")
    const waitMs = value.waitMs ?? 1000, history = value.history ?? 0
    if (!Number.isSafeInteger(waitMs) || Number(waitMs) < 0 || Number(waitMs) > 5000) throw new Error("waitMs must be in 0..5000")
    if (!Number.isSafeInteger(history) || Number(history) < 0 || Number(history) > 100) throw new Error("history must be in 0..100")
    busy = true
    try {
      await projection.flush()
      const keys = projection.keys((value.keys ?? []) as string[])
      const text = (value.text ?? "") as string
      const bytes = text + keys
      const before = revision, start = performance.now(), deadline = start + Number(waitMs)
      if (bytes) { broadcast({ type: "agent" }); child.write(bytes) }
      while (!closed && performance.now() < deadline && performance.now() - Math.max(start, lastOutput) < 150) await delay(Math.min(25, Math.max(1, deadline - performance.now())))
      if (closed) await close()
      else await projection.flush()
      return { delivered: { textBytes: Buffer.byteLength(text), keys: value.keys ?? [] }, changed: revision !== before,
        settled: performance.now() - Math.max(start, lastOutput) >= 150, ...(exited === undefined ? {} : { exitCode: exited }), ...(finalScreen ?? projection.snapshot(Number(history))) }
    } finally { busy = false }
  }
  return { url: `${origin}${path}`, title, pid: child.pid, request, close, ended }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.length !== 0 && (args.length !== 2 || args[0] !== "--title")) throw new Error("Usage: terminal [--title name]")
  const terminal = await openTerminal(args[1] === undefined ? {} : { title: args[1] })
  const shutdown = (): void => { void terminal.close().then(() => process.exit(0), () => process.exit(1)) }
  process.on("SIGTERM", shutdown)
  process.on("SIGINT", shutdown)
  process.stdout.on("error", () => {})
  const send = (value: unknown): Promise<void> => new Promise(resolve => { process.stdout.write(`${JSON.stringify(value)}\n`, () => resolve()) })
  await send({ ready: true, title: terminal.title, url: terminal.url, pid: terminal.pid })
  let reply = Promise.resolve()
  void terminal.ended.then(async () => { await reply; shutdown() })
  process.stdin.setEncoding("utf8")
  let buffer = ""
  for await (const chunk of process.stdin) {
    buffer += chunk
    let end: number
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      reply = (async () => { try { await send(await terminal.request(line)) } catch (error) { await send({ error: String(error) }) } })()
      await reply
    }
    if (Buffer.byteLength(buffer) > INPUT_BYTES) { await terminal.close(); throw new Error("Terminal input exceeded 64 KiB without a newline") }
  }
  // Closing Berry's attachment does not end a Computer-owned process or the human's page.
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { process.stderr.write(`${String(error)}\n`); process.exitCode = 1 })
}
