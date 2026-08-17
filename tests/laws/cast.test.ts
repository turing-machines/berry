import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import type { Bytes } from "../../core/codec.ts"
import { utf8 } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import type { ProcessId, HeadName } from "../../core/names.ts"
import type { Process, ProcessEvent, Computer, Program, ProgramHome } from "../../ports/computer.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"
import { Head } from "../../machine/head.ts"
import { ProcessManager, CAST_FEED_MARKER } from "../../machine/process-manager.ts"
import { CastRegister, readCastContent, readInputEvent } from "../../machine/display/cast.ts"
import { Focus } from "../../machine/display/focus.ts"
import { handleCast } from "../../server/display/cast-door.ts"
import { sse } from "../../server/door-util.ts"
import { SILENT } from "../../ports/log.ts"
import { EventEmitter } from "node:events"

/**
 * The cast relay and focus (§12): the machine-hosted frame road of a
 * view — focus as ONE expiring variable per view (a double holder is
 * unrepresentable), one geometry with drifted frames discarded and
 * re-taught, presence and presentation proof as evidence,
 * capability-split doors, and the unified view declaration with the
 * feed token redacted from the record.
 */

const main = headNameFrom("main")
const proc = (): ProcessId => processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [] }, provenance, parents: [] }).id)
const provenance = { kind: "machine", data: null }

const register = (): CastRegister => {
  let counter = 0
  return new CastRegister({ now: () => Date.now(), mint: () => `viewtoken-${(counter += 1)}-0123456789abcdef` })
}

const declared = { feed: "feedtoken-0123456789abcdef", title: "Surface", raise: true }
const declaredWire = { cast: "feedtoken-0123456789abcdef", title: "Surface", raise: true }

type Seen = Array<Readonly<{ event: string; data: JsonValue }>>
const sinkInto = (seen: Seen) => (event: string, data: JsonValue) => seen.push({ event, data })

test("focus is one variable: claims refresh, the other operator is refused, expiry and release free it", () => {
  let at = 1000
  const focus = new Focus(() => at)
  assert.equal(focus.holder(), undefined)
  assert.equal(focus.claim("user", 5000), undefined)
  assert.equal(focus.holder(), "user")
  // The other operator cannot claim while held — a double holder is
  // unrepresentable, there is only one variable to hold; the refusal
  // derives from the same one read that observed the holder.
  const doubled = focus.claim("model", 5000) as { code: string; detail: { holder: string } }
  assert.equal(doubled.code, "focus_held")
  assert.equal(doubled.detail.holder, "user")
  // An operator never unseats the other by releasing.
  focus.release("model")
  assert.equal(focus.holder(), "user")
  // Expiry releases by silence.
  at += 5001
  assert.equal(focus.holder(), undefined)
  assert.equal(focus.claim("model", 1000), undefined)
  const refusal = focus.refusalFor("user") as { code: string; detail: { holder: string; expiresInMs: number } }
  assert.equal(refusal.code, "focus_held")
  assert.equal(refusal.detail.holder, "model")
  assert.ok(refusal.detail.expiresInMs <= 1000)
  focus.release("model")
  assert.equal(focus.holder(), undefined)
  // A free variable refuses nobody — a holder is never fabricated.
  assert.equal(focus.refusalFor("user"), undefined)
  assert.equal(focus.refusalFor("model"), undefined)
})

test("admission is structural: a weak feed token refuses, an accepted cast answers a relative machine path", () => {
  assert.deepEqual(readCastContent({ cast: "short", title: "x" }), {
    refused: "cast_feed_weak",
    expected: "an unguessable feed token of 16..128 characters — it is the program's capability to feed this view",
  })
  assert.ok("refused" in readCastContent("nonsense" as unknown as JsonValue))
  const casts = register()
  const opened = casts.open(main, proc(), declared)
  assert.ok(!("refused" in opened))
  assert.match(opened.path, /^\/cast\/viewtoken-1-0123456789abcdef\/$/)
  assert.equal(opened.title, "Surface")
  assert.equal(opened.raise, true)
})

