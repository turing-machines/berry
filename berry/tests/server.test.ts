import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import WebSocket from "ws"
import { MemoryBytes, MemoryTape } from "../adapters/memory-storage.ts"
import { Processor } from "../processor/processor.ts"
import { Port } from "../world/port.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { WatchableTape } from "../server/watch.ts"
import { serve } from "../server/server.ts"
import type { Block, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import { mintHash } from "../tape/hash.ts"
import { peerIdentity } from "../world/peer.ts"
import { DECLARED_TYPES, readTree, treeOf } from "../world/tree.ts"
import type { BlobReceipt, ClosurePage, Notice, TracePage, WireBlock, WireDraft, WireFault } from "../server/wire.ts"
import { MEDIA_TYPES } from "../server/wire.ts"

// the compile-time drift witnesses: the record IS the wire view — every
// Block is assignable to a WireBlock and every Draft to a WireDraft; a
// shape change on either side breaks here
const _wireHoldsTheRecord: WireBlock = null as unknown as Block
void _wireHoldsTheRecord
const _wireHoldsTheDraft: WireDraft = null as unknown as Draft
void _wireHoldsTheDraft

test("the NAME's declaration is one law — the tree's extension table and the wire's are byte-equal (two spellings only by force of the sealed door)", () => {
  assert.deepEqual(DECLARED_TYPES, MEDIA_TYPES)
})

/**
 * Door conformance (§8): plain JSON in one fault envelope, notices that
 * carry no data, an origin wall, and a door that never steps the machine
 * itself — the tape's own pump settles.
 */

const rig = (reel: ConstructorParameters<typeof ScriptedModel>[0], peers: readonly string[] = [], blobCap?: number, disk?: string) => {
  const tape = new WatchableTape(new MemoryTape())
  const processor = new Processor(tape, new ScriptedModel(reel))
  const port = new Port(processor)
  const bytes = new MemoryBytes()
  /** the computer's input side, captured: what /send placed and as what */
  const placed: { name: string; bytes: Uint8Array; aliases: readonly string[] }[] = []
  const server = serve({
    processor,
    port,
    tape,
    bytes,
    model: "scripted",
    line: "line-of-this-rig",
    peers,
    computer: { place: (name, held, aliases = []) => placed.push({ name, bytes: held, aliases }) },
    ...(blobCap === undefined ? {} : { blobCap }),
    ...(disk === undefined ? {} : { disk }),
  })
  return new Promise<{ base: string; close: () => void; tape: WatchableTape; processor: Processor; port: Port; bytes: MemoryBytes; placed: typeof placed }>(
    (resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const at = server.address() as AddressInfo
        resolve({ base: `http://127.0.0.1:${at.port}`, close: () => server.close(), tape, processor, port, bytes, placed })
      })
    },
  )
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
  const { base, close, processor, bytes } = await rig([])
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
    const record = processor.read(receipt.descriptor as never)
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

test("an attachment IS a workspace file from the moment it arrives — placed in uploads/ under the sender's own name", async () => {
  const { base, close, placed } = await rig([say("seen")])
  try {
    const payload = new Uint8Array([9, 8, 7])
    const receipt = (await (
      await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "video/mp4" }, body: payload })
    ).json()) as BlobReceipt
    const sent = await fetch(`${base}/send`, {
      method: "POST",
      // the name carries the sender's world, separators and all — the
      // door tames the separators and keeps the rest
      body: JSON.stringify({ text: "here", attachments: [{ block: receipt.descriptor, name: "clips/It's Friday! 😺.mp4" }] }),
    })
    assert.equal(sent.status, 202)
    assert.equal(placed.length, 1)
    // ONE folder holds the mail — the workspace root stays the
    // programs' own ground
    assert.equal(placed[0]?.name, "uploads/clips_It's Friday! 😺.mp4")
    assert.deepEqual([...(placed[0]?.bytes ?? [])], [9, 8, 7])
    // NAMES only — an address is the processor's memory, never the
    // computer's: no hex twin lands, and a nameless payload stays
    // tape-only (the gesture's files can land it under a chosen name)
    assert.deepEqual(placed[0]?.aliases, [])
    const bare = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "again", block: receipt.descriptor }) })
    assert.equal(bare.status, 202)
    assert.equal(placed.length, 1)
  } finally {
    close()
  }
})

