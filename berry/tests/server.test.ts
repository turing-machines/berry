import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer as createHttpServer } from "node:http"
import { test } from "node:test"
import WebSocket, { WebSocketServer } from "ws"
import { FileSystem } from "../adapters/file-system.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { seedBundle } from "../composition/seed.ts"
import { Machine } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { BlockDraft } from "../memory/block.ts"
import { Payload } from "../memory/payload.ts"
import { Tree } from "../memory/tree.ts"
import { LogConfig, Logger, type LogSink } from "../infra/log.ts"
import type { Model, ModelResponse } from "../model/model.ts"
import type { Context } from "../processor/compile.ts"
import { BerryServer } from "../server/server.ts"
import { BUNDLE_TYPE, type LineagePage, type Notification, type SightPage, type TracePage, type WireMemoryEntry } from "../server/wire.ts"
import { FileGraph, mediaTypeOf } from "../world/files.ts"
import { World } from "../world/port.ts"
import type { SessionsPort } from "../world/port.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

const MACHINE_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

class GatedModel implements Model {
  readonly entered: Promise<void>
  #enter: (() => void) | undefined
  #release: ((response: ModelResponse) => void) | undefined

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  respond(_context: Context): Promise<ModelResponse> {
    this.#enter?.()
    return new Promise((resolve) => { this.#release = resolve })
  }

  release(text: string): void {
    this.#release?.(ScriptedModel.say(text))
  }
}

class LiveForkModel implements Model {
  readonly entered: Promise<void>
  readonly #releases = new Map<string, (response: ModelResponse) => void>()
  #enter: (() => void) | undefined
  #rootPasses = 0

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  respond(context: Context): Promise<ModelResponse> {
    if (!context.system.text.includes("child system")) {
      this.#rootPasses += 1
      return Promise.resolve(this.#rootPasses === 1
        ? ScriptedModel.bundle(
            { tool: "call", args: { system: "child.md", base: "head", argument: "first branch" } },
            { tool: "call", args: { system: "child.md", base: "head", argument: "second branch" } },
          )
        : ScriptedModel.say("joined"))
    }
    const rendered = context.system.text
    const name = rendered.includes("first branch") ? "first" : rendered.includes("second branch") ? "second" : undefined
    assert.ok(name !== undefined)
    return new Promise((resolve) => {
      this.#releases.set(name, resolve)
      if (this.#releases.size === 2) this.#enter?.()
    })
  }

  release(name: "first" | "second"): void {
    this.#releases.get(name)?.(ScriptedModel.say(`${name} answer`))
  }
}

class Lines implements LogSink {
  readonly values: string[] = []
  write(line: string): void { this.values.push(line) }
}

test("a process route gives an arbitrary site its own root, keeps entry secrets private, proxies APIs, and disappears with its owner", async (t) => {
  const seen: Array<Readonly<{ method: string; url: string; body: string }>> = []
  const upstreamSockets = new WebSocketServer({ noServer: true })
  upstreamSockets.on("connection", (socket) => socket.on("message", (message) => socket.send(`echo:${String(message)}`)))
  const upstream = createHttpServer((request, response) => {
    const chunks: Uint8Array[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      seen.push({ method: request.method ?? "", url: request.url ?? "", body: Buffer.concat(chunks).toString() })
      if (request.url === "/?key=secret") {
        response.writeHead(200, {
          "content-type": "text/html",
          "set-cookie": "session=ok; Domain=127.0.0.1; Path=/; HttpOnly",
          "x-frame-options": "DENY",
          "content-security-policy": "frame-ancestors 'none'",
          "cross-origin-resource-policy": "same-origin",
        })
        response.end("<script>location.replace('/')</script>")
        return
      }
      if (request.url === "/" && request.headers.cookie?.includes("session=ok") === true) {
        response.writeHead(200, { "content-type": "text/html", "x-frame-options": "DENY" })
        response.end("<!doctype html><h1>ready at my root</h1>")
        return
      }
      response.writeHead(200, { "content-type": "text/plain", "x-frame-options": "DENY" })
      response.end(`upstream ${request.url ?? ""}`)
    })
  })
  upstream.on("upgrade", (request, socket, head) => {
    assert.ok(request.url === "/socket?key=secret" || request.url === "/socket")
    upstreamSockets.handleUpgrade(request, socket, head, (webSocket) => upstreamSockets.emit("connection", webSocket, request))
  })
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  t.after(() => upstream.listening
    ? new Promise<void>((resolve, reject) => upstream.close((error) => error === undefined ? resolve() : reject(error)))
    : Promise.resolve())
  const upstreamAddress = upstream.address()
  assert.ok(typeof upstreamAddress === "object" && upstreamAddress !== null)

  const process = "process:route:0"
  let alive = true
  const sessions: SessionsPort = {
    connect: () => undefined,
    restore: () => undefined,
    heard: () => undefined,
    shutdown: () => Promise.resolve(),
    quiet: () => true,
    views: () => [],
    route: (asked) => alive && asked === process ? { process, target: `http://127.0.0.1:${upstreamAddress.port}/?key=secret` } : undefined,
    paneByToken: () => undefined,
    paneByProcess: () => undefined,
  }
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "route-proxy", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  machine.start(fixture.export())
  const world = new World(machine, { sessions })
  const server = new BerryServer({ world })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}/route/${encodeURIComponent(process)}/`

  const apiRead = await fetch(`${base}status`)
  assert.equal(await apiRead.text(), "upstream /status?key=secret")
  assert.deepEqual(seen[0], { method: "GET", url: "/status?key=secret", body: "" })

  const named = await fetch(base, { redirect: "manual", headers: { "sec-fetch-dest": "iframe" } })
  assert.equal(named.status, 307)
  const live = named.headers.get("location")
  assert.ok(live !== null)
  assert.doesNotMatch(live, new RegExp(`${upstreamAddress.port}|secret|process:`))

  // This is the shape that exposed the path-prefix fallacy in production:
  // the entry page performs a JS root navigation. The root remains this
  // route's isolated Berry origin, not Berry's API origin, while the upstream
  // session cookie is carried by the transport even in an opaque iframe.
  const bootstrap = await fetch(live)
  assert.match(await bootstrap.text(), /location\.replace\('\/'\)/)
  assert.equal(bootstrap.headers.get("x-frame-options"), null)
  assert.equal(bootstrap.headers.get("content-security-policy"), null)
  assert.equal(bootstrap.headers.get("cross-origin-resource-policy"), null)
  assert.equal(bootstrap.headers.get("set-cookie"), null)
  assert.deepEqual(seen[1], { method: "GET", url: "/?key=secret", body: "" })
  const reloaded = await fetch(live)
  assert.match(await reloaded.text(), /location\.replace\('\/'\)/)
  assert.deepEqual(seen[2], { method: "GET", url: "/?key=secret", body: "" })
  const unknownEntry = new URL(live)
  unknownEntry.searchParams.set("__berry_route_entry", "not-the-entry")
  assert.equal((await fetch(unknownEntry)).status, 404)
  const rooted = new URL("/", live)
  assert.equal(rooted.origin, new URL(live).origin)
  const ready = await fetch(rooted)
  assert.match(await ready.text(), /ready at my root/)
  assert.equal(seen[3]?.url, "/")

  const posted = await fetch(`${base}api?item=1`, { method: "POST", body: "hello" })
  assert.equal(await posted.text(), "upstream /api?key=secret&item=1")
  assert.deepEqual(seen[4], { method: "POST", url: "/api?key=secret&item=1", body: "hello" })

  const socket = new WebSocket(new URL("/socket", live).toString().replace(/^http/, "ws"))
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve)
    socket.once("error", reject)
  })
  socket.send("hello")
  assert.equal(await new Promise<string>((resolve) => socket.once("message", (message) => resolve(String(message)))), "echo:hello")
  const socketClosed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
  socket.close()
  await socketClosed

  await new Promise<void>((resolve, reject) => upstream.close((error) => error === undefined ? resolve() : reject(error)))
  const unreachable = await fetch(rooted)
  assert.equal(unreachable.status, 502)
  const refused = JSON.stringify(await unreachable.json())
  assert.doesNotMatch(refused, new RegExp(`${upstreamAddress.port}|secret|127\\.0\\.0\\.1`))

  alive = false
  assert.equal((await fetch(base)).status, 404)
  // the dead door wakes the machine, and its activity retires the route's
  // origin at once: the origin is gone (its sockets destroyed) or, asked
  // in the same instant, answers route_gone — never a page
  const origin = await fetch(rooted).then((response) => response.status, () => "gone")
  assert.ok(origin === 404 || origin === "gone", `a dead route's origin answered ${origin}`)

  // THE DEAD DOOR: the refusal at the machine door is spoken once per
  // process into the record — a page baked with this door would otherwise
  // poll an empty answer that only the operator sees
  const settle = async (): Promise<void> => {
    for (let at = 0; at < 200 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const spoken = (): number => {
    let cursor = world.registers.head
    let count = 0
    for (let at = 0; at < 16; at += 1) {
      const block = world.read(cursor)
      if (block === undefined) break
      const lead = block.content[0]
      if (block.body.kind === "input" && lead?.kind === "json" && (lead.value as { event?: unknown }).event === "route_gone") count += 1
      const parent = block.parents[0]
      if (parent === undefined) break
      cursor = parent
    }
    return count
  }
  await settle()
  assert.equal(spoken(), 1)
  assert.equal((await fetch(`${base}api/stats`)).status, 404)
  await settle()
  assert.equal(spoken(), 1)
})

const json = async (response: Response): Promise<unknown> => {
  const body = await response.json() as unknown
  assert.equal(response.ok, true, JSON.stringify(body))
  return body
}

test("Server renders the committed input and output from the same lineage", async (t) => {
  const model = new GatedModel()
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "server-one", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  machine.start(fixture.export())
  const world = new World(machine, {})
  const server = new BerryServer({ world })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`

  const sight = await json(await fetch(`${base}/compile`)) as SightPage
  assert.equal(sight.system.address, machine.context().system.address.value)
  assert.deepEqual(sight.system.content, [{ kind: "text", text: machine.context().system.text }])
  assert.match(sight.system.content[0]?.kind === "text" ? sight.system.content[0].text : "", /system/)

  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/events`)
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve)
    socket.once("error", reject)
  })
  t.after(() => socket.close())
  const moved = new Promise<Notification>((resolve) => socket.once("message", (data) => resolve(JSON.parse(String(data)) as Notification)))