test("a hover never claims; real input claims the user's focus; the model's turn refuses input and releases at after", async () => {
  const casts = register()
  casts.open(main, proc(), declared)
  const held = casts.feedSession(declared.feed)
  assert.ok(held !== undefined)
  const feederSeen: Seen = []
  held.attachFeeder(sinkInto(feederSeen))
  // A hover dispatches but claims nothing.
  assert.equal(held.input({ kind: "mouse", type: "mouseMoved", x: 1, y: 1 }).status, 200)
  assert.deepEqual(await held.guard("before"), { allow: true })
  assert.ok("attach" in ((await held.guard("after")) as { attach?: unknown }))
  // A press claims; the refusal names the holder and its own expiry.
  assert.equal(held.input({ kind: "mouse", type: "mousePressed", x: 1, y: 1, button: "left", buttons: 1, clickCount: 1 }).status, 200)
  const refused = (await held.guard("before")) as { allow: boolean; code: string; detail: { holder: string; expiresInMs: number } }
  assert.equal(refused.allow, false)
  assert.equal(refused.code, "focus_held")
  assert.equal(refused.detail.holder, "user")
  assert.ok(refused.detail.expiresInMs > 0 && refused.detail.expiresInMs <= 5000)
  // §12.11: presence never CREATES a claim — a page that merely
  // gained window focus once held the model off with no hand near it.
  held.userFocus("release")
  assert.deepEqual(await held.guard("before"), { allow: true })
  await held.guard("after")
  assert.deepEqual(held.userFocus("present"), { holder: null }, "a presence-born claim is unrepresentable")
  // Presence RENEWS a claim real input created.
  assert.equal(held.input({ kind: "mouse", type: "mousePressed", x: 2, y: 2, button: "left", buttons: 1, clickCount: 1 }).status, 200)
  assert.deepEqual(held.userFocus("present"), { holder: "user" })
  held.userFocus("release")
  // A heartbeat while the model holds is inert.
  assert.deepEqual(await held.guard("before"), { allow: true })
  assert.deepEqual(held.userFocus("present"), { holder: "model" })
  const crossing = held.input({ kind: "mouse", type: "mousePressed", x: 1, y: 1 })
  assert.equal(crossing.status, 409)
  assert.equal((crossing.body as { code?: string }).code, "focus_held")
  await held.guard("after")
  assert.equal(held.input({ kind: "mouse", type: "mousePressed", x: 1, y: 1 }).status, 200)
  // The forwarded events reached the feeder, hover included.
  assert.ok(feederSeen.filter((entry) => entry.event === "input").length >= 3)
})

test("§11.16 an accepted cast teaches BOTH its tokens to the record plane — a frame carrying either lands a mask", () => {
  const concealed: string[][] = []
  let counter = 0
  const casts = new CastRegister({
    now: () => Date.now(),
    mint: () => `viewtoken-${(counter += 1)}-0123456789abcdef`,
    conceal: (name, token) => void concealed.push([name, token]),
  })
  casts.open(main, proc(), declared)
  assert.deepEqual(concealed, [
    ["cast view token", "viewtoken-1-0123456789abcdef"],
    ["cast feed token", declared.feed],
  ])
})

test("§12 a token names exactly one live session: a collision refuses BEFORE anything closes; the owner re-declares freely", () => {
  const casts = register()
  // proc() is content-addressed: distinct processes need distinct calls.
  const procOf = (tag: string): ProcessId =>
    processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: tag }] }, provenance, parents: [] }).id)
  const owner = procOf("owner")
  const first = casts.open(main, owner, declared)
  assert.ok(!("refused" in first))
  const standing = casts.feedSession(declared.feed)
  assert.ok(standing !== undefined)
  // Another process declaring the same feed token is refused whole —
  // the standing session keeps its mapping (two sided maps once made
  // this a silent capture: the overwrite, then close() deleting the
  // survivor's entry).
  const stolen = casts.open(main, procOf("thief"), declared)
  assert.ok("refused" in stolen)
  assert.equal(stolen.refused, "cast_feed_taken")
  assert.equal(casts.feedSession(declared.feed), standing)
  // A feed token colliding with a live VIEW token is the same class —
  // the door resolves the view side first, so the feeder would open
  // the other session's viewer routes.
  const crossed = casts.open(main, procOf("crosser"), { feed: "viewtoken-1-0123456789abcdef", title: "x", raise: false })
  assert.ok("refused" in crossed)
  assert.equal(crossed.refused, "cast_feed_taken")
  assert.equal(casts.viewSession("viewtoken-1-0123456789abcdef"), standing)
  // The owning process re-declares its own token freely: a replace.
  const replaced = casts.open(main, owner, declared)
  assert.ok(!("refused" in replaced))
  assert.ok(casts.feedSession(declared.feed) !== undefined)
  assert.notEqual(casts.feedSession(declared.feed), standing)
})

