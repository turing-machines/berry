import { test } from "node:test"
import assert from "node:assert/strict"
import type { AddressInfo } from "node:net"
import WebSocket from "ws"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { WatchableTape } from "../server/watch.ts"
import { serve } from "../server/server.ts"
import type { Block, Draft } from "../tape/block.ts"
import type { HeadsPage, Notice, TracePage, WireBlock, WireDraft, WireFault } from "../server/wire.ts"

// the compile-time drift witnesses: the record IS the wire view — every
// Block is assignable to a WireBlock and every Draft to a WireDraft; a
// shape change on either side breaks here
const _wireHoldsTheRecord: WireBlock = null as unknown as Block
void _wireHoldsTheRecord
const _wireHoldsTheDraft: WireDraft = null as unknown as Draft
void _wireHoldsTheDraft

/**
 * Door conformance (§8): plain JSON in one fault envelope, notices that
 * carry no data, an origin wall, and a door that never steps the machine
 * itself — the kick settles, the tape notifies.
 */

const rig = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new WatchableTape(new MemoryTape())
  const machine = new Machine(tape, new ScriptedModel(reel))
  const port = new Port(machine)
  const server = serve({ machine, port, tape, model: "scripted" })
  return new Promise<{ base: string; close: () => void }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const at = server.address() as AddressInfo
      resolve({ base: `http://127.0.0.1:${at.port}`, close: () => server.close() })
    })
  })
}

const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
  const deadline = Date.now() + 5000
  for (;;) {
    const held = await read()
    if (held !== undefined) return held
    if (Date.now() > deadline) throw new Error("witness deadline: the condition never held")
    await new Promise((tick) => setTimeout(tick, 25))
  }
}

test("the door boots, settles and serves the trace — the record is the wire view", async () => {
  const { base, close } = await rig([say("hello there")])
  try {
    const booted = await fetch(`${base}/boot`, { method: "POST", body: JSON.stringify({ head: "main", input: "hi" }) })
    assert.equal(booted.status, 201)
    const page = await until(async () => {
      const res = await fetch(`${base}/trace?head=main`)
      const held = (await res.json()) as TracePage
      return held.trace.some((block) => block.body.kind === "output") ? held : undefined
    })
    assert.equal(page.status, "open")
    assert.deepEqual(
      page.trace.map((block) => block.body.kind),
      ["boot", "input", "output"],
    )
    assert.deepEqual(page.state, { bindings: {}, config: {} }) // the fold's view rides the page
    const heads = (await (await fetch(`${base}/heads`)).json()) as HeadsPage
    assert.equal(heads.model, "scripted")
    assert.deepEqual(
      heads.heads.map((held) => [held.name, held.status, held.debt]),
      [["main", "open", false]],
    )
  } finally {
    close()
  }
})

test("faults wear the one envelope and teach — unknown head, closed head, unknown route, second boot", async () => {
  const { base, close } = await rig([say("one")])
  try {
    const unknown = (await (await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ head: "ghost", text: "x" }) })).json()) as WireFault
    assert.equal(unknown.fault.code, "head_unknown")
    assert.match(String(unknown.fault.hint), /boot/)
    await fetch(`${base}/boot`, { method: "POST", body: JSON.stringify({ head: "main", input: "hi" }) })
    const taken = await fetch(`${base}/boot`, { method: "POST", body: JSON.stringify({ head: "main" }) })
    assert.equal(taken.status, 409)
    assert.match(String(((await taken.json()) as WireFault).fault.hint), /restart does not exist/)
    await until(async () => {
      const page = (await (await fetch(`${base}/trace?head=main`)).json()) as TracePage
      return page.trace.some((block) => block.body.kind === "output") ? page : undefined
    })
    await fetch(`${base}/close`, { method: "POST", body: JSON.stringify({ head: "main" }) })
    const closed = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ head: "main", text: "more" }) })
    assert.equal(closed.status, 409)
    assert.equal(((await closed.json()) as WireFault).fault.code, "head_closed")
    const lost = (await (await fetch(`${base}/nowhere`)).json()) as WireFault
    assert.equal(lost.fault.code, "route_unknown")
    assert.match(String(lost.fault.hint), /GET \/heads/)
  } finally {
    close()
  }
})

test("the tape notifies the wire — every landed block names its head; notices carry no payload", async () => {
  const { base, close } = await rig([say("noted")])
  try {
    const socket = new WebSocket(`${base.replace("http", "ws")}/events`)
    const notices: Notice[] = []
    socket.on("message", (data: Buffer) => notices.push(JSON.parse(data.toString()) as Notice))
    await new Promise((open) => socket.once("open", open))
    await fetch(`${base}/boot`, { method: "POST", body: JSON.stringify({ head: "main", input: "hi" }) })
    await until(async () =>
      notices.filter((held) => held.kind === "tape").length >= 3 ? notices : undefined,
    )
    const tapes = notices.filter((held): held is Notice & { kind: "tape" } => held.kind === "tape")
    assert.ok(tapes.every((held) => held.head === "main" && typeof held.tip === "string"))
    assert.ok(tapes.every((held) => !("block" in held) && !("text" in held))) // re-read, not duplication
    socket.close()
  } finally {
    close()
  }
})

test("the origin wall — a foreign Origin is refused, loopback and the originless native client pass", async () => {
  const { base, close } = await rig([])
  try {
    const foreign = await fetch(`${base}/heads`, { headers: { origin: "https://evil.example" } })
    assert.equal(foreign.status, 403)
    assert.equal(((await foreign.json()) as WireFault).fault.code, "origin_forbidden")
    assert.equal((await fetch(`${base}/heads`, { headers: { origin: "http://localhost:8081" } })).status, 200)
    assert.equal((await fetch(`${base}/heads`, { headers: { origin: "berry://app" } })).status, 200) // the desktop shell
    assert.equal((await fetch(`${base}/heads`)).status, 200)
  } finally {
    close()
  }
})

test("a deduplicated append notifies nobody — identical content is not a new write", () => {
  const tape = new WatchableTape(new MemoryTape())
  let seen = 0
  tape.watch(() => (seen += 1))
  const bytes = new TextEncoder().encode('{"same":true}')
  tape.append(bytes)
  tape.append(bytes)
  assert.equal(seen, 1)
})

test("the trap cycle crosses the door whole — a scripted trap lands its pair and the head goes quiet", async () => {
  const { base, close } = await rig([trap("load", { name: "notes" }), say("done")])
  try {
    await fetch(`${base}/boot`, { method: "POST", body: JSON.stringify({ head: "main", input: "go" }) })
    const page = await until(async () => {
      const held = (await (await fetch(`${base}/trace?head=main`)).json()) as TracePage
      const kinds = held.trace.map((block) => block.body.kind)
      return kinds.filter((kind) => kind === "output").length === 2 ? held : undefined
    })
    assert.deepEqual(
      page.trace.map((block) => block.body.kind),
      ["boot", "input", "output", "result", "output"],
    )
    const heads = (await (await fetch(`${base}/heads`)).json()) as HeadsPage
    assert.equal(heads.heads[0]?.debt, false)
  } finally {
    close()
  }
})
