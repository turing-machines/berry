import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { createRequire } from "node:module"
import WebSocket from "ws"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { Machine } from "../machine.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { encodeJson } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { encodeUtf8, decodeUtf8 } from "../utils/utf8.ts"
import { Screens } from "../server/screen.ts"
import { BerryServer } from "../server/server.ts"
import type { WireConversation } from "../server/wire.ts"
import { World } from "../world/world.ts"
import { BROWSER_START_MS, Browsers, type BrowserOptions, type BrowserPeer } from "../world/browser.ts"
import { Casts } from "../world/cast.ts"
import { readCards } from "../utils/cards.ts"
import { foldState } from "../utils/card-state.ts"
import { buildMarkdown } from "../clients/app/src/markdown.ts"
import { framePoint } from "../clients/app/src/cast-geometry.ts"

const { PageProtocol } = createRequire(import.meta.url)("../adapters/browser/page-protocol.cjs")
const { capturePage } = createRequire(import.meta.url)("../clients/desktop/page-capture.cjs")

test("desktop CDP projects only its guest and routes page and descendant sessions", async () => {
  const events: unknown[] = []
  const commands: unknown[] = []
  const protocol = new PageProtocol({ debugger: { sendCommand: async (method: string, params?: unknown, sessionId?: string) => {
    commands.push({ method, params, sessionId })
    return method === "Target.getTargetInfo" ? { targetInfo: { targetId: "guest", type: "webview", url: "https://example.com" } } : {}
  } } }, (event: unknown) => events.push(event))
  const targets = await protocol.command({ method: "Target.getTargets" })
  assert.deepEqual(targets.targetInfos.map((info: { targetId: string }) => info.targetId), ["guest"])
  await protocol.command({ method: "Target.setAutoAttach", params: { autoAttach: true } })
  assert.equal(events.length, 1)
  await protocol.command({ method: "Runtime.evaluate", params: { expression: "1" }, sessionId: "berry-page" })
  assert.deepEqual(commands.at(-1), { method: "Runtime.evaluate", params: { expression: "1" }, sessionId: undefined })
  protocol.event("Target.attachedToTarget", { sessionId: "child" })
  await protocol.command({ method: "Runtime.enable", sessionId: "child" })
  assert.deepEqual(commands.at(-1), { method: "Runtime.enable", params: {}, sessionId: "child" })
  protocol.event("Runtime.consoleAPICalled", { type: "log" })
  assert.deepEqual(events.at(-1), { method: "Runtime.consoleAPICalled", params: { type: "log" }, sessionId: "berry-page" })
  protocol.event("Target.detachedFromTarget", { sessionId: "child" })
  for (const command of [
    { method: "Browser.close" },
    { method: "Page.close", sessionId: "berry-page" },
    { method: "Browser.setDownloadBehavior" },
    { method: "Target.createTarget" },
    { method: "Target.getTargetInfo", params: { targetId: "glass" } },
    { method: "Runtime.enable", sessionId: "child" },
    { method: "Target.detachFromTarget", params: { sessionId: "glass" } },
  ]) await assert.rejects(protocol.command(command), /Foreign|one browser page|owns this page/)
})

test("a new desktop CDP driver receives the standing page's execution contexts", async () => {
  const events: unknown[] = []
  let enabled = false
  const protocol = new PageProtocol({ debugger: { sendCommand: async (method: string) => {
    if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "guest", type: "webview" } }
    if (method === "Runtime.disable") enabled = false
    if (method === "Runtime.enable" && !enabled) {
      enabled = true
      protocol.event("Runtime.executionContextCreated", { context: { id: 7, auxData: { isDefault: true } } })
    }
    return {}
  } } }, (event: unknown) => events.push(event))
  for (let driver = 0; driver < 2; driver += 1) {
    events.length = 0
    await protocol.command({ method: "Browser.getVersion" })
    await protocol.command({ method: "Target.setAutoAttach", params: { autoAttach: true, flatten: true } })
    await protocol.command({ method: "Runtime.enable", sessionId: "berry-page" })
    assert.deepEqual(events.at(-1), { method: "Runtime.executionContextCreated", params: { context: { id: 7, auxData: { isDefault: true } } }, sessionId: "berry-page" }, `driver ${driver} can evaluate in the existing page's main world`)
    assert.equal(events.length, 2, "attachment and main context both reach this driver")
  }
})

test("reconnecting a desktop driver renews existing iframe sessions and revokes the old ones", async () => {
  const events: any[] = []
  let attached = false, session = 0
  const protocol = new PageProtocol({ debugger: { sendCommand: async (method: string, params: any) => {
    if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "guest", type: "webview" } }
    if (method === "Target.setAutoAttach") {
      if (params.autoAttach && !attached) {
        session += 1
        protocol.event("Target.attachedToTarget", { sessionId: `iframe-${session}`, targetInfo: { type: "iframe", targetId: "ad" } })
      }
      attached = params.autoAttach
    }
    return {}
  } } }, (event: unknown) => events.push(event))
  for (let driver = 1; driver <= 2; driver += 1) {
    events.length = 0
    await protocol.command({ method: "Browser.getVersion" })
    await protocol.command({ method: "Target.setAutoAttach", params: { autoAttach: true } })
    await protocol.command({ method: "Target.setAutoAttach", params: { autoAttach: true, flatten: true }, sessionId: "berry-page" })
    assert.equal(events.at(-1).params.sessionId, `iframe-${driver}`)
    await protocol.command({ method: "Runtime.enable", sessionId: `iframe-${driver}` })
  }
  await assert.rejects(protocol.command({ method: "Runtime.enable", sessionId: "iframe-1" }), /Foreign/)
})