test("§12.10 a reconnecting viewer receives the held newest frame at attach", () => {
  const casts = register()
  casts.open(main, proc(), declared)
  const session = casts.feedSession(declared.feed)
  assert.ok(session !== undefined)
  session.pushFrame("Zmlyc3Q=", 1280, 800)
  // The road is ENCODING-AGNOSTIC: the feeder's own image/* rides the
  // frame (a hardcoded jpeg once mis-labeled every other encoder);
  // absent defaults to image/jpeg — the common case stays one field
  // lighter.
  session.pushFrame("bmV3ZXN0", 1280, 800, "image/png")
  const seen: Seen = []
  session.attachViewer(sinkInto(seen))
  const frames = seen.filter((entry) => entry.event === "frame")
  assert.deepEqual(frames, [{ event: "frame", data: { seq: 2, data: "bmV3ZXN0", width: 1280, height: 800, mediaType: "image/png" } }])
  session.pushFrame("ZGVmYXVsdA==", 1280, 800)
  const defaulted = seen.filter((entry) => entry.event === "frame").at(-1)
  assert.equal((defaulted?.data as { mediaType?: string }).mediaType, "image/jpeg", "absent encoding reads as the road's default, never as unlabeled")
})

test("one geometry, one owner: a mismatched frame is discarded, STATED, and the geometry re-taught to the feeder", () => {
  const warned: string[] = []
  let counter = 0
  const casts = new CastRegister({
    now: () => Date.now(),
    mint: () => `viewtoken-${(counter += 1)}-0123456789abcdef`,
    log: { ...SILENT, warn: (message) => void warned.push(message) },
  })
  casts.open(main, proc(), declared)
  const session = casts.feedSession(declared.feed)
  assert.ok(session !== undefined)
  const feederSeen: Seen = []
  const viewerSeen: Seen = []
  session.attachFeeder(sinkInto(feederSeen))
  session.attachViewer(sinkInto(viewerSeen))
  // The feeder learns the owned geometry on attach.
  assert.deepEqual(feederSeen[0], { event: "geometry", data: { width: 1280, height: 800 } })
  const drifted = session.pushFrame("ZmFrZQ==", 500, 500)
  assert.equal(drifted.accepted, false)
  assert.ok(!viewerSeen.some((entry) => entry.event === "frame"), "a drifted frame never crosses, never scaled")
  assert.ok(feederSeen.filter((entry) => entry.event === "geometry").length >= 2, "the mismatch re-teaches the geometry")
  // §12.9: a mismatch is evidence of a foreign hand — stated, never silence.
  assert.ok(warned.some((message) => message.includes("geometry mismatch")))
  // The viewer's declaration moves the geometry; matching frames cross.
  assert.equal(session.setGeometry(640, 480), true)
  assert.equal(session.setGeometry(0, 99999), false)
  const landed = session.pushFrame("ZmFrZQ==", 640, 480)
  assert.equal(landed.accepted, true)
  assert.deepEqual(viewerSeen.filter((entry) => entry.event === "frame")[0]?.data, { seq: 1, data: "ZmFrZQ==", width: 640, height: 480, mediaType: "image/jpeg" })
})

