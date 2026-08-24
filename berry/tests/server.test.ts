import { test } from "node:test"
import assert from "node:assert/strict"
import type { AddressInfo } from "node:net"
import WebSocket from "ws"
import type { Block, Completion, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import type { Hash } from "../tape/hash.ts"
import { openTape } from "../tape/tape.ts"
import { WatchableTape } from "../tape/watch.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import type { Model } from "../model/model.ts"
import type { Context } from "../processor/compile.ts"
import type { RefStore } from "../processor/ref.ts"
import { createProcessor } from "../processor/processor.ts"
import { Port } from "../world/port.ts"
import { serve } from "../server/server.ts"
import type { BlobReceipt, ClosureReceipt, Notification, SightPage, TracePage, WireBlock, WireDraft } from "../server/wire.ts"
import { BUNDLE_TYPE } from "../server/wire.ts"
import { idOf } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes, descriptorOf } from "../tape/blob-store.ts"
import { bundleOf, openBundle } from "../tape/bundle.ts"
import { treeOf } from "../tape/tree.ts"

/** Test-side conveniences over the one streaming form: a stream drained to bytes, bytes offered as a stream, a bundle read back whole. */
const drained = async (chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
  const held: Uint8Array[] = []
  for await (const chunk of chunks) held.push(chunk)
  return concatBytes(held)
}
const offered = (bytes: Uint8Array): AsyncIterable<Uint8Array> =>
  (async function* () {
    yield bytes
  })()
const encodeBundle = (records: readonly Draft[], blobs?: Pick<BlobStore, "has" | "read">): Promise<Uint8Array> => drained(bundleOf(records, blobs))
const decodeBundle = async (bytes: Uint8Array): Promise<Readonly<{ records: readonly Draft[]; leaves: Readonly<{ [leaf: string]: Uint8Array }> }>> => {
  const bundle = await openBundle(offered(bytes), 1_000_000)
  const leaves: { [leaf: string]: Uint8Array } = {}
  for await (const leaf of bundle.leaves()) leaves[leaf.leaf as string] = await drained(leaf.bytes)
  return { records: bundle.records, leaves }
}


// the compile-time drift pin: the record IS the wire view — every Block is
// assignable to a WireBlock and every Draft to a WireDraft
const _wireHoldsTheRecord: WireBlock = null as unknown as Block
const _wireHoldsTheDraft: WireDraft = null as unknown as Draft
void _wireHoldsTheRecord
void _wireHoldsTheDraft

const scripted = (table: (context: Context, turn: number) => Completion): Model & { seen: Context[] } => {
  const model = { seen: [] as Context[], complete: async (context: Context): Promise<Completion> => { model.seen.push(context); return table(context, model.seen.length) } }
  return model
}
const memoryRef = (): RefStore => {
  let held: Hash | undefined
  return { read: () => held, write: (hash) => void (held = hash) }
}
const rig = (table: (context: Context, turn: number) => Completion, gate?: () => Promise<void>) => {
  const tape = new WatchableTape(openTape(new MemoryMedium(), new MemoryBlobStore()))
  const ref = memoryRef()
  const processor = createProcessor({ tape, ref, model: scripted(table), tools: [{ name: "echo", description: "answers its argument", parameters: { type: "object" } }] })
  const image = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "the boot image" }] }, "world")) // the rig's image: one block
  const port = new Port({
    processor,
    budget: 8,
    boot: { system: "sys", image },
    handlers: {
      echo: async ({ args }) => {
        await gate?.()
        return { content: [{ kind: "text", text: `echo ${JSON.stringify(args)}` }] }
      },
    },
  })
  const server = serve({ processor, port, tape, model: "scripted" })
  return { tape, port, server, processor }
}
const listen = (server: ReturnType<typeof serve>): Promise<string> =>
  new Promise((ready) => server.listen(0, "127.0.0.1", () => ready(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)).unref()) // a failed witness never holds the process
const lastUser = (context: Context): string => [...context.messages].reverse().find((m) => m.role === "user")?.blocks.map((b) => (b.type === "text" ? b.text : "")).join("") ?? ""

