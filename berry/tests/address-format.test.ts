import assert from "node:assert/strict"
import test from "node:test"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { responsesInput, responsesTool } from "../adapters/models/responses/responses-codec.ts"
import { VolatileStorage } from "../adapters/storage/volatile-storage.ts"
import { Memory } from "../memory/memory.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextInstructions, MEMORY_CONTEXT_INSTRUCTIONS, renderBlock, ADDRESS_FORMATS } from "../model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import { formatAddressedBlock } from "../scripts/address-format-eval.ts"
import { parseJson } from "../utils/parse-json.cjs"

test("catalog presentation reaches the complete provider request without mutating the context or graph", async () => {
  const yaml = `
providers:
  fixture: {protocol: openai, auth_env: FIXTURE_KEY}
models:
  plain: {provider: fixture, wire: same-model, max_output: 512}
  tagged: {provider: fixture, wire: same-model, max_output: 512, address_format: xml}
  keyed: {provider: fixture, wire: same-model, max_output: 512, address_format: address}
`
  const catalog = ModelCatalog.fromText(yaml)
  assert.equal(catalog.entry("plain").addressFormat, "line")
  assert.equal(catalog.entry("tagged").addressFormat, "xml")
  assert.equal(catalog.entry("keyed").addressFormat, "address")
  assert.throws(() => ModelCatalog.fromText(yaml.replace("address_format: xml", "address_format: unknown")), /address_format/)
  let writes = 0
  const memory = new Memory(new VolatileStorage(), event => { if (event.kind === "memory.append") writes++ })
  const processor = new Processor(memory, { resultBytes: 4096 })
  const instructions = "Follow the user's request."
  const system = memory.append(new TextEncoder().encode(instructions), [])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [system])
  const evidence = appendValue(memory, "An original observation")
  const argument = { task: "Copy the note", prepared: { observation: [{ source: reference(evidence) }] } }
  const origin = processor.origin(root, appendValue(memory, argument))
  const input = processor.input(origin, [{ kind: "text", text: "A real note." }, { kind: "data", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" }])
  const output = processor.step(processor.state(input), { finishReason: "tool", items: [
    { kind: "text", text: "A real answer." }, { kind: "call", tool: "store", arguments: { value: 17 } },
  ] })
  const head = processor.result(output, output, 0, appendValue(memory, 17))
  const context = processor.compile(head)
  assert.equal(context.system, instructions)
  assert.equal(context.systemAddress, reference(system))
  assert.deepEqual(JSON.parse(context.argument!.text), argument)
  const before = structuredClone(context)
  const bundle = exportBundle(memory, head)
  const beforeWrites = writes
  const bodies: Record<string, any>[] = []
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(parseJson(init!.body as string) as Record<string, any>)
    return new Response(JSON.stringify({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: { FIXTURE_KEY: "fixture" } }), maxConcurrency: 1, maxAttempts: 1, timeoutMs: 1000, maxRequestBytes: 100_000, fetch })
  for (const [index, format] of ADDRESS_FORMATS.entries()) {
    await factory.create(["plain", "tagged", "keyed"][index]!).generate(context)
    const body = bodies[index]!
    assert.equal(body.instructions, contextInstructions(context, format))
    assert.ok(body.instructions.includes(`"source":"sha256:${evidence.toString().slice(0, 12)}"`), "nested argument evidence uses the window's short spelling")
    assert.ok(!body.instructions.includes(reference(evidence)), "the model need not copy a full evidence hash")
    assert.equal(body.instructions.split(MEMORY_CONTEXT_INSTRUCTIONS).length, 2, "one instruction per request")
    assert.deepEqual(body.input, responsesInput(context, undefined, format))
    assert.deepEqual(body.tools, context.tools.map(tool => responsesTool(tool, tool.parameters, context.addresses, format)))
    const spellings = { line: "[sha256:", xml: "<block address=", address: "[address=sha256:" } as const
    for (const text of [body.instructions, JSON.stringify(body.input), JSON.stringify(body.tools)]) {
      assert.ok(text.includes(spellings[format]), `${format} spells its label`)
      for (const other of ADDRESS_FORMATS) if (other !== format) assert.ok(!text.includes(spellings[other]), `${format} never spells ${other}'s label`)
    }
  }
  assert.deepEqual(context, before)
  assert.deepEqual(exportBundle(memory, head), bundle)
  assert.equal(writes, beforeWrites)
})

test("argument presentation keeps collisions and invisible references whole", () => {
  const first = "a".repeat(64), second = "a".repeat(12) + "b".repeat(52), unique = "c".repeat(64), unseen = "d".repeat(64)
  const text = JSON.stringify({ evidence: [first, second, unique, unseen].map(address => `sha256:${address}`) })
  const rendered = contextInstructions({ system: "Instructions", addresses: [first, second, unique], argument: { address: `sha256:${first}`, text, notice: "Argument" } })
  for (const address of [first, second, unseen]) assert.ok(rendered.includes(`"sha256:${address}"`))
  assert.ok(rendered.includes(`"sha256:${unique.slice(0, 12)}"`))
})

test("selected production presentations match their evaluated address labels and content bytes", () => {
  const probe = { address: "abcdef123456" + "0".repeat(52), text: "Real content\n<block ref=\"example\">literal</block>", role: "user" as const }
  assert.equal(renderBlock(`sha256:${probe.address}`, probe.text, [probe.address], "line"), formatAddressedBlock("sha-line", probe))
  assert.equal(renderBlock(`sha256:${probe.address}`, probe.text, [probe.address], "xml"), formatAddressedBlock("sha-xml-address", probe))
  assert.equal(renderBlock(`sha256:${probe.address}`, probe.text, [probe.address], "address"), formatAddressedBlock("sha-address-bracket", probe))
})
