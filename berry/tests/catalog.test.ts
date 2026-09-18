import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"

const shipped = readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8")
const row = (body: string): string => `providers:\n  openrouter:\n    protocol: openrouter\n    auth_env: OPENROUTER_API_KEY\nmodels:\n  probe:\n    provider: openrouter\n    wire: vendor/model\n    modalities: {input: [text], output: [text]}\n    max_output: 1024\n${body}`

test("the package's example catalog boots the baseline and names a price and a pinned host on every router row", () => {
  const catalog = ModelCatalog.fromText(shipped)
  assert.deepEqual(catalog.names("request"), ["minimax-m3", "claude-opus-5"], "the example holds the baseline and the direct Anthropic road: the business catalog is the Cloud's")
  assert.equal(catalog.entry("claude-opus-5").provider.protocol, "anthropic")
  assert.equal(catalog.entry("claude-opus-5").reasoningFloor, "low", "thinking stays on where the model runs it whatever is asked")
  for (const name of catalog.names("request")) {
    const entry = catalog.entry(name)
    assert.ok(entry.price !== undefined, `${name} names its price`)
    assert.ok(entry.price.input >= 0 && entry.price.output > 0, `${name} charges for output`)
    assert.ok(entry.price.cached === undefined || entry.price.cached <= entry.price.input, `${name}: a cached prefix costs no more than fresh input`)
    assert.ok(entry.context !== undefined && entry.maxOutput <= entry.context, `${name}: the output ceiling fits the window`)
    if (entry.provider.protocol === "openrouter") assert.ok(entry.upstream !== undefined && entry.upstream.length > 0, `${name} pins its host`)
  }
})

test("a price is a mapping of USD per million tokens", () => {
  assert.equal(ModelCatalog.fromText(row("")).entry("probe").price, undefined)
  assert.deepEqual(ModelCatalog.fromText(row("    price: {input: 0.2, output: 1.2}")).entry("probe").price, { input: 0.2, output: 1.2 })
  assert.deepEqual(ModelCatalog.fromText(row("    price: {input: 0.2, cached: 0.02, output: 1.2}")).entry("probe").price, { input: 0.2, cached: 0.02, output: 1.2 })
  assert.throws(() => ModelCatalog.fromText(row("    price: {input: 0.2}")), /price\.output/)
  assert.throws(() => ModelCatalog.fromText(row("    price: {input: -1, output: 1}")), /price\.input/)
  assert.throws(() => ModelCatalog.fromText(row("    price: {input: 1, output: 1, tokens: 3}")), /price: a mapping/)
  assert.throws(() => ModelCatalog.fromText(row("    price: 1.2")), /price: a mapping/)
})

test("a decision row declares its contract: text in, decisions out, no output cap, effort, presentation or pin, and is opened to decide, never to generate", () => {
  const shippedCatalog = ModelCatalog.fromText(shipped)
  assert.deepEqual(shippedCatalog.decisions(), ["jev"], "the example ships the System One road")
  assert.ok(!shippedCatalog.names().includes("jev"), "a decision row is not a model a frame runs on")
  const jev = shippedCatalog.entry("jev")
  assert.equal(jev.contract, "decision")
  assert.equal(jev.maxOutput, 0, "no output tokens")
  assert.deepEqual([...jev.modalities.input, ...jev.modalities.output], ["text"])
  assert.deepEqual(jev.price, { input: 0.042, output: 0 })
  assert.equal(jev.context, 32000)
  const decision = (body: string): string => row(`    contract: decision\n    context: 32000\n${body}`).replace("    modalities: {input: [text], output: [text]}\n    max_output: 1024\n", "")
  const held = ModelCatalog.fromText(decision("    modalities: {input: [text], output: []}\n"))
  assert.deepEqual(held.decisions(), ["probe"])
  assert.deepEqual(held.names("request"), [])
  assert.equal(ModelCatalog.fromText(row("")).entry("probe").contract, "generation", "generation is the default contract")
  assert.throws(() => ModelCatalog.fromText(row("    contract: oracle\n")), /contract: expected generation, decision/)
  assert.throws(() => ModelCatalog.fromText(decision("    modalities: {input: [text], output: [text]}\n")), /output: \[\]/)
  assert.throws(() => ModelCatalog.fromText(decision("    modalities: {input: [image], output: []}\n")), /reads text/)
  for (const field of ["max_output: 100", "reasoning_effort: low", "reasoning_floor: none", "address_format: xml", "upstream: [TypeSafe]", "interaction: request"]) {
    assert.throws(() => ModelCatalog.fromText(decision(`    modalities: {input: [text], output: []}\n    ${field}\n`)), new RegExp(`${field.split(":")[0]}: a decision row`), field)
  }
  assert.throws(() => ModelCatalog.fromText(row("    contract: decision\n").replace("    modalities: {input: [text], output: [text]}\n    max_output: 1024\n", "    modalities: {input: [text], output: []}\n")), /context: a decision row names the window/)
  assert.throws(() => ModelCatalog.fromText(`providers:\n  direct:\n    protocol: anthropic\n    auth_env: K\nmodels:\n  probe:\n    provider: direct\n    wire: jev\n    contract: decision\n    context: 32000\n    modalities: {input: [text], output: []}\n`), /rides the router/)
})