test("the page is a projection of the tape at the port's head: a sent word runs the machine, the trace shows input → calling output → result → halt, the tip is the head, the queue drains, a tape notification rides the socket", async () => {
  const { port, server, tape } = rig((context, turn) => (turn === 1 ? { stop: "halt", content: [{ kind: "text", text: "asking" }], call: { tool: "echo", args: { text: lastUser(context) } } } : { stop: "halt", content: [{ kind: "text", text: "done" }] }))
  const base = await listen(server)
  const socket = new WebSocket(`${base.replace("http", "ws")}/events`)
  const notified = new Promise<Notification>((got) => socket.once("message", (data) => got(JSON.parse(String(data)) as Notification)))
  await new Promise((open) => socket.once("open", open))
  const empty = (await (await fetch(`${base}/trace`)).json()) as TracePage
  assert.equal(empty.trace.length, 0)
  assert.equal(empty.tip, undefined)
  assert.equal(empty.state.config.tools?.join(" "), "load store set_base call echo")
  const sent = await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "hello" }) })
  assert.equal(sent.status, 202)
  assert.equal((await notified).kind, "tape")
  await port.whenIdle()
  const page = (await (await fetch(`${base}/trace`)).json()) as TracePage
  assert.deepEqual(page.trace.map((block) => block.body.kind), ["input", "output", "result", "output"])
  assert.equal(page.tip, port.registers.head)
  assert.equal(page.busy, false)
  assert.deepEqual(page.queue, [])
  assert.equal(page.machineId, port.registers.tag)
  const first = page.trace[0]!
  assert.ok(first.body.kind === "input" && first.body.tag === port.registers.tag)
  assert.ok(tape.read(page.tip as Hash)?.body.kind === "output")
  const sight = (await (await fetch(`${base}/compile`)).json()) as SightPage
  assert.equal(sight.messages.length, 4)
  assert.deepEqual(sight.tools, ["load", "store", "set_base", "call", "echo"])
  socket.close()
  server.close()
})

test("THE PAGE IS THE LINEAGE AND THE FRAME STACK: a closed call's child records stand on the page between the call record and its resume (each carrying its frame), and `frames` lists the top and every call — current while the child holds the machine, returned once its resume stands", async () => {
  let declaration: string | undefined
  const addressIn = (text: string): string | undefined => /\[(#[0-9a-f]{12})/.exec(text)?.[1]
  const { port, server } = rig((context, turn) => {
    if (context.system === "child") return { stop: "halt", content: [{ kind: "text", text: "child done" }] }
    if (turn === 1) return { stop: "halt", content: [{ kind: "text", text: "a declaration" }], call: { tool: "store", args: { text: "child" } } }
    if (turn === 2) {
      declaration = addressIn([...context.messages].reverse().find((m) => m.role === "tool")?.blocks.map((b) => (b.type === "tool_result" ? b.content : "")).join("") ?? "")
      return { stop: "halt", content: [{ kind: "text", text: "calling" }], call: { tool: "call", args: { system: declaration ?? "#000000000000", base: "head", input: "go" } } }
    }
    return { stop: "halt", content: [{ kind: "text", text: "back at the top" }] }
  })
  const base = await listen(server)
  await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "run it" }) })
  await port.whenIdle()
  const page = (await (await fetch(`${base}/trace`)).json()) as TracePage
  // input, the store turn and its pair, the call record, THE CHILD'S TURN (its frame = the call record), the resume, the top's last word
  assert.deepEqual(page.trace.map((block) => block.body.kind), ["input", "output", "result", "output", "output", "result", "output"])
  const call = page.trace[3]!
  const child = page.trace[4]!
  assert.ok(child.body.kind === "output" && child.body.frame === call.id && (child.body.completion.content[0] as { text: string }).text === "child done")
  assert.ok(page.trace[5]!.body.kind === "result" && (page.trace[5]!.body as { call: string }).call === call.id) // the resume pairs the call
  assert.equal((page.trace[6]!.body as { frame?: string }).frame, undefined) // the top again
  const declarationHash = page.trace[2]!.body.kind === "result" ? (page.trace[2]!.body.content.find((part) => part.kind === "block") as { block: string }).block : undefined // the store's pair names the declaration record
  assert.deepEqual(page.frames, [{ state: "current" }, { frame: call.id, system: declarationHash, state: "returned" }]) // the declaration's full address, never the operand's spelling
  server.close()
})

