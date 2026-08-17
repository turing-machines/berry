// The shared browser COMPOSITION over the machine cast relay (§12): a
// thin browser ADAPTER (Chromium + CDP) feeding the machine's own
// display plumbing, an agnostic mcp_gateway guarding its dispatch
// through the adapter's guard socket, and the cast door carrying the
// human's side. Witnessed against a fake DevTools endpoint
// (BERRY_CHROMIUM), a fake MCP server, and a REAL cast door hosted by
// the test: the guard chain end to end, sliding-window focus
// crossing the client unflattened, its symmetry, geometry re-teaching
// through the cast, the {file:} capability placeholder, Chromium
// discovery on the Playwright shelf, and one home per teaching.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import { CastRegister, readCastContent } from "../../machine/display/cast.ts"
import { handleCast } from "../../server/display/cast-door.ts"

const seed = new URL("../../seed/tools/", import.meta.url).pathname
const main = headNameFrom("main")

// A stand-in Chromium: ignores the launch flags, runs a minimal
// WebSocket server answering the CDP handshake the adapter performs,
// logs every CDP method to cdp-methods.log, answers each screencast
// start with a frame (the FIRST with drifted geometry, later ones with
// the honored declaration), and announces its DevTools endpoint on
// stderr exactly as Chromium does.
const fakeBrowser = `#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:net'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
let metrics = { width: 0, height: 0 }
let screencasts = 0

const send = (socket, value) => {
  const payload = Buffer.from(JSON.stringify(value), 'utf8')
  const head = payload.length < 126
    ? Buffer.from([129, payload.length])
    : (() => { const size = Buffer.alloc(4); size[0] = 129; size[1] = 126; size.writeUInt16BE(payload.length, 2); return size })()
  socket.write(Buffer.concat([head, payload]))
}

const server = createServer((socket) => {
  let stage = 'handshake'
  let buffer = Buffer.alloc(0)
  socket.on('error', () => undefined)
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    if (stage === 'handshake') {
      const end = buffer.indexOf('\\r\\n\\r\\n')
      if (end < 0) return
      const head = buffer.subarray(0, end).toString('utf8')
      buffer = buffer.subarray(end + 4)
      const key = /sec-websocket-key: *(.+)/i.exec(head)[1].trim()
      const accept = createHash('sha1').update(key + GUID).digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n')
      stage = 'frames'
    }
    while (true) {
      if (buffer.length < 2) return
      const opcode = buffer[0] & 15
      let length = buffer[1] & 127
      let offset = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      const masked = (buffer[1] & 128) !== 0
      const maskEnd = offset + (masked ? 4 : 0)
      if (buffer.length < maskEnd + length) return
      const mask = masked ? buffer.subarray(offset, maskEnd) : undefined
      const payload = Buffer.from(buffer.subarray(maskEnd, maskEnd + length))
      if (mask !== undefined) for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4]
      buffer = buffer.subarray(maskEnd + length)
      if (opcode === 8) {
        socket.end()
        return
      }
      if (opcode !== 1) continue
      const message = JSON.parse(payload.toString('utf8'))
      appendFileSync('cdp-methods.log', message.method + '\\n')
      if (message.method === 'Emulation.setDeviceMetricsOverride') {
        metrics = { width: message.params.width, height: message.params.height }
      }
      const result = message.method === 'Target.getTargets'
        ? { targetInfos: [{ type: 'page', targetId: 'T1', title: '', url: 'about:blank', attached: false }] }
        : message.method === 'Target.attachToTarget'
          ? { sessionId: 'S1' }
          : {}
      send(socket, { id: message.id, result, ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }) })
      if (message.method === 'Page.startScreencast') {
        screencasts += 1
        const size = screencasts === 1 ? { width: 500, height: 500 } : metrics
        send(socket, {
          method: 'Page.screencastFrame',
          sessionId: 'S1',
          params: { data: 'ZmFrZS1qcGVn', sessionId: 7, metadata: { deviceWidth: size.width, deviceHeight: size.height } },
        })
      }
    }
  })
})

server.listen(0, '127.0.0.1', () => {
  process.stderr.write('DevTools listening on ws://127.0.0.1:' + server.address().port + '/devtools/browser/fake\\n')
})
`

