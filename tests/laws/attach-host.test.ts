import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { Server } from "node:http"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleepMs } from "node:timers/promises"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import { AttachRegister } from "../../machine/display/attach.ts"
import { handleAttach, handleAttachUpgrade } from "../../server/display/attach-door.ts"
import { acceptWebSocket } from "../../server/ws.ts"
import type { WsConnection } from "../../server/ws.ts"

/**
 * The attach host bridge (client software, §12.8): watches
 * /processes, launches a headed browser ON DEMAND (found via
 * BERRY_ATTACH_BROWSER here; the real discovery adds PATH and the
 * Playwright shelf), reads the CDP port back through the
 * DevToolsActivePort canon, and pumps the machine's framed host wire
 * to the browser's CDP socket — started ONLY when the user asks
 * (BERRY_ATTACH_HOST=on): a hosting client announces itself by the
 * user's intent, never by a script's default. Witnessed with a fake
 * browser that renders the canon honestly: it accepts the launch
 * flags, writes DevToolsActivePort, answers /json/version and speaks
 * WebSocket CDP.
 */

const repo = new URL("../../", import.meta.url).pathname
const main = headNameFrom("main")

const FAKE_BROWSER = `#!/usr/bin/env node
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { acceptWebSocket } from '${repo}server/ws.ts'
const profile = process.argv.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
const server = createServer((req, res) => {
  if (req.url === '/json/version') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ Browser: 'FakeChrome/1', webSocketDebuggerUrl: \`ws://127.0.0.1:\${server.address().port}/devtools/browser/fake\` }))
    return
  }
  res.writeHead(404)
  res.end()
})
server.on('upgrade', (req, socket) => {
  const ws = acceptWebSocket(req, socket, 1024 * 1024)
  if (ws === undefined) return
  ws.onMessage((message) => {
    try {
      const msg = JSON.parse(Buffer.from(message.data).toString('utf8'))
      ws.send(Buffer.from(JSON.stringify({ id: msg.id, result: { fake: true } })), false)
    } catch {}
  })
})
server.listen(0, '127.0.0.1', async () => {
  await mkdir(profile, { recursive: true })
  await writeFile(\`\${profile}/DevToolsActivePort\`, \`\${server.address().port}\\n/devtools/browser/fake\\n\`)
})
process.on('SIGTERM', () => process.exit(0))
`