test("desktop screenshots capture the guest's scrolled viewport without a hanging CDP capture", async () => {
  const captures: unknown[] = []
  const crops: unknown[] = []
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width: 1200, height: 750 }),
    crop: (rect: unknown) => { crops.push(rect); return image },
    toPNG: () => Buffer.from("png"),
    toJPEG: (quality: number) => Buffer.from(`jpeg:${quality}`),
  }
  const guest = {
    debugger: { sendCommand: async (method: string) => {
      assert.equal(method, "Page.getLayoutMetrics", "captureScreenshot never reaches the hanging embedded CDP implementation")
      return { cssVisualViewport: { pageX: 100, pageY: 600, clientWidth: 800, clientHeight: 500 } }
    } },
    getZoomFactor: () => 1.5,
    capturePage: async (rect: unknown, options: unknown) => { captures.push({ rect, options }); return image },
  }
  const protocol = new PageProtocol({ debugger: guest.debugger, captureScreenshot: (params: unknown) => capturePage(guest, params) }, () => {})
  const clip = { x: 150, y: 700, width: 200, height: 100, scale: 1 }
  assert.deepEqual(await protocol.command({ method: "Page.captureScreenshot", sessionId: "berry-page", params: { clip } }), { data: Buffer.from("png").toString("base64") })
  assert.deepEqual(captures[0], { rect: undefined, options: { stayHidden: true, stayAwake: true } })
  assert.deepEqual(crops[0], { x: 75, y: 150, width: 300, height: 150 })
  assert.deepEqual(await protocol.command({ method: "Page.captureScreenshot", params: { format: "jpeg", quality: 95 } }), { data: Buffer.from("jpeg:95").toString("base64") })
  assert.deepEqual(captures[1], { rect: undefined, options: { stayHidden: true, stayAwake: true } })
  await assert.rejects(protocol.command({ method: "Page.captureScreenshot", params: { clip: { ...clip, height: 1000 }, captureBeyondViewport: true } }), /current viewport/)
  await assert.rejects(protocol.command({ method: "Page.captureScreenshot", params: { clip: { ...clip, width: NaN } } }), /finite/)
  await assert.rejects(protocol.command({ method: "Page.captureScreenshot", sessionId: "foreign" }), /Foreign/)
  assert.equal(captures.length, 3)
  assert.equal(crops.length, 1, "invalid or out-of-view captures fail before returning a misleading image")
})

const fixture = () => {
  const memory = volatileMemory()
  const html = memory.append(encodeUtf8('<!doctype html><button id="send" onclick="parent.postMessage({event:{choice:1}},\'*\')">Choose</button>'), [])
  const descriptor = appendValue(memory, { title: "Demo", content: `sha256:${html}`, mediaType: "text/html" })
  const screens = new Screens({ read: address => memory.get(address) })
  return { memory, html, descriptor, screens }
}

const clock = () => {
  let at = 0, token = 0
  const timers = new Map<() => void, number>()
  const options: BrowserOptions = { door: "http://localhost:8787", limit: 4, clock: () => at, token: () => `token-${++token}`, later: (callback, ms) => { timers.set(callback, at + ms); return () => { timers.delete(callback) } } }
  return { options, advance: (ms: number) => { at += ms; for (const [callback, deadline] of timers) if (deadline <= at) { timers.delete(callback); callback() } } }
}

const peer = () => {
  const messages: string[] = [], closed: string[] = []
  const wire: BrowserPeer = { send: message => messages.push(message), close: reason => closed.push(reason) }
  return { wire, messages, closed }
}

test("a screen is a graph value: source stays exact and its closure replays", () => {
  const { memory, html, descriptor, screens } = fixture()
  const screen = screens.resolve(descriptor)
  assert.equal(screen.kind, "page")
  assert.deepEqual(screens.data(screen), memory.get(html)!.data())
  assert.match(decodeUtf8(screens.frame(screen)), /^<!doctype html><style>::-webkit-scrollbar[^<]*<\/style><script>/)
  assert.match(decodeUtf8(screens.frame(screen)), /unhandledrejection/)
  assert.deepEqual(screens.asset(screen, []), { mediaType: "text/html", data: screens.frame(screen) })
  assert.deepEqual(screens.asset(screen, ["index.html"]), screens.asset(screen, []))
  assert.throws(() => screens.asset(screen, ["..", "secret"]))
  const restored = volatileMemory()
  const root = importBundle(restored, exportBundle(memory, descriptor))
  assert.deepEqual(new Screens({ read: address => restored.get(address) }).resolve(root), screen)
  const forged = memory.append(encodeJson({ title: "Forged", content: `sha256:${html}`, mediaType: "text/html" }), [])
  assert.throws(() => screens.resolve(forged), /descriptor edge/)
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "https://user:secret@example.com"]) {
    assert.throws(() => screens.resolve(appendValue(memory, { title: "Bad", url })), /HTTP/)
  }
})