  const jsonUpload = await json(await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })) as { descriptor: string; mediaType: string; size: number }
  assert.deepEqual({ mediaType: jsonUpload.mediaType, size: jsonUpload.size }, { mediaType: "application/json", size: 2 })
  const emptyUpload = await json(await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "text/plain" }, body: new Uint8Array() })) as { descriptor: string; size: number }
  assert.equal(emptyUpload.size, 0)
  assert.equal((await fetch(`${base}/blob?descriptor=${encodeURIComponent(emptyUpload.descriptor)}`)).status, 200)

  const upload = await json(await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array([1, 2, 3, 4]) })) as { descriptor: string }
  const note = memory.append(BlockDraft.data([{ kind: "text", text: "inside" }], "world"))
  const directory = new Tree([{ label: "note.txt", address: note }]).write(memory)
  const receipt = await json(await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "same input", attachments: [{ block: upload.descriptor }, { block: directory.value, name: "workspace" }] }) })) as { address: string }
  const notification = await moved
  assert.deepEqual(notification, { kind: "memory", head: receipt.address })
  await model.entered
  const activeSight = await json(await fetch(`${base}/compile`)) as SightPage
  assert.equal(typeof activeSight.messages[0]?.address, "string")
  assert.doesNotMatch(JSON.stringify(activeSight.messages[0]?.content), /\[#/)
  const pendingResponse = await fetch(`${base}/trace`)
  const pending = await json(pendingResponse) as TracePage
  assert.equal(pendingResponse.headers.get("cache-control"), "no-store")
  assert.equal(pending.machineId, "server-one")
  assert.notEqual(pending.machineId, machine.registers.tag.value)
  assert.equal(pending.state.bindings["system.md"], fixture.system.value)
  assert.equal(pending.names[fixture.system.value], "system.md")
  assert.equal(pending.tip, receipt.address)
  assert.equal(pending.busy, true)
  const input = pending.trace.find((block) => block.id === receipt.address)
  assert.deepEqual(input?.body.kind === "input" ? input.body.content : undefined, [{ kind: "json", value: { attachments: { [directory.value]: "workspace" } } }, { kind: "text", text: "same input" }, { kind: "block", block: upload.descriptor }, { kind: "block", block: directory.value }])
  assert.deepEqual(new Set(pending.descriptors.map((held) => held.id)), new Set([upload.descriptor, directory.value]))
  const treeDescriptor = pending.descriptors.find((held) => held.id === directory.value)
  assert.deepEqual(treeDescriptor?.body.kind === "data" ? treeDescriptor.body.content : undefined, [
    { kind: "json", value: { tree: ["note.txt"] } },
    { kind: "block", block: note.value },
  ])

  const settledNotifications = new Promise<readonly Notification[]>((resolve) => {
    const notifications: Notification[] = []
    const receive = (data: WebSocket.RawData): void => {
      notifications.push(JSON.parse(String(data)) as Notification)
      if (notifications.length === 2) {
        socket.off("message", receive)
        resolve(notifications)
      }
    }
    socket.on("message", receive)
  })
  model.release("same output")
  assert.deepEqual((await settledNotifications).map((event) => event.kind), ["memory", "activity"])
  let settled = pending
  for (let at = 0; at < 100 && settled.busy; at += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    settled = await json(await fetch(`${base}/trace`)) as TracePage
  }
  assert.equal(settled.busy, false)
  const output = [...settled.trace].reverse().find((block) => block.body.kind === "output")
  assert.deepEqual(output?.body.kind === "output" ? output.body.items : undefined, [{ kind: "text", text: "same output" }])

  const ranged = await fetch(`${base}/blob?descriptor=${encodeURIComponent(upload.descriptor)}`, { headers: { range: "bytes=1-2" } })
  assert.equal(ranged.status, 206)
  assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [2, 3])

  const selected = await json(await fetch(`${base}/memory?address=${encodeURIComponent(settled.tip ?? "")}`)) as WireMemoryEntry
  assert.equal(selected.kind, "block")
  assert.equal(selected.kind === "block" ? selected.block.id : undefined, settled.tip)
  const descriptor = await json(await fetch(`${base}/memory?address=${encodeURIComponent(upload.descriptor)}`)) as WireMemoryEntry
  assert.equal(descriptor.kind, "block")
  const blob = descriptor.kind === "block" && descriptor.block.body.kind === "bytes" ? descriptor.block.body.chunks[0]?.leaf : undefined
  assert.ok(blob !== undefined)
  const selectedBlob = await json(await fetch(`${base}/memory?address=${encodeURIComponent(blob)}`)) as WireMemoryEntry
  assert.deepEqual(selectedBlob, { kind: "blob", address: blob, size: 4 })

  // a quote travels with the text it quotes, filled by the server, and its whole length
  const quoted = Payload.fromBytes(memory, new TextEncoder().encode("quoted words"), "text/plain", "world").descriptor
  const quoting = memory.append(BlockDraft.data([{ kind: "quote", block: quoted, offset: 7 }], "world"))
  const wired = await json(await fetch(`${base}/memory?address=${encodeURIComponent(quoting.value)}`)) as WireMemoryEntry
  assert.deepEqual(wired.kind === "block" ? wired.block.body : undefined, { kind: "data", content: [{ kind: "quote", block: quoted.value, offset: 7, text: "words", length: 5 }] })

  const bundle = await fetch(`${base}/bundle?root=${encodeURIComponent(settled.tip ?? "")}`)
  assert.equal(bundle.ok, true)
  assert.equal(bundle.headers.get("content-type"), BUNDLE_TYPE)
  assert.ok((await bundle.arrayBuffer()).byteLength > 0)

  // THE SPINE DOOR: the primary lineage as compact rows, newest first,
  // pageable along parents[0]; every row carries a derived summary.
  const spine = await json(await fetch(`${base}/lineage`)) as LineagePage
  assert.equal(spine.rows[0]?.address, settled.tip)
  assert.ok(spine.rows.length >= 3)
  assert.ok(spine.rows.every((row) => row.summary.length > 0))
  assert.ok(spine.rows.some((row) => row.kind === "output"))
  assert.equal(spine.rows.some((row) => row.declaration === true), true)
  const first = await json(await fetch(`${base}/lineage?count=1`)) as LineagePage
  assert.equal(first.rows.length, 1)
  assert.ok(first.next !== undefined)
  const second = await json(await fetch(`${base}/lineage?from=${encodeURIComponent(first.next ?? "")}&count=1`)) as LineagePage
  assert.equal(second.rows[0]?.address, first.next)
  const unknown = await fetch(`${base}/lineage?from=sha256:${"f".repeat(64)}`)
  assert.equal(unknown.status, 404)
})