test("npm-run-dev road: the bridge launches the browser on demand, hosts the view, and the driver's protocol answers through the whole chain", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-attach-host-"))
  const profile = join(dir, "profile")
  const fakePath = join(dir, "fake-browser.mjs")
  await writeFile(fakePath, FAKE_BROWSER)
  await chmod(fakePath, 0o755)

  // The machine's part: attach register + door, a /processes page the
  // test flips from empty to attach views, and the notice WIRE — the
  // bridge is event-driven with NO polling road, so the test SENDS the
  // notice a real register change would fire (plus a beat, which must
  // never wake a sweep).
  let minted = 0
  const attaches = new AttachRegister({ now: () => Date.now(), mint: () => `token-${(minted += 1)}-0123456789abcdef` })
  const views: Array<{ url: string; title: string; transport: string }> = []
  let processesHits = 0
  const noticeClients = new Set<WsConnection>()
  const notify = (): void => {
    for (const client of noticeClients) client.send(Buffer.from('{"kind":"processes","head":"main"}'), false)
  }
  const beat = (): void => {
    for (const client of noticeClients) client.send(Buffer.from('{"kind":"beat"}'), false)
  }
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://t")
    if (url.pathname === "/processes") {
      processesHits += 1
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ head: "main", processes: views.map((view) => ({ process: "proc:main:sha256:x", face: "fake", view })) }))
      return
    }
    if (url.pathname === "/announce") {
      res.writeHead(202, { "content-type": "application/json" })
      res.end("{}")
      return
    }
    void handleAttach(attaches, req, res, url)
  })
  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url ?? "/", "http://t")
    if (url.pathname === "/events") {
      const ws = acceptWebSocket(req, socket, 4 * 1024)
      if (ws === undefined) return
      noticeClients.add(ws)
      ws.onClose(() => noticeClients.delete(ws))
      return
    }
    handleAttachUpgrade(attaches, req, socket, url)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  const base = `http://127.0.0.1:${port}`

  let bridge: ChildProcess | undefined
  try {
    // The user's part, exactly as dev.sh runs it — plus the pinned
    // fake browser and a display so the launch road opens.
    bridge = spawn(process.execPath, [join(repo, "clients", "attach-host", "main.mjs"), "--machine", base, "--profile", profile], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, BERRY_ATTACH_BROWSER: fakePath, DISPLAY: process.env["DISPLAY"] ?? ":0" },
    })
    let logs = ""
    bridge.stdout?.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))
    bridge.stderr?.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))

    // ON DEMAND and RESERVED: with no attach view, with a view
    // reserved to ANOTHER offer (the desktop pane's — never this
    // bridge's, in any scheduling order), and with a same-offer view
    // whose tenancy a departed twin still holds — no browser
    // launches: the machine enforces the same law at the wire, and
    // grabbing once popped a native browser nobody asked for.
    views.push({ url: `${base}/attach/foreign-held-token`, title: "Foreign", transport: "attach", attach: { offer: "desktop-pane", host: "berry-desktop", hostConnected: true, driverConnected: false } } as never)
    views.push({ url: `${base}/attach/departed-shell-token`, title: "Departed", transport: "attach", attach: { offer: "external-browser", host: "berry-desktop", hostConnected: false, driverConnected: false } } as never)
    notify()
    await sleepMs(2500)
    await assert.rejects(stat(join(profile, "DevToolsActivePort")), "no takeable view — no browser window")

    // The view appears; the bridge launches the browser, reads the
    // port back, and takes host tenancy on the wire.
    const procId = processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [] }, provenance: { kind: "machine", data: null }, parents: [] }).id)
    const opened = attaches.provision(main, procId, { offer: "external-browser", label: "Client browser", raise: true })
    const drive = opened.drivePath.slice("/attach/".length)
    views.push({ url: `${base}${opened.path}`, title: opened.label, transport: "attach", attach: { offer: "external-browser", hostConnected: false, driverConnected: false } } as never)
    // The wake road IS the witness: with /events held open the blind
    // 2s cadence is retired, so hosting within the deadline proves the
    // notice woke the sweep.
    notify()
    const session = attaches.driveSession(drive)
    assert.ok(session !== undefined)
    const deadline = Date.now() + 15000
    while (Date.now() < deadline && !session.hostConnected()) await sleepMs(100)
    assert.ok(session.hostConnected(), `the bridge never hosted the view: ${logs}`)
    assert.ok(logs.includes("notice wire"), `the bridge states the wake road it rides: ${logs}`)
    assert.ok(logs.includes('belongs to client "berry-desktop"'), `the same-offer wait is stated once, not silent: ${logs}`)
    assert.ok(logs.includes('reserved to offer "desktop-pane"'), `the foreign reservation is stated once, not silent: ${logs}`)
    assert.equal(session.hostIdentity(), "attach-host", "the bridge states its own identity on the wire")

    // The beat is liveness alone — it must NEVER wake a sweep: waking
    // on beats is polling reborn at the door's own cadence.
    await sleepMs(400) // let any in-flight sweep settle
    const before = processesHits
    beat()
    beat()
    await sleepMs(700)
    assert.equal(processesHits, before, "a beat woke a sweep — that is polling reborn")

    // The driving tool's protocol answers through bridge + browser.
    const driver = new WebSocket(`ws://127.0.0.1:${port}/attach/${drive}`)
    const answers: string[] = []
    driver.addEventListener("message", (event) => {
      if (typeof event.data === "string") answers.push(event.data)
    })
    await new Promise<void>((resolve, reject) => {
      driver.addEventListener("open", () => resolve())
      driver.addEventListener("error", () => reject(new Error("driver connect failed")))
    })
    driver.send('{"id":7,"method":"Fake.ping"}')
    const answered = Date.now() + 5000
    while (Date.now() < answered && !answers.some((line) => line.includes('"fake":true'))) await sleepMs(50)
    assert.ok(answers.some((line) => line === '{"id":7,"result":{"fake":true}}'), `the chain never answered: ${logs}`)
    driver.close()
  } finally {
    if (bridge !== undefined) {
      const gone = new Promise<void>((resolve) => bridge?.once("exit", () => resolve()))
      bridge.kill("SIGTERM")
      await gone
    }
    server.close()
    server.closeAllConnections?.()
    await rm(dir, { recursive: true, force: true })
  }
})

