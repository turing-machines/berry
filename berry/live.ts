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
import { Seed } from "./composition/seed.ts"

class LiveRun {
  readonly #model: string
  readonly #prompt: string
  readonly #environment: Environment

  constructor(args: readonly string[], values: Readonly<Record<string, string | undefined>>) {
    this.#model = args[0] ?? ""
    this.#prompt = args.slice(1).join(" ")
    this.#environment = new Environment(values)
    this.#environment.load(join(import.meta.dirname, "..", ".env"))
    if (this.#model === "" || this.#prompt === "") throw new Error('usage: node live.ts <catalog-model> "<prompt>"')
  }

  async run(): Promise<void> {
    const memory = volatileMemory()
    const catalog = ModelCatalog.fromFile(join(import.meta.dirname, "catalog", "models.yaml"))
    const entry = catalog.entry(this.#model)
    const inputWindow = entry.contextWindow - entry.maxOutput
    const model = new ModelAssembler({
      catalog,
      environment: this.#environment.snapshot(),
      memory,
      maxAttempts: this.#integer("BERRY_MODEL_ATTEMPTS", 3),
      attemptTimeoutMs: this.#integer("BERRY_MODEL_TIMEOUT_MS", 600_000),
      idleTimeoutMs: this.#integer("BERRY_MODEL_IDLE_MS", 60_000),
      retryDelayMs: this.#integer("BERRY_MODEL_RETRY_MS", 1_000),
    }).model(this.#model)
    const machine = new Machine({
      machineId: randomUUID(),
      memory,
      model,
      tools: new Tools([]),
      head: new VolatileHead(),
      limits: { contextWindow: inputWindow, outputWindow: entry.maxOutput, zipper: Math.min(inputWindow, entry.maxOutput) },
    })
    const bundle = new Seed(new FileSystem({ root: join(import.meta.dirname, "seed"), mediaType: mediaTypeOf })).export()
    machine.start(bundle)
    const world = new World(machine, {})
    world.input([{ kind: "text", text: this.#prompt }])
    await world.run()
    for (const block of world.lineage()) console.log(`${block.address.value} ${block.body.kind} ${this.#text(block.content)}`)
  }

  #text(content: Content): string {
    return content.map((part) => part.kind === "text" ? part.text : part.kind === "block" ? part.block.value : JSON.stringify(part.value)).join(" ")
  }

  #integer(name: string, fallback: number): number {
    const raw = this.#environment.get(name)
    if (raw === undefined || raw === "") return fallback
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
    return value
  }
}

await new LiveRun(process.argv.slice(2), process.env).run()