test("presentation proof: only an acknowledged frame past the mutation is presented; the last viewer leaving releases focus", async () => {
  const casts = register()
  casts.open(main, proc(), declared)
  const session = casts.feedSession(declared.feed)
  assert.ok(session !== undefined)
  const feederSeen: Seen = []
  session.attachFeeder(sinkInto(feederSeen))
  // No viewer: proof is pending and unconnected.
  await session.guard("before")
  let after = (await session.guard("after")) as { attach: { live: { connected: boolean; frame: string } } }
  assert.deepEqual(after.attach.live, { connected: false, frame: "pending" })
  // A viewer sees a new frame but does not acknowledge: available.
  const viewerSeen: Seen = []
  const detach = session.attachViewer(sinkInto(viewerSeen))
  assert.ok(feederSeen.some((entry) => entry.event === "viewers" && JSON.stringify(entry.data) === '{"count":1}'))
  await session.guard("before")
  session.pushFrame("ZmFrZQ==", 1280, 800)
  const availablePromise = session.guard("after")
  await sleepMs(1600)
  after = (await availablePromise) as typeof after
  assert.deepEqual(after.attach.live, { connected: true, frame: "available" })
  // Acknowledged: presented.
  await session.guard("before")
  session.pushFrame("ZmFrZQ==", 1280, 800)
  session.ack(2)
  after = (await session.guard("after")) as typeof after
  assert.deepEqual(after.attach.live, { connected: true, frame: "presented" })
  // The last viewer leaving releases the user's claim — the claim is
  // born of real input (§12.11: presence never creates one).
  session.input({ kind: "mouse", type: "mousePressed", x: 1, y: 1, button: "left", buttons: 1, clickCount: 1 })
  detach()
  assert.deepEqual(await session.guard("before"), { allow: true })
  await session.guard("after")
})

test("the door splits by capability: view routes for the view token, feed routes for the feed token, 404 whole otherwise", async () => {
  const casts = register()
  casts.open(main, proc(), declared)
  const viewToken = "viewtoken-1-0123456789abcdef"
  const server = createServer((req, res) => void handleCast(casts, req, res, new URL(req.url ?? "/", "http://t")))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const base = typeof address === "object" && address !== null ? `http://127.0.0.1:${address.port}` : ""
  try {
    const page = await fetch(`${base}/cast/${viewToken}/`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /id="view"/)
    // The view token opens no feed door; the feed token opens no page.
    assert.equal((await fetch(`${base}/cast/${viewToken}/frame`, { method: "POST", body: "{}" })).status, 404)
    assert.equal((await fetch(`${base}/cast/${declared.feed}/`)).status, 405)
    assert.equal((await fetch(`${base}/cast/unknown-token/`)).status, 404)
    // A frame crosses the feed door and reaches the view stream.
    const streamPromise = (async () => {
      const response = await fetch(`${base}/cast/${viewToken}/stream`)
      const reader = response.body
      assert.ok(reader !== null)
      let seen = ""
      const decoder = new TextDecoder()
      for await (const chunk of reader) {
        seen += decoder.decode(chunk as Uint8Array, { stream: true })
        if (seen.includes("event: frame")) break
      }
      return seen
    })()
    await sleepMs(150)
    const pushed = await fetch(`${base}/cast/${declared.feed}/frame`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: "ZmFrZQ==", width: 1280, height: 800 }),
    })
    assert.equal(pushed.status, 200)
    assert.equal(((await pushed.json()) as { accepted: boolean }).accepted, true)
    const seen = await streamPromise
    assert.match(seen, /event: status/)
    assert.match(seen, /event: frame/)
    // The guard door answers verdicts.
    const verdict = await fetch(`${base}/cast/${declared.feed}/guard`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phase: "before" }),
    })
    assert.deepEqual(await verdict.json(), { allow: true })
    await fetch(`${base}/cast/${declared.feed}/guard`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phase: "after" }) })
  } finally {
    server.close()
  }
})