test("directory applications serve only graph assets with explicit media types", () => {
  const { memory, html, screens } = fixture()
  const root = memory.append(encodeJson({ entries: [{ name: "index.html", kind: "file", edge: 0 }] }), [html])
  const screen = screens.resolve(appendValue(memory, { title: "Site", content: `sha256:${root}`, mediaType: "application/vnd.berry.directory" }))
  assert.equal(screens.asset(screen, []).mediaType, "text/html")
  assert.match(decodeUtf8(screens.asset(screen, ["index.html"]).data), /<button/)
  assert.throws(() => screens.asset(screen, ["..", "secret"]), /invalid application path/)
  assert.throws(() => screens.asset(screen, ["missing.js"]), /asset is absent/)
  const archive = screens.archive(screen)
  assert.equal(execFileSync("tar", ["-xOf", "-", "index.html"], { input: archive }).toString(), decodeUtf8(memory.get(html)!.data()), "downloads contain original source bytes")
  assert.equal(execFileSync("tar", ["-tf", "-"], { input: archive }).toString().trim(), "index.html")
})

test("HTML publication refuses a command receipt without guessing its generated file", () => {
  const { memory, html, screens } = fixture()
  const receipt = appendValue(memory, { exitCode: 0, files: { created: [{ path: "sentiment.html", bytes: 24313 }] }, stdout: "has data: True", file: `sha256:${html}` })
  const bad = appendValue(memory, { title: "Chart", content: `sha256:${receipt}`, mediaType: "text/html" })
  assert.throws(() => screens.resolve(bad), /HTML file address returned by read_file/)
  const json = appendValue(memory, { title: "Receipt", content: `sha256:${receipt}`, mediaType: "application/json" })
  assert.equal(screens.resolve(json).kind, "text")
  assert.deepEqual(screens.data(screens.resolve(json)), memory.get(receipt)!.data())
  const good = appendValue(memory, { title: "Chart", content: `sha256:${html}`, mediaType: "text/html" })
  assert.match(decodeUtf8(screens.frame(screens.resolve(good))), /<button/)
  assert.throws(() => screens.resolve(bad), /points to JSON/, "a new publication cannot rewrite the old address")
})

test("screen publications replace titles while malformed and historical values stay inspectable", async t => {
  const { memory, html, descriptor, screens } = fixture()
  const next = appendValue(memory, { title: "Demo", content: `sha256:${html}`, mediaType: "text/plain" })
  const invalid = appendValue(memory, { unexpected: true })
  const system = memory.append(encodeUtf8("Publish screens"), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [system])
  let turn = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 100_000, model: () => ({ generate: async () => ({ items: [{ kind: "text", text: ++turn === 1 ? `[Demo](screen:sha256:${descriptor}) [Invalid](screen:sha256:${invalid})` : `[Demo](screen:sha256:${next})` }], finishReason: "stop" }) }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, [descriptor, next, invalid].map(address => `sha256:${address}`)))
  const world = new World(machine, { maxSteps: 4 })
  t.after(() => world.shutdown())
  await world.resume()
  assert.deepEqual(screens.list(world.trace()), [{ address: String(descriptor), title: "Demo" }, { address: String(invalid), title: `Invalid screen ${String(invalid).slice(0, 12)}` }])
  await world.input([{ kind: "text", text: "Replace the screen" }])
  assert.deepEqual(screens.list(world.trace())[0], { address: String(next), title: "Demo" })
  // A page a task made reaches the line as the host's delivery of the task's ending, a machine value whose text names
  // it; the chat never repeats the link, so the list reads the delivery itself.
  const report = appendValue(memory, { title: "Report", content: `sha256:${html}`, mediaType: "text/html" })
  await world.publish("runtime:return", () => ({ value: appendValue(memory, { text: "Done", artifact: `sha256:${report}` }) }))
  assert.deepEqual(screens.list(world.trace()).map(screen => screen.title), ["Report", "Demo", `Invalid screen ${String(invalid).slice(0, 12)}`], "a delivered ending's page is listed, newest first")
  assert.equal(screens.resolve(descriptor).kind, "page")
  assert.throws(() => screens.resolve(invalid), /title/)
})