test("the RECIPE SEAM: an arbitrary application with NO known protocol rides the generic bridge — launch is data, the wire states itself, bytes cross verbatim", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-attach-generic-"))
  const wireFile = join(dir, "app.wire")
  // The application: no MCP, no CDP — a bare TCP echo speaking its own
  // protocol; it states its wire address in the recipe's file.
  const appProgram = join(dir, "app.mjs")
  await writeFile(
    appProgram,
    `import { createServer } from 'node:net'
import { writeFile } from 'node:fs/promises'
const server = createServer((socket) => socket.on('data', (chunk) => socket.write('echo:' + chunk.toString('utf8'))))
server.listen(0, '127.0.0.1', async () => {
  await writeFile(${JSON.stringify(wireFile)}, 'tcp://127.0.0.1:' + server.address().port)
})
process.on('SIGTERM', () => process.exit(0))
`,
  )
  let minted = 0
  const attaches = new AttachRegister({ now: () => Date.now(), mint: () => `generic-${(minted += 1)}-0123456789abcdef` })
  const views: Array<{ url: string; title: string; transport: string }> = []
  const noticeClients = new Set<WsConnection>()
  const notify = (): void => {
    for (const client of noticeClients) client.send(Buffer.from('{"kind":"processes","head":"main"}'), false)
  }
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://t")
    if (url.pathname === "/processes") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ head: "main", processes: views.map((view) => ({ process: "proc:main:sha256:g", face: "app", view })) }))
      return
    }
    if (url.pathname === "/announce") {
      res.writeHead(202, { "content-type": "application/json" })
      res.end("{}")
      return
    }
    void handleAttach(attaches, req, res, url)
  })
  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url ?? "/", "http://t")
    if (url.pathname === "/events") {
      const ws = acceptWebSocket(req, socket, 4 * 1024)
      if (ws === undefined) return
      noticeClients.add(ws)
      ws.onClose(() => noticeClients.delete(ws))
      return
    }
    handleAttachUpgrade(attaches, req, socket, url)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  const base = `http://127.0.0.1:${port}`

  let bridge: ChildProcess | undefined
  try {
    bridge = spawn(
      process.execPath,
      [join(repo, "clients", "attach-host", "main.mjs"), "--machine", base, "--launch", `${process.execPath} ${appProgram}`, "--wire-file", wireFile],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
    let logs = ""
    bridge.stdout?.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))
    bridge.stderr?.on("data", (chunk: Buffer) => (logs += chunk.toString("utf8")))

    const procId = processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "generic" }] }, provenance: { kind: "machine", data: null }, parents: [] }).id)
    const opened = attaches.provision(main, procId, { offer: "external-app", label: "My app", raise: true })
    const drive = opened.drivePath.slice("/attach/".length)
    views.push({ url: `${base}${opened.path}`, title: opened.label, transport: "attach", attach: { offer: "external-app", hostConnected: false, driverConnected: false } } as never)
    notify()
    const session = attaches.driveSession(drive)
    assert.ok(session !== undefined)
    const deadline = Date.now() + 15000
    while (Date.now() < deadline && !session.hostConnected()) await sleepMs(100)
    assert.ok(session.hostConnected(), `the generic bridge never hosted the view: ${logs}`)

    // The driver speaks the APPLICATION'S OWN protocol — the relay and
    // the bridge never learn which.
    const driver = new WebSocket(`ws://127.0.0.1:${port}/attach/${drive}`)
    const answers: string[] = []
    driver.addEventListener("message", (event) => {
      if (typeof event.data === "string") answers.push(event.data)
      else void (event.data as Blob).arrayBuffer?.().then((buffer: ArrayBuffer) => answers.push(Buffer.from(buffer).toString("utf8")))
    })
    await new Promise<void>((resolve, reject) => {
      driver.addEventListener("open", () => resolve())
      driver.addEventListener("error", () => reject(new Error("driver connect failed")))
    })
    driver.send("ping")
    const answered = Date.now() + 5000
    while (Date.now() < answered && !answers.some((line) => line.includes("echo:ping"))) await sleepMs(50)
    assert.ok(answers.some((line) => line.includes("echo:ping")), `the application's own protocol never crossed: ${answers.join(" | ")} :: ${logs}`)
    driver.close()
  } finally {
    if (bridge !== undefined) {
      const gone = new Promise<void>((resolve) => bridge?.once("exit", () => resolve()))
      bridge.kill("SIGTERM")
      await gone
    }
    server.close()
    server.closeAllConnections?.()
    await rm(dir, { recursive: true, force: true })
  }
})

test("STRICTLY OPT-IN: the dev stack starts the bridge only on the user's explicit ask — an announced offer is the user's intent, never a default", async () => {
  // The witnessed class (tape 2026-08-15): dev.sh auto-started this
  // bridge, its "external-browser" offer stood in ANNOUNCEMENTS beside
  // the desktop shell's own, the model lawfully copied it — and a
  // native WSL Chromium opened OUTSIDE the desktop the user was
  // looking at, for the Nth time (a dozen orphaned tabs in its
  // profile). The channel exists only when the user opens it.
  const { readFile } = await import("node:fs/promises")
  const dev = await readFile(join(repo, "scripts", "dev.sh"), "utf8")
  const gate = dev.split("\n").find((line) => line.includes("BERRY_ATTACH_HOST") && line.includes("if"))
  assert.ok(gate !== undefined, "the bridge launch stands behind a BERRY_ATTACH_HOST gate")
  assert.match(gate, /"\$\{BERRY_ATTACH_HOST:-\}" == "on"/, "absent means OFF: only the explicit =on opens the channel")
})

test("§24.16 THE PINNED DRIVING RECIPE has one spelling — the desktop constant and the bridge's restatement are twins, so a version bump cannot teach two truths", async () => {
  const { readFile } = await import("node:fs/promises")
  const { DRIVE_RECIPE } = await import("../../clients/desktop/src/announce.ts")
  const bridge = await readFile(new URL("../../clients/attach-host/main.mjs", import.meta.url), "utf8")
  assert.ok(bridge.includes(DRIVE_RECIPE), "the bridge's announced recipe restates the desktop's one spelling verbatim")
  assert.equal(bridge.split("@playwright/mcp@").length, 2, "one recipe statement in the bridge — a second spelling is a second truth")
})
