import { SummaryCompaction } from "../processor/compaction.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { mediaBytes, contextBytes } from "../processor/context-size.ts"
import { readEvent } from "../processor/record.ts"
import { Machine } from "../machine.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { exportBundle } from "../memory/bundle.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"

function fixture() {
  const memory = volatileMemory()
  const system = memory.append(Buffer.from("Inspect the attached document."), [])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [system])
  const processor = new Processor(memory, { resultBytes: 4096 })
  const bytes = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(850_000, 42)])
  const head = processor.input(processor.origin(root, appendValue(memory, {})), [{ kind: "data", data: bytes, mediaType: "application/pdf" }])
  const event = readEvent(memory, head)
  assert.ok(event.kind === "input" && event.content[0]?.kind === "data")
  return { processor, memory, head, bytes, root, address: event.content[0].address }
}

test("hard text admission and compaction exclude separately bounded PDF bytes", async () => {
  const f = fixture()
  let calls = 0
  const machine = new Machine({ memory: f.memory, heads: new VolatileHead(), resultBytes: 4096,
    contextBytes: 32_000, mediaBytes: 1_000_000, compactors: () => [new SummaryCompaction(f.root)],
    model: () => ({ generate: async context => {
      calls++
      assert.equal(mediaBytes(context), f.bytes.length)
      assert.ok(contextBytes(context) > 32_000)
      return ScriptedModel.say("Document received.")
    } }) })
  await machine.start(exportBundle(f.memory, f.root), appendValue(f.memory, {}))
  await machine.input([{ kind: "data", data: f.bytes, mediaType: "application/pdf" }])
  await machine.run(3)
  assert.equal(calls, 1, "binary attachment cannot trigger an unnecessary compactor or block the first model call")
})

test("one PDF graph input reaches every router model whole, native readers directly, and a vendor without files as an honest reference", async () => {
  const f = fixture()
  const catalog = ModelCatalog.fromText(`providers:
  router: {protocol: openrouter, auth_env: FIXTURE_KEY}
  vendor: {protocol: openai, auth_env: FIXTURE_KEY}
models:
  native: {provider: router, wire: native, max_output: 128, modalities: {input: [text, image, file], output: [text]}}
  direct: {provider: vendor, wire: direct, max_output: 128, modalities: {input: [text, image, file], output: [text]}}
  vision: {provider: router, wire: vision, max_output: 128, modalities: {input: [text, image], output: [text]}}
  text: {provider: router, wire: text, max_output: 128, modalities: {input: [text], output: [text]}}
  plain: {provider: vendor, wire: plain, max_output: 128, modalities: {input: [text], output: [text]}}
`)
  type Part = { type: string; filename?: string; file_data?: string }
  const requests: { input: { content?: string | Part[] }[]; plugins?: unknown }[] = []
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: { FIXTURE_KEY: "fixture" } }), maxConcurrency: 1, maxAttempts: 1, timeoutMs: 1000, maxRequestBytes: 2_000_000,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init!.body as string))
      return new Response(JSON.stringify({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }), { headers: { "content-type": "application/json" } })
    } })
  const context = f.processor.compile(f.head)
  for (const model of ["native", "direct", "vision", "text", "plain"]) await factory.create(model).generate(context)
  for (const [at, request] of requests.entries()) {
    const parts = request.input.flatMap(item => Array.isArray(item.content) ? item.content : [])
    const file = parts.find(part => part.type === "input_file")
    if (at < 4) {
      // On the router road the document always rides whole: the model's own reader or the router's free text extraction.
      assert.ok(file?.file_data, `model ${at} receives the file`)
      assert.equal(file.filename, `${f.address}.pdf`)
      assert.deepEqual(Buffer.from(file.file_data.split(",")[1]!, "base64"), f.bytes)
    } else {
      assert.equal(file, undefined)
      assert.match(JSON.stringify(parts), /does not accept native PDF/)
      assert.match(JSON.stringify(parts), new RegExp(String(f.address).slice(0, 12)))
      assert.ok(JSON.stringify(request).length < 10_000)
    }
    assert.deepEqual(request.plugins, at === 0 ? [{ id: "file-parser", pdf: { engine: "native" } }] : at === 2 || at === 3 ? [{ id: "file-parser", pdf: { engine: "pdf-text" } }] : undefined, `model ${at} plugins`)
  }
  assert.deepEqual(Buffer.from(f.memory.get(f.address)!.data()), f.bytes)
  assert.equal(mediaBytes(context), f.bytes.length)
  assert.ok(contextBytes(context) - mediaBytes(context) < 10_000)
  assert.equal(catalog.entry("vision").modalities.input.includes("file"), false)
  assert.throws(() => ModelCatalog.fromText('providers: {p: {protocol: openai, auth_env: K}}\nmodels: {m: {provider: p, wire: m, max_output: 1, pdf: yes}}'), /legacy flags/)
})

test("load restores a scrolled PDF through the same native path; byte windows remain raw inspection", async () => {
  const f = fixture()
  const head = f.processor.input(f.head, [
    { kind: "data", mediaType: "image/png", data: Uint8Array.of(1) },
    { kind: "data", mediaType: "image/png", data: Uint8Array.of(2) },
  ])
  assert.ok(!f.processor.compile(head).messages.flatMap(message => message.content).some(part => part.kind === "data" && part.mediaType === "application/pdf"))
  const load = async (args: Record<string, string | number>) => {
    const next = f.processor.step(f.processor.state(head), { items: [{ kind: "call", tool: "load", arguments: args }], finishReason: "tool" })
    const state = f.processor.state(next)
    assert.equal(state.status, "waiting")
    const invocation = state.tools[0]!
    const value = await invocation.execute(f.memory, invocation)
    return f.processor.compile(f.processor.result(next, invocation.request, invocation.slot, value))
  }
  const loaded = await load({ from: `sha256:${f.address}` })
  const file = loaded.messages.flatMap(message => message.content).find(part => part.kind === "data" && part.mediaType === "application/pdf")
  assert.ok(file?.kind === "data")
  assert.deepEqual(Buffer.from(file.data), f.bytes)
  const raw = await load({ from: `sha256:${f.address}`, start_byte: 0, end_byte: 16 })
  assert.ok(!raw.messages.flatMap(message => message.content).some(part => part.kind === "data" && part.mediaType === "application/pdf"))
  assert.ok(JSON.stringify(responsesInput(raw)).length < 50_000)
})
