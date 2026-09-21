import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendContent, decodeContent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"
import { inputContent } from "../server/input.ts"
import { ResponsesMedia } from "../adapters/models/responses/responses-media.ts"
import { attachmentName, fileName } from "../utils/file-name.ts"
import { mediaParts } from "../server/media.ts"
import { messageAttachments } from "../clients/app/src/message-parts.ts"
import { Processor } from "../processor/processor.ts"
import type { WireConversation } from "../server/wire.ts"

test("a file's name is one plain segment; a path, a blank or a control character is not a name", () => {
  for (const name of ["report.pdf", "Holiday photo (1).jpg", "notes"]) assert.equal(fileName(name), name)
  for (const name of ["", " padded ", "..", "a/b", "a\\b", "x".repeat(256), "tab\tbed", 42]) assert.throws(() => fileName(name), name === 42 ? undefined : String(name))
})

test("attachment names survive model output and projections; named JSON files keep their exact bytes", () => {
  const memory = volatileMemory()
  const instructions = memory.append(Buffer.from("Make a document."), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [instructions])
  const processor = new Processor(memory, { resultBytes: 8192 })
  const origin = processor.origin(target, appendValue(memory, {}))
  const data = Buffer.from('{\n  "total": 42\n}\n')
  const head = processor.step(processor.state(origin), { finishReason: "stop", items: [{ kind: "data", data, mediaType: "application/json", name: "figures.json" }] })
  const context = processor.compile(head)
  const part = context.messages.flatMap(message => message.content).find(part => part.kind === "data")
  assert.ok(part?.kind === "data")
  assert.equal(part.name, "figures.json")
  assert.deepEqual(Buffer.from(part.data), data)
  const value = appendContent(memory, [{ kind: "data", address: memory.append(data, []), mediaType: "application/json", name: "figures.json" }])
  assert.equal(mediaParts(memory.get(value)!)[0]?.name, "figures.json", "secondary display projections cannot discard the name")
})

test("Documents and message tiles select the same named attachments, not unnamed file candidates or tool receipts", () => {
  const address = "a".repeat(64), unused = "b".repeat(64)
  const file = { kind: "data" as const, address, mediaType: "application/pdf" }
  const content = [{ kind: "text" as const, text: `[Market report.pdf](sha256:${address})\n\n\`[not shared](sha256:${unused})\`` }]
  assert.deepEqual(messageAttachments({ role: "assistant", content, files: [file, { ...file, address: unused }] }), [{ ...file, name: "Market report.pdf" }])
  assert.deepEqual(messageAttachments({ role: "tool", content: [file] }), [])
  assert.deepEqual(messageAttachments({ role: "user", source: "machine", content: [file] }), [], "service input edges are not user attachments")
  assert.equal(messageAttachments({ role: "assistant", content: [...content, { ...file, name: "original.pdf" }], files: [file] })[0]?.name, "original.pdf")
  assert.equal(attachmentName({ mediaType: "application/pdf" }), "Document.pdf")
  assert.equal(attachmentName({ mediaType: "image/png" }), "Image.png")
  assert.equal(attachmentName({ mediaType: "application/pdf", path: "/workspace/Revenue.pdf" }), "Revenue.pdf")
  assert.equal(attachmentName({ mediaType: "application/pdf", name: "Published report.pdf", path: "/workspace/Revenue.pdf" }), "Published report.pdf")
})

test("the record keeps the name a person gave a file, canonically, and older content without one still reads", () => {
  const memory = volatileMemory()
  const bytes = memory.append(new Uint8Array([1, 2, 3]), [])
  const named = appendContent(memory, [{ kind: "text", text: "see" }, { kind: "data", address: bytes, mediaType: "application/pdf", name: "report.pdf" }])
  assert.deepEqual(decodeContent(memory.get(named)!), [{ kind: "text", text: "see" }, { kind: "data", address: bytes, mediaType: "application/pdf", name: "report.pdf" }])
  const bare = appendContent(memory, [{ kind: "data", address: bytes, mediaType: "application/pdf" }])
  assert.notEqual(bare.toString(), named.toString(), "the name is part of the content's identity")
  assert.deepEqual(decodeContent(memory.get(bare)!), [{ kind: "data", address: bytes, mediaType: "application/pdf" }])
  assert.throws(() => appendContent(memory, [{ kind: "data", address: bytes, mediaType: "application/pdf", name: "../escape.pdf" }]), /one plain segment/)
})

test("an upload's name rides the wire into the record, the compiled context and back to the feed", async t => {
  const memory = volatileMemory()
  const instructions = memory.append(new TextEncoder().encode("You are Berry."), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [instructions])
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: async () => ({ items: [{ kind: "text" as const, text: "Got it." }], finishReason: "stop" as const }) }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 4 })
  const server = new BerryServer({ world })
  t.after(async () => { await server.close(); await world.shutdown() })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const data = Buffer.from("%PDF-1.4 fixture").toString("base64")
  const sent = await fetch(`${base}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: "Read this" }, { kind: "data", data, mediaType: "application/pdf", name: "Q3 report.pdf" }] }) })
  assert.equal(sent.status, 202)
  for (let n = 0; n < 200 && world.busy; n++) await new Promise(resolve => setTimeout(resolve, 10))
  const conversation = (await (await fetch(`${base}/conversation`)).json()) as WireConversation
  const upload = conversation.messages.find(message => message.role === "user")!
  const part = upload.content.find(part => part.kind === "data")
  assert.ok(part?.kind === "data")
  assert.equal(part.name, "Q3 report.pdf", "the feed shows the person's own file name, not a media type")
  const context = world.compile()
  const compiled = context.messages.flatMap(message => message.content).find(part => part.kind === "data")
  assert.ok(compiled?.kind === "data" && compiled.name === "Q3 report.pdf", "the model is told the file's name beside its bytes")
  const refused = await fetch(`${base}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "data", data, mediaType: "application/pdf", name: "../escape.pdf" }] }) })
  assert.equal(refused.status, 400)
  assert.throws(() => inputContent([{ kind: "data", data, mediaType: "application/pdf", name: "" }]), /one plain segment/)
})

test("the provider hears the file's name in the label; the file itself is named by its address, which the gateway meters", () => {
  const media = new ResponsesMedia({ provider: "openrouter", modalities: { input: ["text", "image"], output: ["text"] } })
  const parts = media.input([{ kind: "data", address: "a".repeat(64), data: new Uint8Array([1]), mediaType: "application/pdf", name: "Q3 report.pdf" }, { kind: "data", address: "b".repeat(64), data: new Uint8Array([1]), mediaType: "application/pdf" }])
  assert.ok(Array.isArray(parts))
  const labels = parts.filter(part => (part as { type: string }).type === "input_text").map(part => (part as { text: string }).text)
  assert.deepEqual(labels, ["Q3 report.pdf (application/pdf)", "application/pdf"])
  const files = parts.filter(part => (part as { type: string }).type === "input_file").map(part => (part as { filename: string }).filename)
  assert.deepEqual(files, [`${"a".repeat(64)}.pdf`, `${"b".repeat(64)}.pdf`])
})