test("an open page lands its receipt once its host stands, tells of every change, and a page nobody hosts leaves nothing", async () => {
  const time = clock()
  const browsers = new Browsers(time.options)
  let changes = 0
  browsers.subscribe(() => { changes += 1 })
  const memory = volatileMemory()
  const argument = appendValue(memory, { action: "open", url: "https://example.com", title: "Docs" })
  const opening = browsers.execute(memory, { request: argument, tool: argument, argument, slot: 0 })
  let landed = false
  void opening.then(() => { landed = true }, () => { landed = true })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(landed, false, "the receipt waits for the host")
  assert.equal(changes, 1, "the opening is told")
  const host = peer()
  browsers.find(browsers.list()[0]!.host.split("/")[2]!, "host")!.host(host.wire, "glass")
  const receipt = JSON.parse(new TextDecoder().decode(memory.get(await opening)!.data()))
  assert.equal(receipt.connected, true, "the receipt names the host that stands")
  assert.equal(changes, 2, "the host's arrival is told")
  const orphan = browsers.execute(memory, { request: appendValue(memory, { action: "open", url: "https://example.org" }), tool: argument, argument: appendValue(memory, { action: "open", url: "https://example.org" }), slot: 1 })
  const refused = assert.rejects(orphan, /No window hosted the page within 60000 ms/)
  time.advance(BROWSER_START_MS)
  await refused
  assert.deepEqual(browsers.list().map(item => item.url), ["https://example.com/"], "a page nobody hosted is not listed")
})

test("managed browser readiness resolves only on host attachment and rejects failure, cancellation and timeout", async () => {
  const time = clock()
  const browsers = new Browsers({ ...time.options, open: () => {} })
  const session = browsers.open("ready", "https://example.com")
  let connected = false
  const waiting = session.ready().then(() => { connected = true })
  await Promise.resolve()
  assert.equal(connected, false)
  session.host(peer().wire, "process")
  await waiting
  const failed = browsers.open("failed", "https://example.com")
  const failure = assert.rejects(failed.ready(), /navigation failed/)
  failed.fail("navigation failed")
  await failure
  const timeout = browsers.open("timeout", "https://example.com")
  const timed = assert.rejects(timeout.ready(), new RegExp(`${BROWSER_START_MS} ms`))
  time.advance(BROWSER_START_MS)
  await timed
  const cancelled = browsers.open("cancelled", "https://example.com")
  const controller = new AbortController()
  const aborted = assert.rejects(cancelled.ready(controller.signal), /cancelled/)
  controller.abort(new Error("cancelled"))
  await aborted
  assert.equal(cancelled.snapshot().connected, false)
  browsers.shutdown()
})

test("browser rendezvous, tenancy, focus and host death have bounded ownership", () => {
  const time = clock()
  const browsers = new Browsers(time.options)
  const session = browsers.open("one", "https://example.com")
  const driver = peer(), host = peer(), other = peer()
  session.driver(driver.wire)
  session.fromDriver(driver.wire, '{"id":1,"method":"Page.enable"}')
  assert.equal(host.messages.length, 0)
  const disconnect = session.host(host.wire, "desktop-one")
  assert.equal(host.messages.length, 1)
  assert.throws(() => session.host(other.wire, "desktop-two"), /reserved/)
  session.focus("desktop-one", true)
  session.fromDriver(driver.wire, '{"id":2,"method":"Input.dispatchKeyEvent","sessionId":"berry-page"}')
  assert.match(driver.messages[0]!, /user is controlling/)
  assert.deepEqual(parseJson(driver.messages[0]!), { id: 2, sessionId: "berry-page", error: { code: -32000, message: "The user is controlling this browser; retry after they release it" } })
  time.advance(2001)
  session.fromDriver(driver.wire, '{"id":3,"method":"Page.getFrameTree"}')
  assert.equal(host.messages.length, 2)
  disconnect()
  assert.match(driver.closed[0]!, /host disconnected/)
  const late = browsers.open("late", "https://example.com")
  late.driver(other.wire)
  time.advance(BROWSER_START_MS)
  assert.match(other.closed[0]!, new RegExp(String(BROWSER_START_MS)))
  browsers.shutdown()
  assert.equal(browsers.find(session.driveToken, "drive"), undefined)
})

test("browser replies cannot cross a replaced driver even when CDP ids are reused", () => {
  const session = new Browsers(clock().options).open("one", "https://example.com")
  const host = peer(), first = peer(), second = peer()
  session.host(host.wire, "desktop")
  session.driver(first.wire)
  session.fromDriver(first.wire, '{"id":7,"method":"Runtime.evaluate"}')
  session.driver(second.wire)
  session.fromDriver(second.wire, '{"id":7,"method":"Runtime.evaluate","sessionId":"berry-page"}')
  assert.deepEqual(host.messages.map(message => (parseJson(message) as { id: number }).id), [1, 2])
  session.fromHost(host.wire, '{"id":1,"result":{"old":true}}')
  assert.deepEqual(second.messages, [])
  session.fromHost(host.wire, '{"id":2,"result":{"fresh":true}}')
  assert.deepEqual(parseJson(second.messages[0]!), { id: 7, sessionId: "berry-page", result: { fresh: true } })
  session.close()
})

