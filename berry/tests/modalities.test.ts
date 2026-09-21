import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { parse } from "yaml"
import { Modalities } from "../model.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { OpenRouterDialect } from "../adapters/models/openrouter/openrouter-model.ts"
import { ResponsesMedia } from "../adapters/models/responses/responses-media.ts"
import { responsesGeneration } from "../adapters/models/responses/responses-codec.ts"

test("modalities are immutable independent sets and intersection cannot broaden either direction", () => {
  const input = ["text", "image", "video"]
  const model = new Modalities({ input, output: ["text", "audio"] })
  input.push("audio")
  assert.equal(model.accepts("input", "audio/wav"), false)
  assert.equal(model.accepts("output", "audio/wav"), true)
  assert.ok(Object.isFrozen(model) && Object.isFrozen(model.input))
  const narrowed = model.intersect({ input: ["text", "image"], output: ["text"] })
  assert.deepEqual(narrowed.input, ["text", "image"])
  assert.deepEqual(narrowed.output, ["text"])
  for (const value of [null, [], { input: ["text", "text"], output: ["text"] }, { input: ["pdf"], output: ["text"] }, { input: "text", output: ["text"] }, { input: ["text"], output: ["text"], vision: true }]) assert.throws(() => new Modalities(value))
})

test("every shipped model explicitly declares its input and output modalities", () => {
  const source = readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8")
  const rows = parse(source).models
  const catalog = ModelCatalog.fromText(source)
  for (const name of catalog.names()) {
    assert.ok(rows[name].modalities?.input.length && rows[name].modalities?.output.length, name)
    assert.equal(rows[name].vision, undefined)
    assert.equal(rows[name].pdf, undefined)
    assert.ok(catalog.entry(name).modalities instanceof Modalities)
  }
  assert.throws(() => ModelCatalog.fromText('providers: {p: {protocol: openai, auth_env: K}}\nmodels: {m: {provider: p, wire: m, max_output: 1, vision: true}}'), /legacy flags/)
})

test("transport and model modalities must both support a binary input", () => {
  const bytes = Uint8Array.of(1, 2, 3)
  const part = { kind: "data" as const, address: "a".repeat(64), mediaType: "video/mp4", data: bytes }
  const model = { input: ["text", "image", "video", "audio"] as const, output: ["text", "audio"] as const }
  const router = new OpenRouterDialect().media({ modalities: model })
  assert.deepEqual(router.input([part]), [{ type: "input_text", text: "video/mp4" }, { type: "input_video", video_url: "data:video/mp4;base64,AQID" }])
  assert.deepEqual(router.modalities.output, ["text"], "Responses has no native audio output codec")
  const direct = new ResponsesMedia({ modalities: model })
  assert.match(JSON.stringify(direct.input([part])), /does not accept native video input/)
  const images = new OpenRouterDialect().media({ modalities: { input: ["text", "image"], output: ["text"] } })
  assert.match(JSON.stringify(images.input([part])), /complete file is stored/)
  assert.deepEqual(part.data, bytes)
})

test("a provider cannot silently add an undeclared output modality", () => {
  const identity = { provider: "openrouter" as const, model: "fixture", endpoint: "https://fixture.invalid" }
  const response = { status: "completed", output: [{ type: "image_generation_call", result: "AQID", output_format: "png" }] }
  assert.throws(() => responsesGeneration(identity, response as never), /undeclared output modality/)
  assert.equal(responsesGeneration({ ...identity, modalities: { input: ["text"], output: ["text", "image"] } }, response as never).items[0]?.kind, "data")
})