// The foreign MCP server: one read-only tool by its own declaration,
// one unannotated (therefore mutating) tool that answers slowly enough
// to witness the in-flight busy window, and no tool named "missing".
// Its argv is dumped so the {file:} substitution is observable.
const fakeMcp = `
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
writeFileSync('server-argv.json', JSON.stringify(process.argv.slice(2)))
let snaps = 0
const catalog = [
  { name: 'snapshot', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'click', inputSchema: { type: 'object' } },
]
const answer = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line)
  if (request.method === 'initialize') answer(request.id, { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  else if (request.method === 'tools/list') answer(request.id, { tools: catalog })
  else if (request.method === 'tools/call' && request.params.name === 'snapshot') answer(request.id, { content: [{ type: 'text', text: 'snap-' + ++snaps }] })
  else if (request.method === 'tools/call' && request.params.name === 'click') setTimeout(() => answer(request.id, { content: [{ type: 'text', text: 'clicked' }] }), 300)
  else if (request.method === 'tools/call') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32602, message: 'unknown tool' } }) + '\\n')
}
`

type Door = Readonly<{ base: string; casts: CastRegister; drop: () => void; close: () => void }>
type Owner = Readonly<{ child: ChildProcess; feed: string; viewPath: string; stderr: () => string }>
type Gateway = Readonly<{ child: ChildProcess; ready: Readonly<{ event: string; era: string }>; stderr: () => string }>

// The REAL cast door, hosted by the test: the machine side of the
// composition, minus the record.
const startDoor = async (): Promise<Door> => {
  let counter = 0
  const casts = new CastRegister({ now: () => Date.now(), mint: () => `view-${(counter += 1)}-0123456789abcdef` })
  const server = createServer((req, res) => void handleCast(casts, req, res, new URL(req.url ?? "/", "http://t")))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  return { base: `http://127.0.0.1:${port}`, casts, drop: () => server.closeAllConnections(), close: () => server.close() }
}

const workspace = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "berry-shared-browser-"))
  await writeFile(join(dir, "browser.mjs"), fakeBrowser)
  await chmod(join(dir, "browser.mjs"), 0o755)
  await writeFile(join(dir, "server.mjs"), fakeMcp)
  return dir
}

// Starts the adapter and plays the manager's part: the stdout view
// declaration (cast road) is admitted into the test's register,
// exactly as process-manager would admit it on a live machine.
const startOwner = (dir: string, door: Door, env: Readonly<{ [name: string]: string }> = {}): Promise<Owner> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(seed, "shared_browser", "main"), "--guard-socket", ".mcp/guard.sock", "--view-title", "Test browser"],
      {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, BERRY_CHROMIUM: join(dir, "browser.mjs"), BERRY_URL: door.base, ...env },
      },
    )
    let stdout = ""
    let stderr = ""
    let feed: string | undefined
    let viewPath: string | undefined
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      reject(new Error(`shared_browser never became ready: ${stderr}`))
    }, 10000)
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
      for (const line of stdout.split("\n")) {
        if (line === "") continue
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch {
          continue
        }
        if (feed === undefined && parsed?.view !== undefined && parsed.view !== null) {
          const content = readCastContent(parsed.view)
          if ("refused" in content) {
            clearTimeout(timer)
            reject(new Error(`view declaration refused: ${content.refused}`))
            return
          }
          feed = content.feed
          const procId = processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [] }, provenance: { kind: "machine", data: null }, parents: [] }).id)
          const opened = door.casts.open(main, procId, content)
          assert.ok(!("refused" in opened))
          viewPath = opened.path
        }
        if (parsed?.event === "ready" && feed !== undefined && viewPath !== undefined) {
          clearTimeout(timer)
          resolve({ child, feed, viewPath, stderr: () => stderr })
          return
        }
      }
    })
    child.once("error", reject)
    child.once("exit", (code) => {
      if (feed === undefined) {
        clearTimeout(timer)
        reject(new Error(`shared_browser exited ${code}: ${stderr}`))
      }
    })
  })