test("cast viewers share one page without competing geometry and inherit ownership on disconnect", () => {
  const session = new Casts(clock().options).open("Shared page")
  const make = () => {
    const events: { event: string; value: unknown }[] = []
    return { events, send: (event: string, value: unknown) => events.push({ event, value }), close() {} }
  }
  const feeder = make(), first = make(), second = make()
  session.attach("feed", feeder)
  const leave = session.attach("view", first)
  session.viewer("geometry", { width: 640, height: 480 }, first)
  session.attach("view", second)
  session.viewer("geometry", { width: 360, height: 600 }, second)
  assert.deepEqual(feeder.events.filter(item => item.event === "geometry").at(-1)?.value, { width: 640, height: 480 })
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1kAAAAASUVORK5CYII="
  session.frame({ data, width: 640, height: 480 })
  assert.deepEqual(first.events, second.events)
  leave()
  assert.deepEqual(feeder.events.filter(item => item.event === "geometry").at(-1)?.value, { width: 360, height: 600 })
  assert.throws(() => session.viewer("ack", { seq: 1 }, first), /not connected/)
  session.close()
})

test("pointer coordinates follow the displayed frame at different sizes and ignore letterboxing", () => {
  assert.deepEqual(framePoint({ width: 400, height: 800 }, { width: 800, height: 600 }, 200, 400), { x: 400, y: 300, scale: 0.5 })
  assert.equal(framePoint({ width: 400, height: 800 }, { width: 800, height: 600 }, 200, 10), undefined)
  assert.equal(framePoint({ width: 0, height: 800 }, { width: 800, height: 600 }, 0, 0), undefined)
})

test("casts reject geometry drift, distinguish available from presented, and die with the feeder", () => {
  const time = clock()
  const casts = new Casts(time.options)
  const session = casts.open("Canvas")
  const events: { event: string; value: unknown }[] = []
  const sink = { send: (event: string, value: unknown) => events.push({ event, value }), close: () => undefined }
  const end = session.attach("feed", sink)
  session.attach("view", sink)
  session.viewer("geometry", { width: 1, height: 1 })
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1kAAAAASUVORK5CYII="
  assert.deepEqual(session.guard("before"), { allow: true })
  assert.deepEqual(session.frame({ data, width: 2, height: 2 }), { accepted: false, geometry: { width: 1, height: 1 } })
  session.frame({ data, width: 1, height: 1 })
  const count = events.length
  session.viewer("geometry", { width: 1, height: 1 })
  assert.equal(events.length, count, "unchanged geometry neither clears the frame nor feeds a resize loop")
  assert.deepEqual(session.guard("after"), { connected: true, frame: "available" })
  session.viewer("ack", { seq: 1 })
  assert.deepEqual(session.guard("after"), { connected: true, frame: "presented" })
  end()
  assert.equal(casts.find(session.feed, "feed"), undefined)
  assert.throws(() => session.frame({ data, width: 1, height: 1 }), /not connected/)
})

