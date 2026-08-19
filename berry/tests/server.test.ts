import { test } from "node:test"
import assert from "node:assert/strict"
import type { AddressInfo } from "node:net"
import WebSocket from "ws"
import { MemoryBytes, MemoryTape } from "../adapters/memory-storage.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { WatchableTape } from "../server/watch.ts"
import { serve } from "../server/server.ts"
import type { Block, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import { mintHash } from "../tape/hash.ts"
import type { BlobReceipt, Notice, TracePage, WireBlock, WireDraft, WireFault } from "../server/wire.ts"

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
  const bytes = new MemoryBytes()
  const server = serve({ machine, port, tape, bytes, model: "scripted" })
  return new Promise<{ base: string; close: () => void; tape: WatchableTape; machine: Machine; port: Port; bytes: MemoryBytes }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const at = server.address() as AddressInfo
      resolve({ base: `http://127.0.0.1:${at.port}`, close: () => server.close(), tape, machine, port, bytes })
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

test("the blob door — the plane writes first, the descriptor lands after, and the payload reads back byte-exact", async () => {
  const { base, close, machine, bytes } = await rig([])
  try {
    const payload = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
    const posted = await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "image/png" }, body: payload })
    assert.equal(posted.status, 201)
    const receipt = (await posted.json()) as BlobReceipt
    assert.match(receipt.descriptor, /^sha256:/)
    assert.match(receipt.blob, /^sha256:/)
    assert.equal(receipt.size, payload.length)
    // the plane holds the payload; the tape holds the descriptor — both stand
    assert.ok(bytes.has(receipt.blob as never))
    const record = machine.read(receipt.descriptor as never)
    assert.ok(record !== undefined && record.body.kind === "bytes" && record.body.mediaType === "image/png")
    // served back byte-exact by its descriptor: an address is a checksum, so forever cacheable
    const served = await fetch(`${base}/blob?descriptor=${encodeURIComponent(receipt.descriptor)}`)
    assert.equal(served.status, 200)
    assert.equal(served.headers.get("content-type"), "image/png")
    assert.match(String(served.headers.get("cache-control")), /immutable/)
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), payload)
    // landing twice is one descriptor
    const again = (await (
      await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "image/png" }, body: payload })
    ).json()) as BlobReceipt
    assert.equal(again.descriptor, receipt.descriptor)
    // the unknown teaches in the one envelope
    const lost = await fetch(`${base}/blob?descriptor=sha256:${"9".repeat(64)}`)
    assert.equal(lost.status, 404)
    assert.equal(((await lost.json()) as WireFault).fault.code, "blob_unknown")
  } finally {
    close()
  }
})

test("an input carries the image — /send references the descriptor and the exposure law makes it a parent", async () => {
  const { base, close } = await rig([say("seen")])
  try {
    const payload = new Uint8Array([1, 2, 3, 4])
    const receipt = (await (
      await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: payload })
    ).json()) as BlobReceipt
    const sent = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "look at this", block: receipt.descriptor }) })
    assert.equal(sent.status, 202)
    const page = await until(async () => {
      const held = (await (await fetch(`${base}/trace`)).json()) as TracePage
      return held.trace.some((block) => block.body.kind === "output") ? held : undefined
    })
    const input = page.trace.find((block) => block.body.kind === "input")
    assert.ok(input !== undefined && input.body.kind === "input")
    assert.ok(input.body.content.some((part) => part.kind === "block" && part.block === receipt.descriptor))
    assert.ok(input.parents.includes(receipt.descriptor)) // the exposure law laid the edge
    // a dangling block refuses with the mending act
    const dangling = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ block: `sha256:${"7".repeat(64)}` }) })
    assert.equal(dangling.status, 404)
    assert.equal(((await dangling.json()) as WireFault).fault.code, "block_unknown")
  } finally {
    close()
  }
})

test("a dead key serves a tombstone — a descriptor without its payload answers as a grave, never as garbage", async () => {
  const { base, close, port } = await rig([])
  try {
    const blob = mintHash(new Uint8Array([9, 9, 9]))
    const [descriptor] = port.land([draftOf({ kind: "bytes", blob, mediaType: "image/png", size: 3 }, "world")])
    assert.ok(descriptor !== undefined)
    const served = await fetch(`${base}/blob?descriptor=${encodeURIComponent(descriptor.id as string)}`)
    assert.equal(served.status, 410)
    assert.equal(((await served.json()) as WireFault).fault.code, "blob_shredded")
  } finally {
    close()
  }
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