const startGateway = (dir: string, flags: readonly string[]): Promise<Gateway> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        join(seed, "mcp_gateway", "main"),
        "--socket",
        ".mcp/browser.sock",
        "--era",
        "legacy",
        ...flags,
        "--",
        process.execPath,
        "server.mjs",
        "--cdp-endpoint",
        "{file:.mcp/guard.sock.cdp}",
      ],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    )
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      reject(new Error(`gateway did not become ready: ${stderr}`))
    }, 15000)
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
      const line = stdout.split("\n")[0]
      if (line === undefined || line === "") return
      clearTimeout(timer)
      try {
        resolve({ child, ready: JSON.parse(line), stderr: () => stderr })
      } catch (error) {
        reject(error)
      }
    })
    child.once("error", reject)
    child.once("exit", (code) => {
      if (stdout === "") {
        clearTimeout(timer)
        reject(new Error(`gateway exited ${code}: ${stderr}`))
      }
    })
  })

const stop = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    child.once("exit", () => resolve())
    child.kill("SIGTERM")
  })

const socketCall = (dir: string, request: unknown): Promise<{ ok: boolean; result?: any; error?: any }> =>
  new Promise((resolve, reject) => {
    const connection = createConnection(join(dir, ".mcp", "browser.sock"))
    let text = ""
    connection.setTimeout(10000, () => {
      connection.destroy()
      reject(new Error("socket call timed out"))
    })
    connection.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")))
    connection.once("error", reject)
    connection.once("close", () => {
      try {
        resolve(JSON.parse(text))
      } catch (error) {
        reject(error)
      }
    })
    connection.once("connect", () => connection.write(`${JSON.stringify(request)}\n`))
  })

