import assert from "node:assert/strict"
import { test } from "node:test"
import WebSocket from "ws"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import type { Completion } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import { Tree } from "../memory/tree.ts"
import { LogConfig, Logger, type LogSink } from "../infra/log.ts"
import type { Model } from "../model/model.ts"
import type { Context } from "../processor/compile.ts"
import { BerryServer } from "../server/server.ts"
import { BUNDLE_TYPE, type LineagePage, type Notification, type SightPage, type TracePage, type WireMemoryEntry } from "../server/wire.ts"
import { World } from "../world/port.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

const MACHINE_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

class GatedModel implements Model {
  readonly entered: Promise<void>
  #enter: (() => void) | undefined
  #release: ((completion: Completion) => void) | undefined

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  complete(_context: Context): Promise<Completion> {
    this.#enter?.()
    return new Promise((resolve) => { this.#release = resolve })
  }

  release(text: string): void {
    this.#release?.({ stop: "halt", content: [{ kind: "text", text }] })
  }
}

class LiveForkModel implements Model {
  readonly entered: Promise<void>
  readonly #releases = new Map<string, (completion: Completion) => void>()
  #enter: (() => void) | undefined
  #rootPasses = 0

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  complete(context: Context): Promise<Completion> {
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
  assert.deepEqual(output?.body.kind === "output" ? output.body.completion.content : undefined, [{ kind: "text", text: "same output" }])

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
  const forkFrames = initial.trace.filter((block) => block.provenance === "processor" && block.body.kind === "output" && JSON.stringify(block.body.completion.content).includes('"fork"'))
  assert.equal(forkFrames.length, 2)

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
  const firstFrame = forkFrames.find((block) => JSON.stringify(block.body).includes('"at":0'))
  const secondFrame = forkFrames.find((block) => JSON.stringify(block.body).includes('"at":1'))
  assert.ok(firstFrame !== undefined && secondFrame !== undefined)
  assert.equal(partial.frames.find((frame) => frame.frame === firstFrame.id)?.state, "returned")
  assert.equal(partial.frames.find((frame) => frame.frame === secondFrame.id)?.state, "current")
  // the landing already stands: the returned branch answered its slot the
  // moment it finished — no sibling holds it back; the branch's own
  // frame-return stays off the page (nothing references it)
  assert.equal(partial.trace.filter((block) => block.body.kind === "result").length, 1)
  assert.equal(partial.trace.some((block) => block.body.kind === "result" && block.body.call === firstFrame.id), false)

  model.release("second")
  let settled = partial
  for (let at = 0; at < 100 && settled.busy; at += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    settled = await json(await fetch(`${base}/trace`)) as TracePage
  }
  assert.equal(settled.busy, false)
  assert.match(JSON.stringify(settled.trace), /first answer/)
  assert.match(JSON.stringify(settled.trace), /second answer/)
  assert.equal(settled.frames.find((frame) => frame.frame === firstFrame.id)?.state, "returned")
  assert.equal(settled.frames.find((frame) => frame.frame === secondFrame.id)?.state, "returned")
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