test("trace projects every live fork head before the common join", { timeout: 2_000 }, async (t) => {
  const model = new LiveForkModel()
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  const machine = new Machine({ machineId: "server-fork", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export())
  const world = new World(machine, {})
  const server = new BerryServer({ world })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`

  world.send([{ kind: "text", text: "fork now" }])
  await model.entered
  const initial = await json(await fetch(`${base}/trace`)) as TracePage
  assert.equal(initial.busy, true)
  assert.equal(initial.frames[0]?.state, "current") // the top never suspends under the uniform form
  assert.equal(initial.frames.filter((frame) => frame.frame !== undefined && frame.state === "current").length, 2)
  const frameEntries = initial.trace.filter((block) => block.provenance === "processor" && block.body.kind === "output" && JSON.stringify(block.body.items).includes('"fork"'))
  assert.equal(frameEntries.length, 2)

  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/events`)
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve)
    socket.once("error", reject)
  })
  t.after(() => socket.close())
  const advanced = new Promise<Notification>((resolve) => {
    const receive = (data: WebSocket.RawData): void => {
      const notification = JSON.parse(String(data)) as Notification
      if (notification.kind !== "activity") return
      socket.off("message", receive)
      resolve(notification)
    }
    socket.on("message", receive)
  })
  model.release("first")
  assert.deepEqual(await advanced, { kind: "activity" })

  let partial = initial
  for (let at = 0; at < 100 && !JSON.stringify(partial.trace).includes("first answer"); at += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    partial = await json(await fetch(`${base}/trace`)) as TracePage
  }
  assert.match(JSON.stringify(partial.trace), /first answer/)
  assert.doesNotMatch(JSON.stringify(partial.trace), /second answer/)
  const firstEntry = frameEntries.find((block) => JSON.stringify(block.body).includes('"fork":0'))
  const secondEntry = frameEntries.find((block) => JSON.stringify(block.body).includes('"fork":1'))
  assert.ok(firstEntry !== undefined && secondEntry !== undefined)
  assert.equal(partial.frames.find((frame) => frame.frame === firstEntry.id)?.state, "returned")
  assert.equal(partial.frames.find((frame) => frame.frame === secondEntry.id)?.state, "current")
  // The receipts answered both slots at fork time. The finished branch's
  // unpaired RETURN carries its child head; no sibling holds it back.
  assert.equal(partial.trace.filter((block) => block.body.kind === "result").length, 3)
  assert.equal(partial.trace.some((block) => block.body.kind === "result" && block.body.call === undefined), true)

  model.release("second")
  let settled = partial
  for (let at = 0; at < 100 && settled.busy; at += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    settled = await json(await fetch(`${base}/trace`)) as TracePage
  }
  assert.equal(settled.busy, false)
  assert.match(JSON.stringify(settled.trace), /first answer/)
  assert.match(JSON.stringify(settled.trace), /second answer/)
  assert.equal(settled.frames.find((frame) => frame.frame === firstEntry.id)?.state, "returned")
  assert.equal(settled.frames.find((frame) => frame.frame === secondEntry.id)?.state, "returned")
})

