import assert from "node:assert/strict"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { Reflection } from "../composition/reflection.ts"
import { passage } from "../composition/reflection-evidence.ts"
import { compileSeed, seedOffer, withReturns } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { responseSchema } from "../llmjson/index.ts"
import { Understanding } from "../world/understanding.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { importBundle } from "../memory/bundle.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { decodeJson, type Json } from "../utils/json.ts"
import { Environment } from "../utils/env.ts"
import { Redactor } from "../utils/redact.ts"
import { loadCatalog } from "./eval-catalog.ts"

// Invented episodes through the actual recorded routine and writer. No user's
// runtime is opened, and only the semantic reducer uses a paid live model.
const environment = new Environment(process.env)
environment.load(new URL("../../.env", import.meta.url).pathname)
const redactor = Redactor.fromEnvironment(environment.snapshot())
const catalog = loadCatalog(environment.snapshot())
const name = process.argv[2] ?? environment.get("BERRY_MODEL") ?? catalog.role("generation")!
let world: World | undefined
try {
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: environment.snapshot() }), maxAttempts: 1, timeoutMs: 60_000, maxRequestBytes: 1024 * 1024, fetch: globalThis.fetch })
  const model = factory.create(name, { maxOutput: 4096 })
  const memory = volatileMemory(), heads = new VolatileHead()
  const understanding = new Understanding(memory, () => world!, { entries: 256, valueBytes: 65536 })
  const reflection = new Reflection(memory, () => world!, understanding, () => target, 60_000)
  const source = withReturns(readSource(new URL("../seed", import.meta.url).pathname), "reflection-update", responseSchema)
  const offered = seedOffer(source, [understanding, reflection])
  const target = importBundle(memory, compileSeed(source, "reflection-update", offered))
  const machine = new Machine({ memory, heads, resultBytes: 128 * 1024, tools: [understanding, reflection], own: address => address.equals(target), model: address => address.equals(target) ? model : { generate: async () => ScriptedModel.say("Acknowledged.") } })
  await machine.start(compileSeed(source, "chat", offered), appendValue(memory, {}))
  world = new World(machine, { maxSteps: 16 })
  const run = async (scenario: string, texts: readonly string[], check: (entries: Record<string, Record<string, Json>>) => void) => {
    const sources = []
    for (const text of texts) sources.push(passage(memory, await world!.accept([{ kind: "text", text }], { wake: false, origin: { via: "eval", from: "person" } })))
    const result = await reflection.run(sources, "Review these observations together. Apply useful explicit statements, corrections and contextual hypotheses without overgeneralizing.", sources.at(-1)!.source)
    const receipt = decodeJson(memory.get(result)!.data()) as Record<string, Json>
    const entries = understanding.read().entries as Record<string, Record<string, Json>>
    check(entries)
    console.log(JSON.stringify({ scenario, model: name, passed: true, status: receipt.status, revision: receipt.revision, entries }))
  }
  await run("explicit interest with empty memory", ["I am interested in AI agents. Keep that in mind."], entries => {
    assert.ok(Object.values(entries).some(entry => entry.basis === "stated" && /agent/i.test(String(entry.claim))))
  })
  await run("scoped communication preference", ["For routine status updates, give me only the essentials. When something fails, include diagnostics."], entries => {
    assert.ok(Object.values(entries).some(entry => /diagnostic|fail/i.test(`${entry.claim} ${entry.scope}`)))
  })
  await run("explicit correction", ["Correction: I no longer want AI-agent suggestions. Keep that topic out of unsolicited recommendations."], entries => {
    assert.ok(Object.values(entries).some(entry => /unsolicited|suggest|recommend/i.test(`${entry.claim} ${entry.scope}`)))
    assert.ok(!Object.values(entries).some(entry => entry.kind === "intention" && entry.status === "active" && /agent/i.test(String(entry.action))))
  })
  await run("weak pattern across episodes", ["Before picking a framework, what is the central assumption?", "Let's start with the principle and defer the implementation.", "For this prototype I keep coming back to how the parts fit together."], entries => {
    assert.ok(Object.values(entries).some(entry => entry.basis === "inferred" && /princip|foundat|concept|architect/i.test(`${entry.claim} ${entry.scope}`)))
  })
  console.log(JSON.stringify({ model: name, passed: 4, head: reference(world.head) }))
} catch (error) {
  console.error(redactor.text(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
} finally { await world?.shutdown() }