test("cards stay ordered and invalid specs stay code; screen links do not navigate", () => {
  const text = 'Before\n```card\n{"root":{"type":"chips","props":{"options":["One","Two"]}}}\n```\nAfter'
  assert.deepEqual(readCards(text).map(segment => segment.kind), ["words", "card", "words"])
  assert.equal(readCards('```card\n{"card":"missing"}\n```')[0]?.kind, "words")
  assert.deepEqual(foldState({}, [{ event: { choice: "One" } }, { event: { choice: "Two" } }]).report, { choice: "Two" })
  const markdown = buildMarkdown(() => "")
  const rendered = markdown.render(`[Demo](screen:sha256:${"a".repeat(64)})`)
  assert.match(rendered, /data-screen="a{64}"/)
  assert.doesNotMatch(rendered, /href="screen:/)
  // One law for what a link opens: a recording's transcript and a thread's conversation open the same way, short spellings included.
  assert.match(markdown.render(`[Recording 21:37](recording:sha256:${"b".repeat(12)})`), /href="#recording" data-recording="b{12}"/)
  assert.match(markdown.render(`[Call 21:40](session:sha256:${"c".repeat(64)})`), /href="#session" data-session="c{64}"/)
  assert.doesNotMatch(markdown.render(`[x](recording:sha256:${"b".repeat(11)})`), /data-recording/, "too short a spelling opens nothing")
  assert.doesNotMatch(markdown.render('<script>alert(1)</script>'), /<script>/)
})

test("HTTP screen reporting records the source edge and browser CDP is relayed", async t => {
  const { memory, descriptor } = fixture()
  const system = memory.append(encodeUtf8("Reply done"), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [system])
  const machine = new Machine({ memory, heads: new VolatileHead(), model: () => ({ generate: async () => ({ items: [{ kind: "text", text: "Done" }], finishReason: "stop" }) }), resultBytes: 100_000 })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 4 })
  const time = clock()
  const browsers = new Browsers(time.options)
  const browser = browsers.open("browser", "https://example.com")
  const server = new BerryServer({ world, browsers })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  t.after(async () => { await server.close(); browsers.shutdown(); await world.shutdown() })
  const receipt = appendValue(memory, { exitCode: 0, stdout: "has data: True" })
  const bad = appendValue(memory, { title: "Bad HTML", content: `sha256:${receipt}`, mediaType: "text/html" })
  for (const route of ["screen", "screen/frame"]) {
    const response = await fetch(`${base}/${route}?address=${bad}`)
    assert.equal(response.status, 400, `${route} refuses the same invalid publication`)
    assert.match(await response.text(), /HTML file address returned by read_file/)
  }
  const response = await fetch(`${base}/screen/frame?address=${descriptor}`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-security-policy")!, /sandbox allow-scripts/)
  assert.doesNotMatch(response.headers.get("content-security-policy")!, /allow-same-origin/)
  for (const route of ["screen", "screen/frame", "screen/data", "memory", "data"]) {
    const plain = await fetch(`${base}/${route}?address=${descriptor}`)
    const referred = await fetch(`${base}/${route}?address=sha256:${descriptor}`)
    assert.equal(referred.status, 200, `${route} accepts the graph reference spelling`)
    assert.equal(referred.headers.get("content-type"), plain.headers.get("content-type"))
    assert.equal(await referred.text(), await plain.text(), `${route} selects the identical value`)
    const short = await fetch(`${base}/${route}?address=sha256:${String(descriptor).slice(0, 12)}`)
    assert.equal(short.status, 400, "HTTP cannot guess a prefix outside a compiled Context")
    assert.match(await short.text(), /all 64 lowercase hex digits/)
  }
  // The machine's own browser reads the machine's pages under its drive capability, the road a relay lets through.
  const owned = await fetch(`${base}/browser/${browser.driveToken}/own/screen/frame?address=${descriptor}`)
  assert.equal(owned.status, 200)
  assert.equal(await owned.text(), await (await fetch(`${base}/screen/frame?address=${descriptor}`)).text(), "the same page as its plain path")
  assert.match(owned.headers.get("content-security-policy")!, /sandbox allow-scripts/)
  assert.equal((await fetch(`${base}/browser/${browser.hostToken}/own/screen/frame?address=${descriptor}`)).status, 404, "the host's token drives nothing and reads nothing")
  assert.equal((await fetch(`${base}/browser/no-such-browser/own/screen/frame?address=${descriptor}`)).status, 404, "a token of no live browser finds nothing")
  for (const path of ["state", "conversation", "memory?address=" + descriptor, "screen?address=" + descriptor, "screens", "browser/x/own/screen/frame"])
    assert.equal((await fetch(`${base}/browser/${browser.driveToken}/own/${path}`)).status, 404, `${path} is no page road`)
  assert.equal((await fetch(`${base}/browser/${browser.driveToken}/own/screen/frame?address=${descriptor}`, { method: "POST" })).status, 404, "reading only")
  const prefixedBad = await fetch(`${base}/screen/frame?address=sha256:${bad}`)
  assert.equal(prefixedBad.status, 400, "reference spelling cannot bypass content validation")
  assert.match(await prefixedBad.text(), /HTML file address returned by read_file/)
  assert.equal((await fetch(`${base}/state`, { headers: { origin: "null" } })).status, 403)
  const report = await fetch(`${base}/screen/input`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screen: String(descriptor), event: { choice: 1 } }) })
  assert.equal(report.status, 202, await report.text())
  const input = world.trace().events.find(entry => entry.event.kind === "input")
  assert.ok(input?.event.kind === "input")
  assert.equal(input.event.source, "machine", "page data is not authored chat text")
  const conversation = await (await fetch(`${base}/conversation`)).json() as WireConversation
  const projected = conversation.messages.find(message => message.origin?.via === "screen")
  assert.ok(projected && "source" in projected && projected.source === "machine", "Glass receives provenance for its common visibility rule")
  assert.ok(input.event.content.some(part => part.kind === "data" && part.address.equals(descriptor)))
  const host = new WebSocket(`${base.replace("http", "ws")}/browser/${browser.hostToken}/host?client=test`)
  const driver = new WebSocket(`${base.replace("http", "ws")}/browser/${browser.driveToken}/drive`)
  t.after(() => { host.terminate(); driver.terminate() })
  await Promise.all([once(host, "open"), once(driver, "open")])
  const received = once(host, "message")
  driver.send('{"id":7,"method":"Page.enable"}')
  assert.equal(String((await received)[0]), '{"id":1,"method":"Page.enable"}')
  const answered = once(driver, "message")
  host.send('{"id":1,"result":{}}')
  assert.deepEqual(parseJson(String((await answered)[0])), { id: 7, result: {} })
})