test("the file door serves a standing file by its disk/… path — and only from inside the partition", async () => {
  // the priors' road grown into a mechanism: a live model spelled
  // ![frame](disk/workspace/frame_01.png) and the paths were true
  const disk = mkdtempSync(join(tmpdir(), "berry-file-door-"))
  const { base, close } = await rig([], [], undefined, disk)
  try {
    mkdirSync(join(disk, "workspace"), { recursive: true })
    writeFileSync(join(disk, "workspace", "frame_01.png"), new Uint8Array([1, 2, 3]))
    const served = await fetch(`${base}/file?path=${encodeURIComponent("disk/workspace/frame_01.png")}`)
    assert.equal(served.status, 200)
    // the kind reads off the name — the one extension table both worlds share
    assert.equal(served.headers.get("content-type"), "image/png")
    // the file is LIVE, so the answer never caches
    assert.equal(served.headers.get("cache-control"), "no-store")
    assert.deepEqual([...new Uint8Array(await served.arrayBuffer())], [1, 2, 3])
    // the walls: a missing file, a walk out of the partition, a foreign
    // register, and a symlink pointing out of the ring all answer 404
    for (const path of ["disk/workspace/missing.png", "disk/../server.test.ts", "elsewhere/frame_01.png", "disk"]) {
      assert.equal((await fetch(`${base}/file?path=${encodeURIComponent(path)}`)).status, 404, path)
    }
    symlinkSync(tmpdir(), join(disk, "workspace", "outside"))
    const walked = await fetch(`${base}/file?path=${encodeURIComponent("disk/workspace/outside/anything")}`)
    assert.equal(walked.status, 404)
  } finally {
    close()
    rmSync(disk, { recursive: true, force: true })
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

test("a peer speaks by key — the signed send lands an input wearing process provenance; wrong keys and torn signatures refuse", async () => {
  const keyDir = mkdtempSync(join(tmpdir(), "berry-key-"))
  const strangerDir = mkdtempSync(join(tmpdir(), "berry-stranger-"))
  let closeDoor: (() => void) | undefined
  try {
    const identity = peerIdentity(keyDir)
    const stranger = peerIdentity(strangerDir)
    const { base, close } = await rig([say("heard")], [identity.spki])
    closeDoor = close
    const body = JSON.stringify({ text: "hello from a peer machine" })
    const sent = await fetch(`${base}/send`, {
      method: "POST",
      body,
      headers: { "x-berry-peer": identity.spki, "x-berry-signature": identity.sign(Buffer.from(body)) },
    })
    assert.equal(sent.status, 202)
    const page = await until(async () => {
      const held = (await (await fetch(`${base}/trace`)).json()) as TracePage
      return held.trace.some((block) => block.body.kind === "output") ? held : undefined
    })
    const input = page.trace.find((block) => block.body.kind === "input")
    assert.ok(input !== undefined)
    assert.equal(input.provenance, "process") // an external machine spoke, and the trace says so
    // an unknown key refuses in the one envelope
    const unknown = await fetch(`${base}/send`, {
      method: "POST",
      body,
      headers: { "x-berry-peer": stranger.spki, "x-berry-signature": stranger.sign(Buffer.from(body)) },
    })
    assert.equal(unknown.status, 403)
    assert.equal(((await unknown.json()) as WireFault).fault.code, "peer_unknown")
    // a known key over different bytes refuses
    const torn = await fetch(`${base}/send`, {
      method: "POST",
      body: JSON.stringify({ text: "tampered" }),
      headers: { "x-berry-peer": identity.spki, "x-berry-signature": identity.sign(Buffer.from(body)) },
    })
    assert.equal(torn.status, 403)
    assert.equal(((await torn.json()) as WireFault).fault.code, "peer_signature_invalid")
    // identity is durable: the key file re-opens to the same public name
    assert.equal(peerIdentity(keyDir).spki, identity.spki)
  } finally {
    closeDoor?.()
    rmSync(keyDir, { recursive: true, force: true })
    rmSync(strangerDir, { recursive: true, force: true })
  }
})

test("machines federate by closure — a signed bundle lands verbatim under the same addresses; unsigned, the gate refuses it whole", async () => {
  const keyDir = mkdtempSync(join(tmpdir(), "berry-key-"))
  let closeDoor: (() => void) | undefined
  try {
    const identity = peerIdentity(keyDir)
    const { base, close } = await rig([], [identity.spki])
    closeDoor = close
    // composed on another machine: a tree and an already-federated record
    const { root, drafts } = treeOf({ "note.md": "hello from another machine" })
    const foreign = draftOf({ kind: "data", content: [{ kind: "text", text: "an already-federated record" }] }, "process")
    const body = JSON.stringify({ records: [foreign, ...drafts] })
    // unsigned, the process record refuses the bundle whole
    const refused = await fetch(`${base}/closure`, { method: "POST", body })
    assert.equal(refused.status, 400)
    assert.equal(((await refused.json()) as WireFault).fault.code, "closure_forbidden")
    // signed by a known peer, it lands verbatim — provenance and all
    const landed = await fetch(`${base}/closure`, {
      method: "POST",
      body,
      headers: { "x-berry-peer": identity.spki, "x-berry-signature": identity.sign(Buffer.from(body)) },
    })
    assert.equal(landed.status, 201)
    const { landed: ids } = (await landed.json()) as { landed: string[] }
    assert.equal(ids[ids.length - 1], root as string) // the same address there as here
    const page = (await (await fetch(`${base}/closure?root=${encodeURIComponent(root as string)}`)).json()) as ClosurePage
    const byId = new Map(page.records.map((block) => [block.id, block]))
    assert.deepEqual(readTree((hash) => byId.get(hash as string) as never, root), { "note.md": "hello from another machine" })
  } finally {
    closeDoor?.()
    rmSync(keyDir, { recursive: true, force: true })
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

test("the blob door pours both ways — a body streams in, a Range streams out, so a player can seek", async () => {
  const { base, close } = await rig([])
  try {
    const payload = "0123456789abcdef".repeat(64) // 1 KiB
    const landed = await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: payload })
    assert.equal(landed.status, 201)
    const receipt = (await landed.json()) as { descriptor: string; size: number }
    assert.equal(receipt.size, 1024)
    const range = await fetch(`${base}/blob?descriptor=${receipt.descriptor}`, { headers: { range: "bytes=4-7" } })
    assert.equal(range.status, 206)
    assert.equal(range.headers.get("content-range"), "bytes 4-7/1024")
    assert.equal(await range.text(), "4567")
    const tail = await fetch(`${base}/blob?descriptor=${receipt.descriptor}`, { headers: { range: "bytes=-4" } })
    assert.equal(tail.status, 206)
    assert.equal(await tail.text(), "cdef")
    const whole = await fetch(`${base}/blob?descriptor=${receipt.descriptor}`)
    assert.equal(whole.status, 200)
    assert.equal(whole.headers.get("accept-ranges"), "bytes")
    assert.equal((await whole.text()).length, 1024)
    const beyond = await fetch(`${base}/blob?descriptor=${receipt.descriptor}`, { headers: { range: "bytes=5000-" } })
    assert.equal(beyond.status, 416)
    assert.equal(beyond.headers.get("content-range"), "bytes */1024")
  } finally {
    close()
  }
})

test("the plane's cap teaches at 413 and the tape holds no descriptor for the refused payload", async () => {
  const { base, close, tape } = await rig([], [], 64)
  try {
    const refused = await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x".repeat(100) })
    assert.equal(refused.status, 413)
    assert.match(JSON.stringify(await refused.json()), /blob_over_cap/)
    // nothing landed: a refused payload leaves no descriptor on the tape
    for (const hash of tape.scan()) {
      assert.ok(!new TextDecoder().decode(tape.read(hash)).includes('"kind":"bytes"'))
    }
  } finally {
    close()
  }
})

test("a send carries attachments — names ride one json part, the trace page serves the referenced descriptors", async () => {
  const { base, close } = await rig([])
  try {
    const posted = await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "video/mp4" }, body: "not-really-a-video" })
    const receipt = (await posted.json()) as BlobReceipt
    const sent = await fetch(`${base}/send`, {
      method: "POST",
      body: JSON.stringify({ text: "watch this", attachments: [{ block: receipt.descriptor, name: "clip.mp4" }] }),
    })
    assert.equal(sent.status, 202)
    const page = await until(async () => {
      const held = (await (await fetch(`${base}/trace`)).json()) as TracePage
      return held.trace.some((block) => block.body.kind === "input") ? held : undefined
    })
    // the input: words, the names' json part, and the block reference
    const input = page.trace.find((block) => block.body.kind === "input")
    assert.ok(input !== undefined && input.body.kind === "input")
    const spelled = JSON.stringify(input.body.content)
    assert.match(spelled, /watch this/)
    assert.match(spelled, /clip\.mp4/)
    assert.ok(input.body.content.some((part) => part.kind === "block" && part.block === receipt.descriptor))
    // the page serves the descriptor the feed needs to draw the tile
    const described = page.descriptors.find((block) => block.id === receipt.descriptor)
    assert.ok(described !== undefined && described.body.kind === "bytes")
    assert.equal(described.body.mediaType, "video/mp4")
  } finally {
    close()
  }
})

test("the console interrupt door: an idle machine answers 409 — nothing to cut", async () => {
  const { base, close } = await rig([])
  try {
    const refused = await fetch(`${base}/interrupt`, { method: "POST" })
    assert.equal(refused.status, 409)
    const body = (await refused.json()) as { fault?: { code?: string } }
    assert.equal(body.fault?.code, "nothing_to_interrupt")
  } finally {
    close()
  }
})

