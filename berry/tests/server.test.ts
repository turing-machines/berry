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
import type { BlobReceipt, Notification, SightPage, TracePage, WireBlock, WireDraft } from "../server/wire.ts"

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
  const image = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "the boot image" }] }, "world")) // the rig's boot disk: one block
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

test("a payload streams onto the leaf store and its descriptor onto the tape (POST /blob); GET /blob serves it whole and by Range; an input names it and the page carries the descriptor", async () => {
  const { port, server } = rig(() => ({ stop: "halt", content: [{ kind: "text", text: "seen" }] }))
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