test("POST /interrupt drains the run and exposes idle immediately", { timeout: 1_000 }, async (t) => {
  const model = new GatedModel()
  const memory = volatileMemory()
  const lines = new Lines()
  const log = new Logger("berry", new LogConfig("info"), lines)
  const machine = new Machine({ machineId: "server-two", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead(), log: log.channel("machine") })
  machine.start()
  const world = new World(machine, { log: log.channel("world") })
  const server = new BerryServer({ world, logger: log.channel("server") })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`

  const sent = await json(await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "wait" }) })) as { address: string }
  await model.entered
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/events`)
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve)
    socket.once("error", reject)
  })
  t.after(() => socket.close())
  const invalidated = new Promise<Notification>((resolve) => socket.once("message", (data) => resolve(JSON.parse(String(data)) as Notification)))
  const response = await fetch(`${base}/interrupt`, { method: "POST", body: "{}" })
  const interrupted = await json(response) as TracePage
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.equal(interrupted.busy, false)
  assert.equal(interrupted.tip, sent.address)
  assert.match(lines.values.join("\n"), /info server interrupt_received/)
  assert.match(lines.values.join("\n"), /info world interrupt_requested .*"active":true/)
  assert.match(lines.values.join("\n"), /info world interrupt_signalled/)
  assert.match(lines.values.join("\n"), /info machine cycle_interrupted .*"run":1/)
  assert.match(lines.values.join("\n"), /info world interrupt_drained/)
  assert.match(lines.values.join("\n"), /info server interrupt_answered .*"busy":false.*"accepted":true/)
  assert.deepEqual(await invalidated, { kind: "activity" })
  const page = await json(await fetch(`${base}/trace`)) as TracePage
  assert.equal(page.busy, false)
  assert.equal(page.tip, sent.address)

  model.release("late")
  await new Promise((resolve) => setTimeout(resolve, 0))
  const after = await json(await fetch(`${base}/trace`)) as TracePage
  assert.equal(after.tip, sent.address)
  assert.equal(after.trace.some((block) => block.body.kind === "output"), false)

  const repeated = await json(await fetch(`${base}/interrupt`, { method: "POST", body: "{}" })) as TracePage
  assert.equal(repeated.busy, false)
  assert.equal(repeated.tip, sent.address)
})