const post = (door: Door, owner: Owner, route: string, body: unknown): Promise<Response> =>
  fetch(`${door.base}${owner.viewPath}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

const runClient = (cwd: string, input: unknown): Promise<Readonly<{ code: number; stdout: string; stderr: string }>> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(seed, "mcp_client", "main")], { cwd, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
    child.stdin.end(JSON.stringify(input))
  })

test("the composition: adapter declares the cast view, hands the endpoint through the workspace, and the guard chain attaches proof", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  let gateway: Gateway | undefined
  try {
    owner = await startOwner(dir, door)
    // The endpoint is a workspace capability: 0600, never on stdout.
    const endpoint = await readFile(join(dir, ".mcp", "guard.sock.cdp"), "utf8")
    assert.match(endpoint.trim(), /^ws:\/\/127\.0\.0\.1:\d+\//)
    assert.equal(((await stat(join(dir, ".mcp", "guard.sock.cdp"))).mode & 0o777).toString(8), "600")

    gateway = await startGateway(dir, ["--guard", ".mcp/guard.sock"])
    assert.equal(gateway.ready.event, "ready")
    // {file:} placed the endpoint into the server's own argv.
    const argv = JSON.parse(await readFile(join(dir, "server-argv.json"), "utf8"))
    assert.equal(argv[0], "--cdp-endpoint")
    assert.match(argv[1], /^ws:\/\/127\.0\.0\.1:\d+\//)

    // Read-only passes without consulting the guard and gains nothing.
    const reading = await socketCall(dir, { op: "call", tool: "snapshot" })
    assert.equal(reading.ok, true)
    assert.equal(reading.result.live, undefined)
    // A mutation crosses gateway -> adapter guard socket -> cast door
    // and returns wearing the presentation proof.
    const clicked = await socketCall(dir, { op: "call", tool: "click" })
    assert.equal(clicked.ok, true)
    assert.equal(clicked.result.content[0].text, "clicked")
    assert.deepEqual(clicked.result.live, { connected: false, frame: "pending" })
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("focus is a sliding window: a hover never claims, real input claims and crosses the client unflattened, expiry releases", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  let gateway: Gateway | undefined
  try {
    owner = await startOwner(dir, door)
    gateway = await startGateway(dir, ["--guard", ".mcp/guard.sock"])
    // A cursor crossing the pane is not an interaction.
    assert.equal((await post(door, owner, "input", { kind: "mouse", type: "mouseMoved", x: 5, y: 5, buttons: 0 })).status, 200)
    const afterHover = await socketCall(dir, { op: "call", tool: "click" })
    assert.equal(afterHover.ok, true)
    // A press claims; the refusal carries the expiry as evidence and its
    // CODE survives the client projection.
    assert.equal((await post(door, owner, "input", { kind: "mouse", type: "mousePressed", x: 5, y: 5, button: "left", buttons: 1, clickCount: 1 })).status, 200)
    const refused = await socketCall(dir, { op: "call", tool: "click" })
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, "focus_held")
    assert.ok(typeof refused.error.detail?.expiresInMs === "number" && refused.error.detail.expiresInMs <= 5000)
    const viaClient = await runClient(dir, { socket: ".mcp/browser.sock", tool: "click" })
    assert.equal(viaClient.code, 1)
    const refusal = JSON.parse(viaClient.stderr).operation
    assert.equal(refusal.code, "focus_held")
    // One statement per fact: the detail carries the EVIDENCE alone
    // (holder, expiry) — a live refusal once crossed triple-nested,
    // code and message restated inside their own detail.
    assert.equal(refusal.detail.holder, "user")
    assert.equal(refusal.detail.code, undefined)
    assert.equal(refusal.detail.message, undefined)
    // Silence releases: an orphaned claim cannot outlive the window.
    await new Promise((resolveWait) => setTimeout(resolveWait, 5300))
    const afterExpiry = await socketCall(dir, { op: "call", tool: "click" })
    assert.equal(afterExpiry.ok, true)
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("focus symmetry: while an admitted mutation is in flight, human input is refused at the cast door", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  let gateway: Gateway | undefined
  try {
    owner = await startOwner(dir, door)
    gateway = await startGateway(dir, ["--guard", ".mcp/guard.sock"])
    const clickPromise = socketCall(dir, { op: "call", tool: "click" })
    await new Promise((resolveWait) => setTimeout(resolveWait, 120))
    const crossing = await post(door, owner, "input", { kind: "mouse", type: "mousePressed", x: 1, y: 1, button: "left", buttons: 1, clickCount: 1 })
    assert.equal(crossing.status, 409)
    assert.equal(((await crossing.json()) as { code?: string }).code, "focus_held")
    assert.equal((await clickPromise).ok, true)
    // After the mutation settles, direct input crosses to the browser.
    const landed = await post(door, owner, "input", { kind: "mouse", type: "mousePressed", x: 1, y: 1, button: "left", buttons: 1, clickCount: 1 })
    assert.equal(landed.status, 200)
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("the guard seam is fail-closed: a dead adapter refuses mutations while read-only still answers", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  let gateway: Gateway | undefined
  try {
    owner = await startOwner(dir, door)
    gateway = await startGateway(dir, ["--guard", ".mcp/guard.sock"])
    await stop(owner.child)
    owner = undefined
    const refused = await socketCall(dir, { op: "call", tool: "click" })
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, "guard_unreachable")
    assert.match(refused.error.message, /nothing executed/)
    const reading = await socketCall(dir, { op: "call", tool: "snapshot" })
    assert.equal(reading.ok, true)
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a successful required observation rides the mutation result; a failed one settles indeterminate through the client", async () => {
  const dir = await workspace()
  await mkdir(join(dir, ".mcp"), { recursive: true })
  await writeFile(join(dir, ".mcp", "guard.sock.cdp"), "ws://127.0.0.1:1/unused\n")
  let gateway: Gateway | undefined
  try {
    gateway = await startGateway(dir, ["--observe-tool", "snapshot"])
    const clicked = await socketCall(dir, { op: "call", tool: "click" })
    assert.equal(clicked.ok, true)
    const texts = clicked.result.content.map((item: { text?: string }) => item.text)
    assert.deepEqual(texts, ["clicked", "[observation: snapshot]", "snap-1"])
    await stop(gateway.child)
    gateway = await startGateway(dir, ["--observe-tool", "missing"])
    const viaClient = await runClient(dir, { socket: ".mcp/browser.sock", tool: "click" })
    assert.equal(viaClient.code, 0)
    const operation = JSON.parse(viaClient.stdout).operation
    assert.equal(operation.status, "indeterminate")
    assert.equal(operation.code, "observation_failed")
    assert.match(operation.message, /may stand/)
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("a {file:} arg waits bounded for the composition sibling that writes it", async () => {
  const dir = await workspace()
  let gateway: Gateway | undefined
  try {
    await mkdir(join(dir, ".mcp"), { recursive: true })
    const pending = startGateway(dir, [])
    setTimeout(() => {
      void writeFile(join(dir, ".mcp", "guard.sock.cdp"), "ws://127.0.0.1:9/late\n")
    }, 500)
    gateway = await pending
    assert.equal(gateway.ready.event, "ready")
    const argv = JSON.parse(await readFile(join(dir, "server-argv.json"), "utf8"))
    assert.equal(argv[1], "ws://127.0.0.1:9/late")
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("geometry flows cast -> adapter -> CDP: a drift frame is discarded machine-side and the re-taught geometry reaches the viewer", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  try {
    owner = await startOwner(dir, door)
    // Opening the view stream raises the audience; the adapter starts
    // the screencast; the fake browser answers the FIRST screencast
    // with a drifted 500x500 frame, later ones honoring the metrics it
    // was last taught.
    const response = await fetch(`${door.base}${owner.viewPath}stream`)
    const reader = response.body
    assert.ok(reader !== null)
    let seen = ""
    const decoder = new TextDecoder()
    const deadline = Date.now() + 8000
    for await (const chunk of reader) {
      seen += decoder.decode(chunk as Uint8Array, { stream: true })
      if (seen.includes("event: frame") || Date.now() > deadline) break
    }
    assert.match(seen, /event: frame/)
    const frame = JSON.parse(/event: frame\ndata: (.+)/.exec(seen)?.[1] ?? "{}")
    assert.equal(frame.width, 1280)
    assert.equal(frame.height, 800)
    assert.ok(!seen.includes('"width":500'), "the drift frame never crossed, never scaled")
    const methods = await readFile(join(dir, "cdp-methods.log"), "utf8")
    const count = (name: string): number => methods.split("\n").filter((line) => line === name).length
    assert.ok(count("Emulation.setDeviceMetricsOverride") >= 2, `expected re-taught metrics, saw:\n${methods}`)
    assert.ok(count("Page.startScreencast") >= 2, `expected restarted screencast, saw:\n${methods}`)
  } finally {
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("the browser is found on the Playwright shelf; the no-browser fault teaches a performable hint", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  try {
    const shelf = join(dir, "home", ".cache", "ms-playwright", "chromium-9999", "chrome-linux64")
    await mkdir(shelf, { recursive: true })
    await writeFile(join(shelf, "chrome"), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, "browser.mjs")}" "$@"\n`)
    await chmod(join(shelf, "chrome"), 0o755)
    owner = await startOwner(dir, door, { BERRY_CHROMIUM: "", HOME: join(dir, "home"), PATH: dirname(process.execPath) })
    assert.ok(owner.feed.length >= 16)
  } finally {
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
  // With no browser anywhere, the fault names an act the MODEL can
  // perform — never only an operator-owned gesture.
  const bare = await workspace()
  try {
    const failed = await new Promise<Readonly<{ code: number; stderr: string }>>((resolve, reject) => {
      const child = spawn(process.execPath, [join(seed, "shared_browser", "main"), "--guard-socket", ".mcp/guard.sock"], {
        cwd: bare,
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, BERRY_CHROMIUM: "", BERRY_URL: "http://127.0.0.1:1", HOME: bare, PATH: "/nonexistent" },
      })
      let stderr = ""
      child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
      child.once("error", reject)
      child.once("exit", (code) => resolve({ code: code ?? 1, stderr }))
    })
    assert.equal(failed.code, 2)
    assert.match(failed.stderr, /npx playwright install chromium/)
  } finally {
    await rm(bare, { recursive: true, force: true })
  }
})