test("§12.16 the transport states the end: the live stream carries the end event before it closes", async () => {
  const casts = register()
  const owner = proc()
  casts.open(main, owner, declared)
  const viewToken = "viewtoken-1-0123456789abcdef"
  const server = createServer((req, res) => void handleCast(casts, req, res, new URL(req.url ?? "/", "http://t")))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const base = typeof address === "object" && address !== null ? `http://127.0.0.1:${address.port}` : ""
  try {
    const streamPromise = (async () => {
      const response = await fetch(`${base}/cast/${viewToken}/stream`)
      assert.ok(response.body !== null)
      let seen = ""
      const decoder = new TextDecoder()
      for await (const chunk of response.body) seen += decoder.decode(chunk as Uint8Array, { stream: true })
      return seen
    })()
    await sleepMs(150)
    casts.close(owner)
    const seen = await streamPromise
    // A close without the stated event would be indistinguishable from
    // a network drop — the viewer must learn the END, not "disconnected".
    assert.match(seen, /event: end/)
  } finally {
    server.close()
  }
})

test("§12.10 a stalled consumer skips events — the transport writes nothing while the socket needs drain, and nothing queues", () => {
  const req = new EventEmitter()
  const written: string[] = []
  const res = {
    writableNeedDrain: false,
    writableEnded: false,
    writeHead: (): void => undefined,
    write: (chunk: string): boolean => {
      written.push(chunk)
      return true
    },
    end: (chunk?: string): void => {
      if (chunk !== undefined) written.push(chunk)
      res.writableEnded = true
    },
  }
  let sink!: (event: string, data: JsonValue) => void
  sse(req as never, res as never, (held) => {
    sink = held
    return () => undefined
  })
  sink("frame", { seq: 1 })
  assert.equal(written.filter((chunk) => chunk.includes("event: frame")).length, 1)
  // The socket stops draining: further events are DROPPED, never queued
  // — droppable-by-glimpse streams stay latest-wins at the transport too.
  res.writableNeedDrain = true
  sink("frame", { seq: 2 })
  sink("frame", { seq: 3 })
  assert.equal(written.filter((chunk) => chunk.includes("event: frame")).length, 1, "a stalled consumer is skipped, never buffered")
  // Draining resumes: the END is still stated before the stream closes.
  res.writableNeedDrain = false
  sink("end", {})
  assert.ok(written.some((chunk) => chunk.includes("event: end")))
  assert.equal(res.writableEnded, true)
})

test("charitable input reading forwards only declared shapes", () => {
  assert.equal(readInputEvent({ kind: "mouse", type: "teleport", x: 1, y: 1 }), undefined)
  assert.equal(readInputEvent({ kind: "key", type: "keyDown", key: "x".repeat(64) }), undefined)
  assert.deepEqual(readInputEvent({ kind: "key", type: "keyDown", key: "a", code: "KeyA", text: "a", modifiers: 2 }), {
    kind: "key",
    type: "keyDown",
    key: "a",
    code: "KeyA",
    text: "a",
    modifiers: 2,
  })
})

// --- the declaration road through the process manager ---

class FakeProcess implements Process {
  private readonly queue: ProcessEvent[] = []
  private notify: (() => void) | undefined

  emit(event: ProcessEvent): void {
    this.queue.push(event)
    this.notify?.()
  }

  writeStdin(bytes: Bytes): Promise<number> {
    return Promise.resolve(bytes.byteLength)
  }

  async closeStdin(): Promise<void> {}
  async stop(): Promise<void> {}

  events(): AsyncIterable<ProcessEvent> {
    const self = this
    return (async function* () {
      for (;;) {
        while (self.queue.length > 0) {
          const event = self.queue.shift() as ProcessEvent
          yield event
          if (event.kind === "exit") return
        }
        await new Promise<void>((resolve) => {
          self.notify = resolve
        })
        self.notify = undefined
      }
    })()
  }
}

class FakeComputer implements Computer {
  readonly process = new FakeProcess()

  async spawn(_id: ProcessId, _program: Program, _args: readonly string[], _signal: AbortSignal, _home: ProgramHome): Promise<Process> {
    return this.process
  }
}