test("the frame stack excludes a refused call because syntax alone is not a closed context", async (t) => {
  const memory = volatileMemory()
  const model = new ScriptedModel([ScriptedModel.call("call", { system: "#aaaaaaaaaaaa", base: "head", argument: "work" })])
  const machine = new Machine({ machineId: "server-three", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  await machine.run(1)
  const world = new World(machine, {})
  const server = new BerryServer({ world })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)

  const trace = await json(await fetch(`http://127.0.0.1:${address.port}/trace`)) as TracePage

  assert.equal(trace.frames.length, 1)
  assert.equal(trace.frames[0]?.state, "current")
  assert.equal(trace.frames[0]?.frame, undefined)
  assert.match(JSON.stringify(trace.trace), /address_not_found/)
})

test("POST /model moves the machine onto a catalog entry and answers with the page", async (t) => {
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "select", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), modelName: "scripted", tools: new Tools([]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const world = new World(machine, {})
  const names = ["scripted", "other"]
  const server = new BerryServer({
    world,
    models: { names, select: (name) => void world.select({ modelName: name, model: new ScriptedModel([]), limits: MACHINE_LIMITS }) },
  })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`
  const before = await json(await fetch(`${base}/trace`)) as TracePage
  assert.deepEqual(before.models, names)
  assert.equal(before.model, "scripted")

  const unknown = await fetch(`${base}/model`, { method: "POST", body: JSON.stringify({ name: "nowhere" }) })
  assert.equal(unknown.status, 404)
  const invalid = await fetch(`${base}/model`, { method: "POST", body: "{}" })
  assert.equal(invalid.status, 400)

  const response = await fetch(`${base}/model`, { method: "POST", body: JSON.stringify({ name: "other" }) })
  assert.equal(response.status, 200)
  const selected = await json(response) as TracePage
  assert.equal(selected.model, "other")
  // the page is the post-selection truth: the head IS the fresh declaration
  assert.notEqual(selected.state.config.tag, before.state.config.tag)
  assert.equal(selected.tip, selected.state.config.tag)
})

test("POST /install binds a standing Tree under a label in the seed and answers with the reseeded page; a taken label and a fixed namespace refuse", async (t) => {
  const seedDirectory = mkdtempSync(join(tmpdir(), "berry-seed-"))
  t.after(() => rmSync(seedDirectory, { recursive: true }))
  writeFileSync(join(seedDirectory, "system.md"), "system\n")
  const seedFiles = new FileSystem({ root: seedDirectory, mediaType: mediaTypeOf })
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const machine = new Machine({ machineId: "install", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start(seedBundle(seedFiles))
  const world = new World(machine, {})
  // the composition's act, spelled inline: files into the seed, then the reseed
  const install = (label: string, tree: Address): void => {
    const node = graph.write(tree)
    if (node.kind !== "tree") throw new Error("install binds one Tree")
    seedFiles.write(label, node)
    world.reseed(seedBundle(seedFiles))
  }
  const server = new BerryServer({ world, namespace: { install } })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`
  const before = await json(await fetch(`${base}/trace`)) as TracePage
  assert.equal(before.install, true)

  // a package Tree admitted into memory, as read_directory would admit it
  const skill = Payload.fromBytes(memory, new TextEncoder().encode("# brainstorming\n"), "text/markdown", "world").descriptor
  const tree = new Tree([{ label: "SKILL.md", address: skill }]).write(memory)

  const invalid = await fetch(`${base}/install`, { method: "POST", body: JSON.stringify({ label: "a/b", tree: tree.value }) })
  assert.equal(invalid.status, 400)
  const unknown = await fetch(`${base}/install`, { method: "POST", body: JSON.stringify({ label: "brainstorming", tree: `sha256:${"f".repeat(64)}` }) })
  assert.equal(unknown.status, 404)
  const notTree = await fetch(`${base}/install`, { method: "POST", body: JSON.stringify({ label: "brainstorming", tree: skill.value }) })
  assert.equal(notTree.status, 404)

  const response = await fetch(`${base}/install`, { method: "POST", body: JSON.stringify({ label: "brainstorming", tree: tree.value }) })
  assert.equal(response.status, 200)
  const installed = await json(response) as TracePage
  // the page is the post-reseed truth: the head IS the fresh declaration, and the label stands in the namespace
  assert.notEqual(installed.state.config.tag, before.state.config.tag)
  assert.equal(installed.tip, installed.state.config.tag)
  assert.equal(typeof installed.state.bindings["brainstorming"], "string")
  assert.equal(readFileSync(join(seedDirectory, "brainstorming", "SKILL.md"), "utf8"), "# brainstorming\n")

  const taken = await fetch(`${base}/install`, { method: "POST", body: JSON.stringify({ label: "brainstorming", tree: tree.value }) })
  assert.equal(taken.status, 409)
  assert.match(await taken.text(), /install_refused/)

  const fixed = new BerryServer({ world })
  await fixed.listen(0)
  t.after(() => fixed.close())
  const fixedAddress = fixed.address()
  assert.ok(fixedAddress !== undefined)
  const refused = await fetch(`http://127.0.0.1:${fixedAddress.port}/install`, { method: "POST", body: JSON.stringify({ label: "x", tree: tree.value }) })
  assert.equal(refused.status, 409)
  assert.equal((await json(await fetch(`http://127.0.0.1:${fixedAddress.port}/trace`)) as TracePage).install, false)
})

test("POST /model refuses on a server assembled without a catalog", async (t) => {
  const machine = new Machine({ machineId: "fixed", limits: MACHINE_LIMITS, memory: volatileMemory(), model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const server = new BerryServer({ world: new World(machine, {}) })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const response = await fetch(`http://127.0.0.1:${address.port}/model`, { method: "POST", body: JSON.stringify({ name: "other" }) })
  assert.equal(response.status, 409)
  assert.deepEqual((await json(await fetch(`http://127.0.0.1:${address.port}/trace`)) as TracePage).models, [])
})