test("a payload streams onto the leaf store and its descriptor onto the tape (POST /blob); GET /blob serves it whole and by Range; an input names it and the page carries the descriptor", async () => {
  const { port, server, processor } = rig(() => ({ stop: "halt", content: [{ kind: "text", text: "seen" }] }))
  const base = await listen(server)
  const payload = new Uint8Array(300_000).map((_, at) => at % 251)
  const receipt = (await (await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: payload })).json()) as BlobReceipt
  assert.equal(receipt.size, payload.length)
  const whole = new Uint8Array(await (await fetch(`${base}/blob?descriptor=${receipt.descriptor}`)).arrayBuffer())
  assert.deepEqual(whole, payload)
  const ranged = await fetch(`${base}/blob?descriptor=${receipt.descriptor}`, { headers: { range: "bytes=262100-262199" } })
  assert.equal(ranged.status, 206)
  assert.deepEqual(new Uint8Array(await ranged.arrayBuffer()), payload.subarray(262100, 262200))
  await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "look", attachments: [{ block: receipt.descriptor, name: "x.bin" }] }) })
  await port.whenIdle()
  const page = (await (await fetch(`${base}/trace`)).json()) as TracePage
  assert.equal(page.descriptors[0]?.id, receipt.descriptor)
  const input = page.trace[0]!
  assert.ok(input.body.kind === "input" && input.body.content.some((part) => part.kind === "block" && part.block === receipt.descriptor))
  // THE WINDOW SHOWS NO RAW ADDRESS: the attachment's json names the payload as a KEY — the window spells it as an address
  const sight = processor.compile(port.registers)
  const shown = sight.messages.map((m) => m.blocks.map((b) => (b.type === "text" ? b.text : "")).join("")).join("\n")
  assert.ok(!shown.includes("sha256:"), shown)
  assert.match(shown, /"attachments":\{"#[0-9a-f]{12}":"x\.bin"\}/)
  assert.equal((await fetch(`${base}/interrupt`, { method: "POST" })).status, 409)
  const missing = await fetch(`${base}/nowhere`)
  assert.equal(missing.status, 404)
  server.close()
})

test("the page is live per commit, not per run: while a handler runs, the calling output is the tip, the page is busy and the card stands pending; the result and the answer follow", async () => {
  let release: () => void = () => undefined
  const held = new Promise<void>((done) => (release = done))
  const { port, server, tape } = rig((context, turn) => (turn === 1 ? { stop: "halt", content: [], call: { tool: "echo", args: { text: lastUser(context) } } } : { stop: "halt", content: [{ kind: "text", text: "done" }] }), () => held)
  const base = await listen(server)
  const calling = new Promise<Hash>((got) => tape.watch((hash) => void (tape.read(hash)?.body.kind === "output" && got(hash))))
  await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "ping" }) })
  const output = await calling
  assert.equal(port.registers.head, output) // the register file moved with the commit, the run still holds the chain
  const mid = (await (await fetch(`${base}/trace`)).json()) as TracePage
  assert.equal(mid.tip, output)
  assert.equal(mid.busy, true)
  assert.deepEqual(mid.trace.map((block) => block.body.kind), ["input", "output"])
  release()
  await port.whenIdle()
  const page = (await (await fetch(`${base}/trace`)).json()) as TracePage
  assert.deepEqual(page.trace.map((block) => block.body.kind), ["input", "output", "result", "output"])
  assert.equal(page.busy, false)
  server.close()
})

test("IMPORT = VERIFY ∘ APPEND (POST /closure): a bundle of the world's stored values commits whole — records by their own addresses, leaves by theirs, roots last — and reads back as the same closure; a junk line, a forged leaf, a trace record, a foreign author or a dangling parent refuses the whole bundle, and nothing commits", async () => {
  const { server, tape } = rig(() => ({ stop: "halt", content: [{ kind: "text", text: "quiet" }] }))
  const base = await listen(server)
  const blobs = new MemoryBlobStore()
  const payload = new Uint8Array(300).fill(3)
  const described = await descriptorOf(blobs, [payload], "image/png", "world")
  const leaf = draftOf({ kind: "data", content: [{ kind: "text", text: "# routine\nread widely." }] }, "world")
  const root = treeOf({ "ROUTINE.md": idOf(leaf), "shot.png": idOf(described) })
  const post = async (body: Uint8Array) => fetch(`${base}/closure`, { method: "POST", headers: { "content-type": BUNDLE_TYPE }, body })
  // whole: records leaves-before-roots, then the payload's leaves
  const committed = await post(await encodeBundle([leaf, described, root], blobs))
  assert.equal(committed.status, 201)
  const { committed: ids } = (await committed.json()) as ClosureReceipt
  assert.deepEqual(ids, [idOf(leaf), idOf(described), idOf(root)])
  assert.ok(tape.read(idOf(root))?.body.kind === "data")
  assert.ok(described.body.kind === "bytes" && tape.leaves.has(described.body.chunks[0]!.leaf)) // the leaf stands on the far tape
  const back = await decodeBundle(new Uint8Array(await (await fetch(`${base}/closure?root=${encodeURIComponent(idOf(root))}`)).arrayBuffer()))
  assert.deepEqual(back.records.map(idOf), [idOf(leaf), idOf(described), idOf(root)])
  assert.deepEqual(back.leaves[described.body.chunks[0]!.leaf as string], payload)
  // nothing commits through any refusal
  const codeOf = async (body: Uint8Array) => {
    const answer = await post(body)
    return { status: answer.status, ...((await answer.json()) as { fault?: { code: string; hint?: string } }) }
  }
  const fine = draftOf({ kind: "data", content: [{ kind: "text", text: "fine" }] }, "world")
  const junk = new TextEncoder().encode('{"parents":["not-an-address"],"body":{"kind":"junk"},"provenance":"world"}\n\n')
  const whole = await encodeBundle([fine])
  const torn = new Uint8Array(whole.length - 1 + junk.length)
  torn.set(whole.subarray(0, whole.length - 1), 0)
  torn.set(junk, whole.length - 1)
  const undecodable = await codeOf(torn)
  assert.equal(undecodable.fault?.code, "bundle_undecodable")
  assert.match(String(undecodable.fault?.hint), /nothing committed/)
  assert.equal(tape.has(idOf(fine)), false)
  const spaced = new TextEncoder().encode('{"parents": [],"body":{"kind":"data","content":[]},"provenance":"world"}\n\n')
  assert.equal((await codeOf(spaced)).fault?.code, "bundle_undecodable") // a stray space is not the record's canonical bytes
  const smuggled = draftOf({ kind: "input", content: [{ kind: "text", text: "smuggled" }], tag: idOf(fine) }, "world", idOf(fine))
  assert.equal((await codeOf(await encodeBundle([fine, smuggled]))).fault?.code, "closure_forbidden") // a trace record
  assert.equal(tape.has(idOf(fine)), false) // …and the fine record before it did not commit either
  assert.equal((await codeOf(await encodeBundle([draftOf({ kind: "data", content: [{ kind: "text", text: "x" }] }, "model")]))).fault?.code, "closure_forbidden") // a spoofed author
  assert.equal((await codeOf(await encodeBundle([draftOf({ kind: "data", content: [] }, "world", ("sha256:" + "7".repeat(64)) as Hash)]))).fault?.code, "closure_broken") // a dangling parent
  // a forged leaf: the bytes do not hash to the address the bundle announces
  const forging = { has: () => true, read: () => new Uint8Array(300).fill(4) }
  assert.equal((await codeOf(await encodeBundle([described], forging))).fault?.code, "bundle_undecodable")
  assert.equal(tape.has(idOf(described)) || false, true) // (it stood from the whole commit above)
  server.close()
})