test("teaching placement: agnostic mechanisms in the gateway declaration, the cast contract in shared_browser's, shapes in services.md", async () => {
  const gateway = JSON.parse(await readFile(join(seed, "mcp_gateway", "schema.json"), "utf8"))
  const owner = JSON.parse(await readFile(join(seed, "shared_browser", "schema.json"), "utf8"))
  const client = JSON.parse(await readFile(join(seed, "mcp_client", "schema.json"), "utf8"))
  // The plumbing declares only protocol-agnostic mechanisms — no
  // product, no browser vocabulary.
  assert.match(gateway.description, /--guard/)
  assert.match(gateway.description, /\{file:/)
  assert.match(gateway.description, /readOnlyHint/)
  // The plumbing names NO application and NO foreign protocol — the
  // attach recipe it teaches is a SHAPE with placeholders; the model's
  // own priors pick the driving server (a product example once rode
  // here and every trajectory copied it instead of thinking).
  assert.doesNotMatch(gateway.description, /[Cc]hromium|focus_held|live view|[Pp]laywright|cdp/)
  // The adapter declares its own contract from its own home.
  assert.match(owner.description, /cast/)
  assert.match(owner.description, /focus_held/)
  assert.match(owner.description, /"presented"/)
  assert.match(owner.description, /sys_spawn/)
  // The client teaches the agnostic projection: codes cross unflattened,
  // indeterminate settles as itself; no composition vocabulary is owned.
  assert.match(client.description, /UNFLATTENED/)
  assert.match(client.description, /indeterminate/)
  assert.doesNotMatch(client.description, /\{cdpEndpoint\}|--shared-browser/)
  // The services text teaches shapes and machine plumbing only — no
  // protocol product, no application recipe, no concrete counterpart.
  const services = await readFile(new URL("../../seed/skills/services/SKILL.md", import.meta.url).pathname, "utf8")
  assert.doesNotMatch(services, /[Pp]laywright|Chromium|MCP|cdp|mcp_gateway|mcp_client|shared_browser/)
})

test("a {file:} placeholder substitutes embedded in an arg — the equals form a live model naturally wrote", async () => {
  const dir = await workspace()
  let gateway: Gateway | undefined
  try {
    await mkdir(join(dir, ".mcp"), { recursive: true })
    await writeFile(join(dir, ".mcp", "guard.sock.cdp"), "ws://127.0.0.1:7/embedded\n")
    gateway = await new Promise<Gateway>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [join(seed, "mcp_gateway", "main"), "--socket", ".mcp/browser.sock", "--era", "legacy", "--", process.execPath, "server.mjs", "--cdp-endpoint={file:.mcp/guard.sock.cdp}"],
        { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
      )
      let stdout = ""
      let stderr = ""
      const timer = setTimeout(() => {
        child.kill("SIGTERM")
        reject(new Error(`gateway did not become ready: ${stderr}`))
      }, 15000)
      child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8")
        const line = stdout.split("\n")[0]
        if (line === undefined || line === "") return
        clearTimeout(timer)
        try {
          resolve({ child, ready: JSON.parse(line), stderr: () => stderr })
        } catch (error) {
          reject(error)
        }
      })
      child.once("error", reject)
    })
    const argv = JSON.parse(await readFile(join(dir, "server-argv.json"), "utf8"))
    assert.equal(argv[0], "--cdp-endpoint=ws://127.0.0.1:7/embedded")
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("the guard socket TEACHES a wrong-dialect knock: an mcp_client-shaped request answers the pairing recipe, never garbage — while the gateway's own guard exchange still crosses", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  try {
    owner = await startOwner(dir, door)
    // A live model once drove mcp_client straight at this socket, read
    // "gateway returned an invalid response", and abandoned the whole
    // cast road on the opaque fault — the teaching is the fix's class.
    const taught = await new Promise<{ ok: boolean; error?: { code?: string; message?: string } }>((resolve, reject) => {
      const connection = createConnection(join(dir, ".mcp", "guard.sock"))
      let text = ""
      connection.setTimeout(5000, () => {
        connection.destroy()
        reject(new Error("guard socket teaching timed out"))
      })
      connection.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")))
      connection.once("error", reject)
      connection.once("close", () => {
        try {
          resolve(JSON.parse(text))
        } catch (error) {
          reject(error)
        }
      })
      connection.once("connect", () => connection.write('{"tool":"browser_navigate","args":{"url":"http://127.0.0.1:1/"}}\n'))
    })
    assert.equal(taught.ok, false)
    assert.equal(taught.error?.code, "guard_socket_not_mcp")
    assert.match(taught.error?.message ?? "", /tools\/mcp_gateway/, "the refusal teaches the pairing, not just the violated shape")
    assert.match(taught.error?.message ?? "", /GATEWAY socket/, "the hint names where the callable service lives")
  } finally {
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a mid-stream break of the cast event stream reconnects — a composition never dies of an idle timeout", async () => {
  const dir = await workspace()
  const door = await startDoor()
  let owner: Owner | undefined
  let gateway: Gateway | undefined
  try {
    owner = await startOwner(dir, door)
    gateway = await startGateway(dir, ["--guard", ".mcp/guard.sock"])
    assert.equal((await socketCall(dir, { op: "call", tool: "click" })).ok, true)
    // The reaper strikes: every live connection to the door is cut.
    door.drop()
    await new Promise((resolveWait) => setTimeout(resolveWait, 1200))
    assert.equal(owner.child.exitCode, null, "the adapter survives the break and reconnects")
    // The composition still works end to end after the reconnect.
    const clicked = await socketCall(dir, { op: "call", tool: "click" })
    assert.equal(clicked.ok, true)
    assert.deepEqual(clicked.result.live, { connected: false, frame: "pending" })
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    if (owner !== undefined) await stop(owner.child)
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})

/** A failure-path spawn: collect exit code and stderr, never expecting ready. */
const spawnExpectingDeath = (dir: string, base: string, env: Readonly<{ [name: string]: string }> = {}): Promise<Readonly<{ code: number | null; stdout: string; stderr: string }>> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(seed, "shared_browser", "main"), "--guard-socket", ".mcp/guard.sock", "--view-title", "Test browser"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, BERRY_CHROMIUM: join(dir, "browser.mjs"), BERRY_URL: base, ...env },
    })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`the adapter did not die: stdout=${stdout} stderr=${stderr}`))
    }, 8000)
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.once("exit", (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })

test("§12 a cast-only adapter handed an attach provision dies NOW teaching the working road — never a third corpse", async () => {
  // Witnessed live: a model passed view:{transport:"attach"} to
  // shared_browser; the adapter ignored BERRY_VIEW_WIRE, declared cast
  // into a castless composition and died late — three spawn cycles to
  // learn what one refusal states.
  const dir = await mkdtemp(join(tmpdir(), "berry-castless-"))
  try {
    const death = await spawnExpectingDeath(dir, "http://127.0.0.1:1", { BERRY_VIEW_WIRE: "ws://127.0.0.1:9/wire" })
    assert.equal(death.code, 2)
    assert.ok(death.stderr.includes("cast-only"), "the refusal names the adapter's preview")
    assert.ok(death.stderr.includes("mcp_gateway"), "the refusal carries the attach recipe")
    assert.ok(!death.stdout.includes('"view"'), "no view is declared on a road that cannot serve")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§12 the pre-flight probe reads the door's 501 BEFORE Chromium: a castless composition kills the spawn at the doorstep", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-501-"))
  const door = createServer((request, response) => {
    response.writeHead(501, { "content-type": "application/json" })
    response.end(JSON.stringify({ fault: { code: "cast_unavailable" } }))
  })
  await new Promise<void>((resolveListen) => door.listen(0, "127.0.0.1", resolveListen))
  const address = door.address()
  assert.ok(address !== null && typeof address === "object")
  try {
    const death = await spawnExpectingDeath(dir, `http://127.0.0.1:${address.port}`)
    assert.equal(death.code, 2)
    assert.ok(death.stderr.includes("cast-only"), "the doorstep death teaches the same one road")
    assert.ok(!death.stdout.includes('"view"'), "nothing declared, nothing launched")
  } finally {
    door.close()
    await rm(dir, { recursive: true, force: true })
  }
})
