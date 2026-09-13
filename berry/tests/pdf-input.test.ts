import assert from "node:assert/strict"
import test from "node:test"
import { ModelCatalog } from "../adapters/model-catalog.ts"
import { ModelFactory } from "../adapters/model-factory.ts"
import { responsesInput } from "../adapters/responses-codec.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { mediaBytes, contextBytes } from "../processor/context-size.ts"
import { readEvent } from "../processor/record.ts"

function fixture() {
  const memory = volatileMemory()
  const system = memory.append(Buffer.from("Inspect the attached document."), [])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [system])
  const processor = new Processor(memory, { resultBytes: 4096 })
  const bytes = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(850_000, 42)])
  const head = processor.input(processor.origin(root, appendValue(memory, {})), [{ kind: "data", data: bytes, mediaType: "application/pdf" }])
  const event = readEvent(memory, head)
  assert.ok(event.kind === "input" && event.content[0]?.kind === "data")
  return { processor, memory, head, bytes, address: event.content[0].address }
}

test("one PDF graph input reaches native endpoints exactly and unsupported endpoints as an honest reference", async () => {
  const f = fixture()
  const catalog = ModelCatalog.fromText(`providers:
  router: {protocol: openrouter, auth_env: FIXTURE_KEY}
  vendor: {protocol: openai, auth_env: FIXTURE_KEY}
models:
  native: {provider: router, wire: native, max_output: 128, pdf: true}
  direct: {provider: vendor, wire: direct, max_output: 128, pdf: true}
  vision: {provider: router, wire: vision, max_output: 128, vision: true}
  text: {provider: router, wire: text, max_output: 128, vision: false}
`)
  type Part = { type: string; filename?: string; file_data?: string }
  const requests: { input: { content?: string | Part[] }[]; plugins?: unknown }[] = []
  const factory = new ModelFactory({ catalog, environment: { FIXTURE_KEY: "fixture" }, maxConcurrency: 1, maxAttempts: 1, timeoutMs: 1000, maxRequestBytes: 2_000_000,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init!.body as string))
      return new Response(JSON.stringify({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }), { headers: { "content-type": "application/json" } })
    } })
  const context = f.processor.compile(f.head)
  for (const model of ["native", "direct", "vision", "text"]) await factory.create(model).generate(context)
  for (const [at, request] of requests.entries()) {
    const parts = request.input.flatMap(item => Array.isArray(item.content) ? item.content : [])
    const file = parts.find(part => part.type === "input_file")
    if (at < 2) {
      assert.ok(file?.file_data)
      assert.equal(file.filename, `${f.address}.pdf`)
      assert.deepEqual(Buffer.from(file.file_data.split(",")[1]!, "base64"), f.bytes)
    } else {
      assert.equal(file, undefined)
      assert.match(JSON.stringify(parts), /does not accept native PDF/)
      assert.match(JSON.stringify(parts), new RegExp(String(f.address).slice(0, 12)))
      assert.ok(JSON.stringify(request).length < 10_000)
    }
    assert.deepEqual(request.plugins, at === 0 ? [{ id: "file-parser", pdf: { engine: "native" } }] : undefined)
  }
  assert.deepEqual(Buffer.from(f.memory.get(f.address)!.data()), f.bytes)
  assert.equal(mediaBytes(context), f.bytes.length)
  assert.ok(contextBytes(context) - mediaBytes(context) < 10_000)
  assert.equal(catalog.entry("vision").pdf, false)
  assert.throws(() => ModelCatalog.fromText('providers: {p: {protocol: openai, auth_env: K}}\nmodels: {m: {provider: p, wire: m, max_output: 1, pdf: yes}}'), /pdf/)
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
