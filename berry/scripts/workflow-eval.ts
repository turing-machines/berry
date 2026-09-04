import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { loadEnvFile } from "node:process"
import { ModelFactory } from "../adapters/model-factory.ts"
import { ModelExecutor } from "../adapters/model-executor.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { ModelCatalog } from "../model/catalog.ts"
import { encodeHex } from "../processor/hex.ts"
import { encodeJson } from "../processor/json.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { isInvocation, readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"

const environment = new URL("../../.env", import.meta.url)
if (existsSync(environment)) loadEnvFile(environment)

const root = join(import.meta.dirname, "..")
const catalog = ModelCatalog.fromText(readFileSync(join(root, "catalog", "models.yaml"), "utf8"))
const factory = new ModelFactory({
  catalog,
  environment: process.env,
  maxAttempts: 2,
  timeoutMs: 180_000,
  fetch: globalThis.fetch,
})
const models = process.argv.length > 2 ? process.argv.slice(2) : ["minimax-m3", "gpt-5-mini", "glm-5.3"]
const bundle = compileSeed(readSource(join(root, "seed")), "shell")
const bundleHash = createHash("sha256").update(bundle).digest("hex")
const ARTIFACT = "574f524b464c4f575f4152544946414354"

class CountedModel implements Model {
  calls = 0
  readonly #model: Model

  constructor(model: Model) {
    this.#model = model
  }

  generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    this.calls += 1
    return this.#model.generate(context, signal)
  }
}

const count = (values: readonly string[]): Readonly<Record<string, number>> => Object.fromEntries(
  [...new Set(values)].sort().map((value) => [value, values.filter((held) => held === value).length]),
)

const atLeast = (actual: Readonly<Record<string, number>>, minimum: Readonly<Record<string, number>>): void => {
  for (const [name, count] of Object.entries(minimum)) assert.ok((actual[name] ?? 0) >= count, `${name} ran ${actual[name] ?? 0} times, expected at least ${count}`)
}

const incomingShared = (memory: ReturnType<typeof volatileMemory>, graphRoot: Address): number => {
  const incoming = new Map<string, number>()
  for (const block of closure(memory, graphRoot)) {
    for (const edge of block.edges) incoming.set(edge.toString(), (incoming.get(edge.toString()) ?? 0) + 1)
  }
  return [...incoming.values()].filter((value) => value > 1).length
}

let failed = false
for (const name of models) {
  const started = Date.now()
  const trace: (MachineTrace | ProcessorTrace)[] = []
  try {
    const memory = volatileMemory()
    const graphRoot = importBundle(memory, bundle)
    const graph = closure(memory, graphRoot)
    assert.equal(graph.length, 21)
    assert.equal(incomingShared(memory, graphRoot), 1)

    const model = new CountedModel(factory.create(name, { maxOutput: 4_096 }))
    const machine = new Machine({
      memory,
      heads: new VolatileHead(),
      executors: [new ModelExecutor(() => model)],
      observe: (event) => trace.push(event),
    })
    const initial = machine.start(bundle, memory.append(encodeJson({}), []))
    machine.input([{ kind: "text", text: "Run the linked workflow." }])
    const result = await machine.run(64, AbortSignal.timeout(900_000))
    const context = machine.compile()
    const last = context.messages.at(-1)
    const text = last?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""
    assert.match(text, /\bWORKFLOW_COMPLETE\b/)
    assert.equal(machine.terminal, true)
    assert.equal(machine.registers.tag.toString(), initial.tag.toString())
    const rootResult = line(memory, result.head).find(({ event }) => event.kind === "result")?.event
    assert.equal(rootResult?.kind, "result")
    if (rootResult?.kind === "result") {
      const terminal = readEvent(memory, rootResult.value)
      assert.equal(terminal.kind, "output")
      assert.equal(terminal.kind === "output" ? terminal.items.find((item) => item.kind === "text")?.text : undefined, "WORKFLOW_COMPLETE")
    }

    const invocations = count(trace.flatMap((event) => event.kind === "processor.output" ? event.invocations.map((invocation) => invocation.name) : []))
    atLeast(invocations, { alpha_private: 1, alpha_shared: 1, alpha_worker: 1, beta_private: 1, beta_shared: 1, beta_worker: 1, load: 4, reducer: 1, store: 5, workflow: 1 })
    const forks = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.fork" }> => event.kind === "processor.fork")
    const perRequest = count(forks.map((event) => event.request))
    const fanouts = Object.values(perRequest).filter((calls) => calls > 1).sort((left, right) => left - right)
    assert.ok(fanouts.length >= 3)
    assert.ok(fanouts.every((calls) => calls === 2))
    const maxDepth = Math.max(...forks.map((event) => line(memory, Address.parse(event.frame)).filter(({ event: held }) => held.kind === "frame").length))
    assert.equal(maxDepth, 3)

    const stores = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.result" }> => event.kind === "processor.result" && event.name === "store")
    const artifactAddress = Address.parse(stores.at(-1)?.value ?? "")
    const artifact = memory.get(artifactAddress)
    assert.ok(artifact !== undefined)
    assert.equal(encodeHex(artifact.data()), ARTIFACT)
    assert.equal(artifact.edges.length, 3)
    for (const edge of artifact.edges) {
      const terminal = readEvent(memory, edge)
      assert.equal(terminal.kind, "output")
      if (terminal.kind === "output") {
        assert.equal(terminal.finishReason, "stop")
        assert.equal(terminal.items.some(isInvocation), false)
      }
    }

    console.log(JSON.stringify({
      model: name,
      ok: true,
      milliseconds: Date.now() - started,
      bundleHash,
      root: graphRoot.toString(),
      bundleBytes: bundle.length,
      bundleBlocks: graph.length,
      sharedBlocks: 1,
      generations: model.calls,
      processorSteps: result.steps,
      invocations,
      fanouts,
      maxDepth,
      artifact: artifactAddress.toString(),
    }))
  } catch (error) {
    failed = true
    console.log(JSON.stringify({
      model: name,
      ok: false,
      milliseconds: Date.now() - started,
      bundleHash,
      error: error instanceof Error ? error.message : String(error),
      forks: trace.filter((event) => event.kind === "processor.fork"),
      trace: trace.slice(-80),
    }))
  }
}

if (failed) process.exitCode = 1