test("THE INBOX: words delivered while a run holds the chain are appended by the loop before its next step — the world never writes the chain under a run; and the operator's cut ends the run with a watchdog record on the head it reached", async () => {
  let release: () => void = () => undefined
  const held = new Promise<void>((done) => (release = done))
  const { port, server, tape } = rig((context, turn) => (turn === 1 ? { stop: "halt", content: [], call: { tool: "echo", args: { text: lastUser(context) } } } : { stop: "halt", content: [{ kind: "text", text: `saw ${lastUser(context)}` }] }), () => held)
  const base = await listen(server)
  const calling = new Promise<Hash>((got) => tape.watch((hash) => void (tape.read(hash)?.body.kind === "output" && got(hash))))
  await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "first" }) })
  await calling // the handler holds the run
  await fetch(`${base}/send`, { method: "POST", body: JSON.stringify({ text: "second" }) }) // the world speaks under the run: the inbox, not the chain
  assert.equal(port.busy, true)
  release()
  await port.whenIdle()
  const page = (await (await fetch(`${base}/trace`)).json()) as TracePage
  assert.deepEqual(page.trace.map((block) => block.body.kind), ["input", "output", "result", "input", "output"]) // the second word entered after the pair, before the next step
  assert.ok(page.trace.at(-1)?.body.kind === "output" && JSON.stringify(page.trace.at(-1)?.body).includes("saw") && JSON.stringify(page.trace.at(-1)?.body).includes("second"))
  // the cut
  let cut: () => void = () => undefined
  const gated = new Promise<void>((done) => (cut = done))
  const second = rig((context, turn) => (turn === 1 ? { stop: "halt", content: [], call: { tool: "echo", args: { text: lastUser(context) } } } : { stop: "halt", content: [{ kind: "text", text: "after" }] }), () => gated)
  const base2 = await listen(second.server)
  const calling2 = new Promise<Hash>((got) => second.tape.watch((hash) => void (second.tape.read(hash)?.body.kind === "output" && got(hash))))
  await fetch(`${base2}/send`, { method: "POST", body: JSON.stringify({ text: "go" }) })
  await calling2
  assert.equal((await fetch(`${base2}/interrupt`, { method: "POST" })).status, 200)
  cut()
  await second.port.whenIdle()
  const after = (await (await fetch(`${base2}/trace`)).json()) as TracePage
  const tip = after.trace.at(-1)!
  assert.ok(tip.body.kind === "output" && tip.body.completion.stop === "watchdog") // the run ended with the watchdog record
  assert.equal(after.busy, false)
  server.close()
  second.server.close()
  void cut
})

