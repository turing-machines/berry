import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"

const shipped = readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8")
const row = (body: string): string => `providers:\n  openrouter:\n    protocol: openrouter\n    auth_env: OPENROUTER_API_KEY\nmodels:\n  probe:\n    provider: openrouter\n    wire: vendor/model\n    modalities: {input: [text], output: [text]}\n    max_output: 1024\n${body}`

test("native structured output is an explicit boolean capability, false when absent", () => {
  for (const [body, expected] of [["", false], ["    structured_output: false", false], ["    structured_output: true", true]] as const) {
    assert.equal(ModelCatalog.fromText(row(body)).entry("probe").structuredOutput, expected)
  }
  for (const value of ['"true"', "1", "null"]) assert.throws(() => ModelCatalog.fromText(row(`    structured_output: ${value}`)), /structured_output: expected a boolean/)
  assert.throws(() => ModelCatalog.fromText(row("    class: live\n    structured_output: true")), /native JSON Schema output requires a generation row/)
})

test("the package's example catalog boots the baseline and names a price and a preferred host on every router row", () => {
  const catalog = ModelCatalog.fromText(shipped)
  assert.deepEqual(catalog.names(), ["minimax-m3", "claude-opus-5"], "the example holds the baseline and the direct Anthropic road: the business catalog is the Cloud's")
  assert.equal(catalog.entry("claude-opus-5").provider.protocol, "anthropic")
  assert.equal(catalog.entry("claude-opus-5").reasoningFloor, "low", "thinking stays on where the model runs it whatever is asked")
  for (const name of catalog.names()) {
    const entry = catalog.entry(name)
    assert.ok(entry.price !== undefined, `${name} names its price`)
    assert.ok(entry.price.input >= 0 && entry.price.output > 0, `${name} charges for output`)
    assert.ok(entry.price.cached === undefined || entry.price.cached <= entry.price.input, `${name}: a cached prefix costs no more than fresh input`)
    assert.ok(entry.context !== undefined && entry.maxOutput <= entry.context, `${name}: the output ceiling fits the window`)
    if (entry.provider.protocol === "openrouter") assert.ok(entry.upstream !== undefined && entry.upstream.length > 0, `${name} names a preferred host`)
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

test("a classifier row declares its class: text in, classifications out, no output cap, effort, presentation or pin, and is opened to classify, never to generate", () => {
  const shippedCatalog = ModelCatalog.fromText(shipped)
  assert.deepEqual(shippedCatalog.names("classifier"), ["jev"], "the example ships the System One road")
  assert.ok(!shippedCatalog.names().includes("jev"), "a classifier row is not a model a frame runs on")
  const jev = shippedCatalog.entry("jev")
  assert.equal(jev.class, "classifier")
  assert.equal(jev.maxOutput, 0, "no output tokens")
  assert.deepEqual([...jev.modalities.input, ...jev.modalities.output], ["text"])
  assert.deepEqual(jev.price, { input: 0.042, output: 0 })
  assert.equal(jev.context, 32000)
  const decision = (body: string): string => row(`    class: classifier\n    context: 32000\n${body}`).replace("    modalities: {input: [text], output: [text]}\n    max_output: 1024\n", "")
  const held = ModelCatalog.fromText(decision("    modalities: {input: [text], output: []}\n"))
  assert.deepEqual(held.names("classifier"), ["probe"])
  assert.deepEqual(held.names(), [])
  assert.equal(ModelCatalog.fromText(row("")).entry("probe").class, "generation", "generation is the default class")
  assert.throws(() => ModelCatalog.fromText(row("    class: oracle\n")), /class: expected generation, live, classifier/)
  assert.throws(() => ModelCatalog.fromText(row("    contract: decision\n")), /contract: retired/)
  assert.throws(() => ModelCatalog.fromText(row("    interaction: live\n")), /interaction: retired/)
  assert.throws(() => ModelCatalog.fromText(decision("    modalities: {input: [text], output: [text]}\n")), /output: \[\]/)
  assert.throws(() => ModelCatalog.fromText(decision("    modalities: {input: [image], output: []}\n")), /reads text/)
  for (const field of ["max_output: 100", "reasoning_effort: low", "reasoning_floor: none", "address_format: xml", "upstream: [TypeSafe]"]) {
    assert.throws(() => ModelCatalog.fromText(decision(`    modalities: {input: [text], output: []}\n    ${field}\n`)), new RegExp(`${field.split(":")[0]}: a classifier row`), field)
  }
  assert.throws(() => ModelCatalog.fromText(row("    class: classifier\n").replace("    modalities: {input: [text], output: [text]}\n    max_output: 1024\n", "    modalities: {input: [text], output: []}\n")), /context: a classifier row names the window/)
  assert.throws(() => ModelCatalog.fromText(`providers:\n  direct:\n    protocol: anthropic\n    auth_env: K\nmodels:\n  probe:\n    provider: direct\n    wire: jev\n    class: classifier\n    context: 32000\n    modalities: {input: [text], output: []}\n`), /rides the router/)
})

test("the roles bind names to rows: a class name is the default row of its class, checked; a single row of a class is its own default; several unnamed are none", () => {
  const shippedCatalog = ModelCatalog.fromText(shipped)
  assert.deepEqual([...shippedCatalog.roles()], [["generation", "minimax-m3"], ["live", "gemini-live"], ["classifier", "jev"]], "the example names every class it offers")
  assert.equal(shippedCatalog.classRow("classifier"), "jev")
  assert.equal(shippedCatalog.role("fold"), undefined)
  const rows = (roles: string) => `providers:\n  router: {protocol: openrouter, auth_env: K}\nmodels:\n  a: {provider: router, wire: v/a, max_output: 10, modalities: {input: [text], output: [text]}}\n  b: {provider: router, wire: v/b, max_output: 10, modalities: {input: [text], output: [text]}}\n  d: {provider: router, wire: typesafe/jev-1.13, class: classifier, context: 32000, modalities: {input: [text], output: []}}\n${roles}`
  const unnamed = ModelCatalog.fromText(rows(""))
  assert.equal(unnamed.classRow("generation"), undefined, "two generation rows and no name: no default, since the order is none")
  assert.equal(unnamed.classRow("classifier"), "d", "one classifier row is its class's own default")
  assert.equal(unnamed.classRow("live"), undefined)
  const named = ModelCatalog.fromText(rows("roles:\n  generation: b\n  fold: d\n  fast: a\n"))
  assert.equal(named.classRow("generation"), "b")
  assert.equal(named.role("fold"), "d")
  assert.equal(named.role("fast"), "a")
  assert.throws(() => ModelCatalog.fromText(rows("roles:\n  generation: d\n")), /generation role names a generation row; d is a classifier row/)
  assert.throws(() => ModelCatalog.fromText(rows("roles:\n  fold: nowhere\n")), /roles\.fold: the name of a row/)
  assert.throws(() => ModelCatalog.fromText(rows("roles:\n  'bad role': a\n")), /named as a tool is/)
  assert.throws(() => ModelCatalog.fromText(rows("presets: {}\n")), /unknown section/)
})

test("a projected catalog from a newer software drops the rows this parser cannot read, and the roles that named them, and says so", () => {
  const dropped: string[] = []
  const text = JSON.stringify({ providers: { cloud: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: "https://account.invalid/api/inference" } },
    models: { chat: { provider: "cloud", wire: "vendor/chat", max_output: 1024, context: 100000, modalities: { input: ["text"], output: ["text"] } },
      oracle: { provider: "cloud", wire: "vendor/oracle", class: "prophecy", context: 1000, modalities: { input: ["text"], output: [] } },
      future: { provider: "cloud", wire: "vendor/future", max_output: 10, modalities: { input: ["text", "thought"], output: ["text"] } } },
    roles: { generation: "chat", prophecy: "oracle" } })
  const catalog = ModelCatalog.fromProjection(text, (row, reason) => dropped.push(`${row}: ${reason}`))
  assert.deepEqual(catalog.names(), ["chat"])
  assert.equal(catalog.role("generation"), "chat")
  assert.equal(catalog.role("prophecy"), undefined, "a role that named a dropped row is dropped with it")
  assert.equal(dropped.length, 2)
  assert.match(dropped.join("\n"), /oracle: expected generation, live, classifier/)
  assert.match(dropped.join("\n"), /future: /)
  assert.throws(() => ModelCatalog.fromProjection("providers: 1"), /providers/, "a catalog broken at its root is refused as ever")
  assert.deepEqual(ModelCatalog.fromProjection(shipped).names(), ModelCatalog.fromText(shipped).names(), "a catalog this parser reads is read as it stands")
})