test("a path of the machine's own opens at the machine's door: a page made with store is opened as /screen/frame?address=…, and nothing that is neither a path nor an HTTP(S) URL is opened", () => {
  const time = clock()
  const browsers = new Browsers({ ...time.options, open: () => {} })
  const address = `sha256:${"a".repeat(64)}`
  const own = browsers.open("own", `/screen/frame?address=${address}`, "My page")
  assert.equal(own.url, `http://localhost:8787/screen/frame?address=${address}`, "the door that holds the machine resolves its own path: no line guesses a host or a port")
  assert.equal(browsers.open("web", "https://example.com/docs", "Docs").url, "https://example.com/docs", "an absolute URL stands as it is")
  // A relay before the machine stands under a prefix and admits the machine's pages only under the capability of the
  // browser that reads them: the path stands after the door whole, behind that browser's drive token.
  const relayed = new Browsers({ ...time.options, door: "http://relay.internal:9/machine/0f0e", relayed: true, open: () => {} })
  const page = relayed.open("own", "/workspace/shop/index.html", "Shop")
  assert.equal(page.url, `http://relay.internal:9/machine/0f0e/browser/${page.driveToken}/own/workspace/shop/index.html`)
  assert.equal(relayed.open("web", "https://example.com/docs", "Docs").url, "https://example.com/docs", "the web is no page of the machine's")
  const prefixed = new Browsers({ ...time.options, door: "http://localhost:8787/berry", open: () => {} })
  assert.equal(prefixed.open("own", `/screen/frame?address=${address}`, "My page").url, `http://localhost:8787/berry/screen/frame?address=${address}`, "a door under a prefix keeps it")
  assert.throws(() => browsers.open("other", "//evil.example/screen", "X"), /absolute HTTP\(S\) URL/, "a scheme-relative URL is no path of the machine's")
  assert.throws(() => browsers.open("file", "file:///etc/passwd", "X"), /absolute HTTP\(S\) URL/)
  assert.equal(browsers.open("site", "file:///workspace/shop/index.html", "Shop").url, "http://localhost:8787/workspace/shop/index.html", "a file URL into the workspace opens as the workspace path it names")
  assert.throws(() => browsers.open("bare", "screen/frame", "X"), /\/workspace\/<workspace-relative path>/, "the refusal explains how to inspect a created file")
})

/** The model's browser gestures as the tool takes them, each call its own invocation, and the receipt each lands. */
const gestures = (browsers: Browsers) => {
  const memory = volatileMemory()
  let slot = 0
  const call = (args: Record<string, string>) => {
    const argument = appendValue(memory, args)
    return browsers.execute(memory, { request: argument, tool: argument, argument, slot: slot++ })
  }
  const receipt = async (pending: ReturnType<Browsers["execute"]>): Promise<Record<string, any>> => parseJson(decodeUtf8(memory.get(await pending)!.data())) as Record<string, any>
  return { call, receipt }
}
/** The page's events as its host relays them once a driver attached: under the page's own session, which the host names. */
const PAGE_SESSION = JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: "berry-page", targetInfo: { type: "page" } } })
const pageEvent = (method: string, params: unknown): string => JSON.stringify({ method, params, sessionId: "berry-page" })

test("a page already open is loaded afresh in its own session, and the receipt says so: one page, one session", async () => {
  const time = clock()
  const browsers = new Browsers(time.options)
  const { call, receipt } = gestures(browsers)
  const first = call({ action: "open", url: "/workspace/shop/index.html", title: "Shop" })
  const host = peer()
  const session = browsers.find(browsers.list()[0]!.host.split("/")[2]!, "host")!
  const gone = session.host(host.wire, "glass")
  const opened = await receipt(first)
  const driver = peer()
  session.driver(driver.wire)
  session.fromHost(host.wire, PAGE_SESSION)
  session.fromDriver(driver.wire, '{"id":1,"method":"Page.enable","sessionId":"berry-page"}')
  session.fromDriver(driver.wire, '{"id":2,"method":"Runtime.enable","sessionId":"berry-page"}')
  // The same page again, spelled as the workspace's file URL: its host loads it afresh at its address, which the door
  // resolves again, so the page shows the file as it stands now.
  const again = call({ action: "open", url: "file:///workspace/shop/index.html", title: "Shop" })
  const navigate = parseJson(host.messages.at(-1)!) as { id: number; method: string; params: unknown }
  assert.deepEqual([navigate.method, navigate.params], ["Page.navigate", { url: opened.url }])
  session.fromHost(host.wire, JSON.stringify({ id: navigate.id, result: { frameId: "main", loaderId: "second" } }))
  session.fromHost(host.wire, pageEvent("Page.frameNavigated", { frame: { id: "main", url: "http://localhost:8787/site/abc/" } }))
  session.fromHost(host.wire, pageEvent("Runtime.exceptionThrown", { timestamp: 5, exceptionDetails: { text: "Uncaught", url: "http://localhost:8787/site/abc/app.js", lineNumber: 11, exception: { description: "TypeError: draw is not a function\n    at app.js:12:3" } } }))
  session.fromHost(host.wire, pageEvent("Page.loadEventFired", { timestamp: 6 }))
  const reloaded = await receipt(again)
  assert.match(reloaded["reloaded"], /already showed this page: it was loaded afresh at its address in that session, whose automation drives it still/)
  assert.equal(reloaded["id"], opened["id"])
  assert.deepEqual(reloaded["consoleErrors"], ["TypeError: draw is not a function (http://localhost:8787/site/abc/app.js:12)"], "the receipt carries what the page said as it loaded")
  assert.equal(browsers.list().length, 1, "one page, one session")
  // A reload its host refuses, the person's hand on the page, is refused in the host's words; the page stays theirs.
  const held = call({ action: "open", url: "/workspace/shop/index.html", title: "Shop" })
  const refused = parseJson(host.messages.at(-1)!) as { id: number }
  session.fromHost(host.wire, JSON.stringify({ id: refused.id, error: { code: -32000, message: "The user is controlling this browser; retry after they release it" } }))
  await assert.rejects(held, /^Error: The user is controlling this browser; retry after they release it$/)
  assert.deepEqual(browsers.list().map(item => item.id), [opened["id"]])
  // A page whose host is gone cannot load so: its session ends, and a new one opens the page.
  gone()
  const reopening = call({ action: "open", url: "/workspace/shop/index.html", title: "Shop" })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(browsers.list().length, 1)
  browsers.find(browsers.list()[0]!.host.split("/")[2]!, "host")!.host(peer().wire, "glass")
  const reopened = await receipt(reopening)
  assert.notEqual(reopened["id"], opened["id"])
  assert.equal(reopened["reloaded"], undefined)
})

