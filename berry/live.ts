import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { ModelAssembler } from "./adapters/assemble.ts"
import { FileSystem } from "./adapters/file-system.ts"
import { Environment } from "./infra/env.ts"
import { VolatileHead } from "./adapters/volatile-head.ts"
import { volatileMemory } from "./adapters/volatile-storage.ts"
import { Machine } from "./machine.ts"
import type { Content } from "./memory/block.ts"
import { ModelCatalog } from "./model/catalog.ts"
import { World } from "./world/port.ts"
import { mediaTypeOf } from "./world/files.ts"
import { Tools } from "./world/tool.ts"
import { seedBundle } from "./composition/seed.ts"

const textOf = (content: Content): string =>
  content.map((part) => part.kind === "text" ? part.text : part.kind === "block" ? part.block.value : part.kind === "quote" ? `[${part.block.value}]` : JSON.stringify(part.value)).join(" ")

const run = async (args: readonly string[], values: Readonly<Record<string, string | undefined>>): Promise<void> => {
  const modelName = args[0] ?? ""
  const prompt = args.slice(1).join(" ")
  const environment = new Environment(values)
  environment.load(join(import.meta.dirname, "..", ".env"))
  if (modelName === "" || prompt === "") throw new Error('usage: node live.ts <catalog-model> "<prompt>"')
  const memory = volatileMemory()
  const catalog = ModelCatalog.fromFile(join(import.meta.dirname, "catalog", "models.yaml"))
  const entry = catalog.entry(modelName)
  const inputWindow = entry.contextWindow - entry.maxOutput
  const model = new ModelAssembler({
    catalog,
    environment: environment.snapshot(),
    memory,
    maxAttempts: environment.integer("BERRY_MODEL_ATTEMPTS", 3),
    attemptTimeoutMs: environment.integer("BERRY_MODEL_TIMEOUT_MS", 600_000),
    idleTimeoutMs: environment.integer("BERRY_MODEL_IDLE_MS", 60_000),
    retryDelayMs: environment.integer("BERRY_MODEL_RETRY_MS", 1_000),
  }).model(modelName)
  const machine = new Machine({
    machineId: randomUUID(),
    memory,
    model,
    tools: new Tools([]),
    head: new VolatileHead(),
    limits: { contextWindow: inputWindow, outputWindow: entry.maxOutput, zipper: Math.min(inputWindow, entry.maxOutput) },
  })
  machine.start(seedBundle(new FileSystem({ root: join(import.meta.dirname, "seed"), mediaType: mediaTypeOf })))
  const world = new World(machine, {})
  world.input([{ kind: "text", text: prompt }])
  await world.run()
  for (const block of world.lineage()) console.log(`${block.address.value} ${block.body.kind} ${textOf(block.content)}`)
}

await run(process.argv.slice(2), process.env)
