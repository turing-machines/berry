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
import type { Notice, TracePage, WireBlock, WireDraft, WireFault } from "../server/wire.ts"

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
 * itself — the tape's own pump settles.
 */

const rig = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new WatchableTape(new MemoryTape())
  const machine = new Machine(tape, new ScriptedModel(reel))
  const port = new Port(machine)
  const server = serve({ machine, port, tape, model: "scripted" })
  return new Promise<{ base: string; close: () => void; tape: WatchableTape }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const at = server.address() as AddressInfo
      resolve({ base: `http://127.0.0.1:${at.port}`, close: () => server.close(), tape })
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

test("a door write settles by the pump alone — no route kicks, the tape wakes the loop", async () => {
  const { base, close } = await rig([say("hello there")])
  try {
    const sent = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "hi" }) })
    assert.equal(sent.status, 202)
    const page = await until(async () => {
      const held = (await (await fetch(`${base}/trace`)).json()) as TracePage
      return held.trace.some((block) => block.body.kind === "output") ? held : undefined
    })
    assert.equal(page.status, "open")
    assert.equal(page.debt, false)
    assert.ok(page.state !== undefined) // the register file rides the page
    const output = page.trace.find((block) => block.body.kind === "output")
    assert.ok(output !== undefined && output.body.kind === "output")
    assert.match(JSON.stringify(output.body.completion.content), /hello there/)
  } finally {
    close()
  }
})

test("faults wear the one envelope and teach — bad send, unknown route, a closed machine refuses input", async () => {
  const { base, close } = await rig([])
  try {
    const bad = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({}) })
    assert.equal(bad.status, 400)
    assert.equal(((await bad.json()) as WireFault).fault.code, "send_invalid")

    const lost = await fetch(`${base}/nowhere`)
    assert.equal(lost.status, 404)
    assert.match(String(((await lost.json()) as WireFault).fault.hint), /GET \/trace/)

    const closed = await fetch(`${base}/close`, { method: "POST", body: "{}" })
    assert.equal(closed.status, 200)
    const again = await fetch(`${base}/close`, { method: "POST", body: "{}" })
    assert.deepEqual(await again.json(), { status: "already-closed" })
    const refused = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "more" }) })
    assert.equal(refused.status, 409)
    assert.equal(((await refused.json()) as WireFault).fault.code, "machine_closed")
  } finally {
    close()
  }
})

test("the tape notifies the wire — every landed write is a notice; notices carry no payload", async () => {
  const { base, close } = await rig([say("noticed")])
  try {
    const socket = new WebSocket(`${base.replace("http", "ws")}/events`)
    const notices: Notice[] = []
    socket.on("message", (data: Buffer) => notices.push(JSON.parse(data.toString()) as Notice))
    await new Promise((open) => socket.on("open", open))
    await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "ping" }) })
    await until(async () => (notices.filter((held) => held.kind === "tape").length >= 2 ? true : undefined))
    for (const notice of notices) {
      if (notice.kind === "tape") {
        assert.match(notice.tip, /^sha256:/)
        assert.equal(Object.keys(notice).sort().join(","), "kind,tip") // no payload rides a notice
      }
    }
    socket.close()
  } finally {
    close()
  }
})

test("the origin wall — a foreign Origin is refused, loopback and the originless native client pass", async () => {
  const { base, close } = await rig([])
  try {
    const foreign = await fetch(`${base}/trace`, { headers: { origin: "https://evil.example" } })
    assert.equal(foreign.status, 403)
    const local = await fetch(`${base}/trace`, { headers: { origin: "http://localhost:8081" } })
    assert.equal(local.status, 200)
    const native = await fetch(`${base}/trace`)
    assert.equal(native.status, 200)
  } finally {
    close()
  }
})

test("a deduplicated append notifies nobody — identical content is not a new write", () => {
  const tape = new WatchableTape(new MemoryTape())
  let woken = 0
  tape.watch(() => {
    woken += 1
  })
  const bytes = new TextEncoder().encode(JSON.stringify({ parents: [], body: { kind: "data", content: [] }, provenance: "world" }))
  tape.append(bytes)
  tape.append(bytes)
  assert.equal(woken, 1)
})

test("the trap cycle crosses the door whole — a scripted trap lands its pair and the machine goes quiet", async () => {
  const { base, close } = await rig([trap("load", { name: "notes" }), say("done")])
  try {
    await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "go" }) })
    const page = await until(async () => {
      const held = (await (await fetch(`${base}/trace`)).json()) as TracePage
      const kinds = held.trace.map((block) => block.body.kind)
      return kinds.filter((kind) => kind === "output").length === 2 ? held : undefined
    })
    assert.deepEqual(
      page.trace.map((block) => block.body.kind),
      ["input", "output", "result", "output"],
    )
    assert.equal(page.debt, false)
  } finally {
    close()
  }
})