test("an open's receipt names the errors the page's console said, those said before its automation listened among them", async () => {
  const time = clock()
  const host = peer(), driver = peer()
  // The page as Chromium tells it to a client that enables its Runtime and Log: what the document already said,
  // again to every client that attaches.
  const said = [
    pageEvent("Runtime.consoleAPICalled", { type: "log", timestamp: 1, args: [{ type: "string", value: "ready" }] }),
    pageEvent("Runtime.consoleAPICalled", { type: "error", timestamp: 2, args: [{ type: "string", value: "chart failed:" }, { type: "object", description: "Error: no data" }] }),
    pageEvent("Log.entryAdded", { entry: { source: "network", level: "error", text: "Failed to load resource: the server responded with a status of 404 (Not Found)", url: "http://localhost:8787/favicon.ico", timestamp: 3 } }),
  ]
  const connections: (() => void)[] = []
  const browsers: Browsers = new Browsers({ ...time.options, automation: {
    // The automation attaches as the browser server does: it enables the page's Runtime, and hears the replay.
    connect: async (drive: string) => {
      const session = browsers.find(/\/browser\/([^/]+)\/drive$/.exec(drive)![1]!, "drive")!
      connections.push(session.driver(driver.wire))
      session.fromHost(host.wire, PAGE_SESSION)
      session.fromDriver(driver.wire, '{"id":1,"method":"Runtime.enable","sessionId":"berry-page"}')
      for (const message of [...said, ...said]) session.fromHost(host.wire, message)
      return { connection: "browser-1", tools: ["browser_snapshot"] }
    },
    disconnect: async () => {},
  } })
  const { call, receipt } = gestures(browsers)
  const opening = call({ action: "open", url: "/workspace/shop/index.html", title: "Shop" })
  browsers.find(browsers.list()[0]!.host.split("/")[2]!, "host")!.host(host.wire, "glass")
  const opened = await receipt(opening)
  assert.deepEqual(opened["consoleErrors"], ["chart failed: Error: no data", "Failed to load resource: the server responded with a status of 404 (Not Found) (http://localhost:8787/favicon.ico)"], "errors alone, each once, however often the page repeated them to a new listener")
  // A page its automation no longer drives is opened anew, and its automation connected again.
  connections[0]!()
  const again = call({ action: "open", url: "/workspace/shop/index.html", title: "Shop" })
  await new Promise(resolve => setImmediate(resolve))
  browsers.find(browsers.list()[0]!.host.split("/")[2]!, "host")!.host(peer().wire, "glass")
  const reopened = await receipt(again)
  assert.equal(reopened["reloaded"], undefined)
  assert.notEqual(reopened["id"], opened["id"])
  assert.equal(connections.length, 2, "the new session's automation is connected")
  assert.equal(browsers.list().length, 1)
  // A page nobody listens to says nothing: the receipt names no errors rather than an empty list that reads as none.
  const unheard = new Browsers(time.options)
  const quiet = gestures(unheard)
  const pending = quiet.call({ action: "open", url: "https://example.com", title: "Docs" })
  unheard.find(unheard.list()[0]!.host.split("/")[2]!, "host")!.host(peer().wire, "glass")
  assert.equal("consoleErrors" in await quiet.receipt(pending), false)
})

test("every browser refusal names its road: an address it cannot read, the session limit, a close of no session", async () => {
  const time = clock()
  const browsers = new Browsers({ ...time.options, open: () => {} })
  const { call, receipt } = gestures(browsers)
  await assert.rejects(call({ action: "open", url: "ftp://example.com/x" }), /^Error: browser url "ftp:\/\/example\.com\/x" is neither an absolute HTTP\(S\) URL without credentials nor a path of this machine: open a workspace file as \/workspace\/<workspace-relative path>/)
  await assert.rejects(call({ action: "open" }), /^Error: browser takes \{action:"open",url:/)
  for (const name of ["session-one:0", "b", "c", "d"]) browsers.open(name, `https://example.com/${name}`)
  await assert.rejects(call({ action: "open", url: "https://example.com/e" }), /^Error: browser session limit reached: 4 pages stand, the most this machine holds \(standing: session-one:0 \(https:\/\/example\.com\/session-one:0\), b .*\); close one with browser \{action:"close",session:"<id>"\}, or open a page that stands again/)
  await assert.rejects(call({ action: "close", session: "z" }), /^Error: browser close: no session z stands; standing: session-one:0 /, "a close of no session is refused, never answered closed")
  assert.deepEqual(await receipt(call({ action: "close", session: "session-one" })), { closed: "session-one:0" }, "a prefix only one session has names it")
  assert.equal(browsers.list().length, 3)
})
