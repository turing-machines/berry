import { join, resolve } from "node:path"
import { FileHead, FileStorage } from "../adapters/file-storage.ts"
import { FileSystem } from "../adapters/file-system.ts"
import { HostComputer } from "../adapters/host-computer.ts"
import { ModelExecutor } from "../adapters/model-executor.ts"
import { ModelFactory } from "../adapters/model-factory.ts"
import { WebFetch } from "../adapters/web-fetch.ts"
import { WebSearch } from "../adapters/web-search.ts"
import { Environment } from "../infra/env.ts"
import { LogConfig, Logger, StderrSink } from "../infra/log.ts"
import { Machine } from "../machine.ts"
import { Memory } from "../memory/memory.ts"
import { ModelCatalog } from "../model/catalog.ts"
import { encodeJson, type Json } from "../processor/json.ts"
import type { Model } from "../processor/model.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { FileTools } from "../world/files.ts"
import { BashExecutor } from "../world/bash-executor.ts"
import { World } from "../world/world.ts"
import { Build } from "./build.ts"
import { compileSeed } from "./seed.ts"
import { readSource } from "./source.ts"

const ROOT = join(import.meta.dirname, "..")

const doorHost = (bind: string): string =>
  bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "[::1]" : bind.includes(":") && !bind.startsWith("[") ? `[${bind}]` : bind

/** The composition root for one durable language machine. */
export class Composition {
  readonly environment: Environment
  readonly logger: Logger
  readonly bind: string
  readonly port: number
  readonly door: string
  readonly world: World
  readonly #factory: ModelFactory
  readonly #computerTools: ComputerTools
  #model: Model
  #modelName: string

  constructor(values: Readonly<Record<string, string | undefined>>, argument?: Json) {
    this.environment = new Environment(values)
    this.environment.load(join(ROOT, "..", ".env"))
    this.logger = new Logger("berry", new LogConfig(this.environment.get("LOG")), new StderrSink(this.environment.get("LOG_FILE")))
    this.bind = this.environment.get("BERRY_BIND") ?? "127.0.0.1"
    this.port = this.environment.integer("BERRY_PORT", 8787)
    this.door = `http://${doorHost(this.bind)}:${this.port}`

    const directory = resolve(this.environment.get("BERRY_DIR") ?? join(ROOT, ".berry"))
    const workspace = resolve(this.environment.get("BERRY_WORKSPACE") ?? join(directory, "workspace"))
    const memoryLog = this.logger.channel("memory")
    const memory = new Memory(new FileStorage(join(directory, "blocks")), (event) => memoryLog.trace(event.kind, event))
    const catalog = ModelCatalog.fromFile(join(ROOT, "catalog", "models.yaml"))
    this.#factory = new ModelFactory({
      catalog,
      environment: this.environment.snapshot(),
      maxAttempts: this.environment.integer("BERRY_MODEL_ATTEMPTS", 3),
      timeoutMs: this.environment.integer("BERRY_MODEL_TIMEOUT_MS", 600_000),
      fetch: globalThis.fetch,
      log: this.logger.channel("model"),
    })
    this.#modelName = this.environment.get("BERRY_MODEL") ?? "gpt-4o-mini"
    this.#model = this.#factory.create(this.#modelName)

    const heads = new FileHead(directory)
    const bundle = heads.read() === undefined ? compileSeed(readSource(join(ROOT, "seed")), "shell") : undefined
    const files = new FileSystem({
      root: workspace,
      create: true,
      spellings: { "/workspace": workspace, "/tmp": join(workspace, ".tmp") },
    })
    const computer = new HostComputer({
      root: workspace,
      temporary: join(workspace, ".tmp"),
      hidden: [directory, join(ROOT, "..", ".env")],
      isolated: this.environment.get("BERRY_COMPUTER_UNSAFE") !== "1",
      environment: {
        HOME: workspace,
        TMPDIR: join(workspace, ".tmp"),
        PATH: this.environment.get("PATH"),
        LANG: this.environment.get("LANG"),
        LC_ALL: this.environment.get("LC_ALL"),
      },
    })
    const computerOutputBytes = this.environment.integer("BERRY_COMPUTER_OUTPUT_BYTES", 1_048_576)
    this.#computerTools = new ComputerTools(computer, computerOutputBytes)
    const fileTools = new FileTools(files, {
      bytes: this.environment.integer("BERRY_FILE_BYTES", 16 * 1024 * 1024),
      entries: this.environment.integer("BERRY_FILE_ENTRIES", 10_000),
      depth: this.environment.integer("BERRY_FILE_DEPTH", 64),
    })
    const connected = [
      new Build({
        sources: this.environment.integer("BERRY_BUILD_SOURCES", 1_024),
        bytes: this.environment.integer("BERRY_BUILD_BYTES", 16 * 1024 * 1024),
      }),
      ...this.#computerTools.tools,
      ...fileTools.tools,
      new WebFetch({
        files,
        timeoutMs: this.environment.integer("BERRY_WEB_TIMEOUT_MS", 30_000),
        maxBytes: this.environment.integer("BERRY_WEB_BYTES", 16 * 1024 * 1024),
      }),
    ]
    const searchKey = this.environment.get("SERPER_API_KEY")
    if (searchKey !== undefined && searchKey !== "") connected.push(new WebSearch({
      key: searchKey,
      timeoutMs: this.environment.integer("BERRY_WEB_TIMEOUT_MS", 30_000),
      maxBytes: this.environment.integer("BERRY_WEB_BYTES", 16 * 1024 * 1024),
    }))
    const machineLog = this.logger.channel("machine")
    const machine = new Machine({
      memory,
      heads,
      executors: [
        new ModelExecutor(() => this.#model),
        new BashExecutor(memory, computer, this.environment.integer("BERRY_EXECUTOR_TIMEOUT_MS", 600_000), computerOutputBytes),
      ],
      tools: connected,
      observe: (event) => machineLog.trace(event.kind, event),
    })
    if (bundle === undefined) machine.start()
    else machine.start(bundle, memory.append(encodeJson(argument ?? {}), []))
    this.world = new World(machine, {
      maxSteps: this.environment.integer("BERRY_STEPS", 256),
      observe: (event) => this.logger.channel("world").trace(event.kind, event),
      fault: (error) => this.logger.channel("world").fault("run", { reason: error instanceof Error ? error.message : String(error) }),
    })
  }

  get modelName(): string {
    return this.#modelName
  }

  select(name: string): void {
    if (this.world.busy) throw new Error("cannot select a model while the machine is running")
    this.#model = this.#factory.create(name)
    this.#modelName = name
  }

  async shutdown(): Promise<void> {
    await this.world.shutdown()
    await this.#computerTools.shutdown()
  }
}
