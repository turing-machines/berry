import { join, resolve } from "node:path"
import { CommandModel } from "../adapters/command-model.ts"
import { FileHead, FileStorage } from "../adapters/file-storage.ts"
import { HostComputer } from "../adapters/host-computer.ts"
import { ModelFactory } from "../adapters/model-factory.ts"
import { Environment } from "../infra/env.ts"
import { LogConfig, Logger, StderrSink } from "../infra/log.ts"
import { Machine } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { Memory } from "../memory/memory.ts"
import { ModelCatalog } from "../model/catalog.ts"
import { encodeJson, type Json } from "../processor/json.ts"
import type { Model } from "../processor/model.ts"
import { readEvent } from "../processor/record.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { World } from "../world/world.ts"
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
    const source = heads.read() === undefined ? compileSeed(readSource(join(ROOT, "seed")), "shell") : undefined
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
    const command = new CommandModel({
      computer,
      timeoutMs: this.environment.integer("BERRY_COMMAND_TIMEOUT_MS", 600_000),
      maxOutputBytes: this.environment.integer("BERRY_COMMAND_OUTPUT_BYTES", 1_048_576),
    })
    const machineLog = this.logger.channel("machine")
    let commandTarget: Address | undefined
    const machine = new Machine({
      memory,
      heads,
      selectModel: (target) => commandTarget !== undefined && target.equals(commandTarget) ? command : this.#model,
      observe: (event) => machineLog.trace(event.kind, event),
    })
    if (source === undefined) machine.start()
    else machine.start(source.bundle, memory.append(encodeJson(argument ?? {}), []))
    const origin = readEvent(memory, machine.registers.tag)
    if (origin.kind !== "origin") throw new Error("machine tag does not name origin")
    const shell = readContextDescriptor(memory, origin.target)
    commandTarget = shell.tools.find((target) => readContextDescriptor(memory, target).name === "command")
    if (commandTarget === undefined) throw new Error("operating system omits command context descriptor")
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

  shutdown(): Promise<void> {
    return this.world.shutdown()
  }
}