const rig = async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "id" }] }, provenance, parents: [] })
  const call = Block.create({ type: MESSAGE_TYPE, payload: { role: "tool_call", tool: "sys_spawn", input: {}, targets: {} }, provenance, parents: [root.id] })
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, root.id)] })
  const changed: HeadName[] = []
  const computer = new FakeComputer()
  const casts = register()
  const manager = new ProcessManager({
    records,
    blobs,
    computer,
    casts,
    bridge: () => new LineBridge(),
    graceMs: 5,
    viewChanged: (head) => changed.push(head),
  })
  const stdout = (text: string): void => computer.process.emit({ kind: "stdout", bytes: utf8.encode(text) })
  const until = async (condition: () => boolean | Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 200; i += 1) {
      if (await condition()) return
      await sleepMs(2)
    }
    assert.fail("condition never held")
  }
  const processPayloads = async (): Promise<readonly JsonValue[]> => {
    const at = await records.snapshot()
    const out: JsonValue[] = []
    for (const id of at.blockIds()) {
      const block = at.block(id)
      if (block !== undefined && block.type === PROCESS_TYPE) out.push(block.payload)
    }
    return out
  }
  return { manager, call, changed, computer, stdout, until, processPayloads, casts }
}

test("§12 an accepted cast-road view declaration opens the relay, registers the machine's relative viewer path, and lands redacted", async () => {
  const { manager, call, stdout, until, processPayloads, casts, changed } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!app") }, [])
  stdout(`booting\n${JSON.stringify({ view: declaredWire })}\nready\n`)
  await until(() => manager.liveViewsFor(main).length === 1)
  const view = manager.liveViewsFor(main)[0]
  assert.ok(view !== undefined)
  assert.match(view.url, /^\/cast\/viewtoken-1-0123456789abcdef\/$/)
  assert.equal(view.title, "Surface")
  assert.equal(view.raise, true)
  assert.ok(casts.feedSession(declared.feed) !== undefined)
  assert.deepEqual(changed, [main])
  await until(async () => (await processPayloads()).length >= 3)
  const rendered = JSON.stringify(await processPayloads())
  assert.ok(rendered.includes(CAST_FEED_MARKER), "the accepted declaration lands with the feed marker")
  assert.ok(!rendered.includes(declared.feed), "the feed token never becomes a block")
  assert.ok(rendered.includes("booting") && rendered.includes("ready"), "neighbor lines still land")
})

test("§12 a refused cast declaration states itself; death disconnects the cast with the process", async () => {
  const { manager, call, stdout, until, processPayloads, casts, computer } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!app") }, [])
  stdout(`${JSON.stringify({ view: { cast: "short", title: "x" } })}\n`)
  await until(async () => JSON.stringify(await processPayloads()).includes("cast_feed_weak"))
  assert.equal(manager.liveViewsFor(main).length, 0)
  // A good declaration, then death: the registry forgets everything.
  stdout(`${JSON.stringify({ view: declaredWire })}\n`)
  await until(() => manager.liveViewsFor(main).length === 1)
  const session = casts.feedSession(declared.feed)
  assert.ok(session !== undefined)
  const seen: Seen = []
  session.attachViewer(sinkInto(seen))
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await until(() => manager.liveViewsFor(main).length === 0)
  assert.equal(casts.feedSession(declared.feed), undefined)
  assert.ok(seen.some((entry) => entry.event === "end"), "the viewer learns the end")
})

test("STRICTLY OPT-IN: the composition wires the cast register only on the operator's explicit BERRY_CAST=on — cast is the road of last resort", async () => {
  // The witnessed class (tapes 2026-08-15, three trajectories in a
  // row): a register wired by default stood beside the desktop's
  // announced attach offer, and the model kept choosing relayed
  // frames over the native in-dock pane. Absent the knob, the road
  // does not exist and the one view admission refuses teaching the
  // lawful transports.
  const { readFile } = await import("node:fs/promises")
  const source = await readFile(new URL("../../composition/main.ts", import.meta.url).pathname, "utf8")
  const gate = source.split("\n").find((line) => line.includes('knob("BERRY_CAST")'))
  assert.ok(gate !== undefined, "the cast register construction stands behind a BERRY_CAST gate (read through the one knob table)")
  assert.match(gate, /!== "on"\s*$|!== "on"/, 'anything but the explicit "on" leaves the register unwired')
})
