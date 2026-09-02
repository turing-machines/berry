import { Composition } from "./composition/runtime.ts"
import { SemanticIndex } from "./indexer/semantic.ts"
import { TeiEmbedder } from "./indexer/embed.ts"
import { BerryServer } from "./server/server.ts"

class Application {
  readonly #composition: Composition
  #server: BerryServer | undefined
  #index: SemanticIndex | undefined

  constructor(values: Readonly<Record<string, string | undefined>>) {
    // This application owns BerryServer, so the recorded assembly may
    // truthfully advertise the presentation door before the first model pass.
    // A server-listen failure exits before that claim can be used.
    this.#composition = new Composition(values, undefined, { viewServer: true })
  }

  async start(): Promise<void> {
    this.#server = new BerryServer({
      world: this.#composition.world,
      events: this.#composition.events,
      logger: this.#composition.logger.channel("server"),
      origins: (this.#composition.environment.get("BERRY_ORIGINS") ?? "").split(",").map((origin) => origin.trim()).filter((origin) => origin !== ""),
      uploadLimit: this.#composition.environment.integer("BERRY_BLOB_MAX", 64 * 1024 * 1024),
      ...(this.#composition.peers === undefined ? {} : { peers: this.#composition.peers }),
      models: { names: this.#composition.models, select: (name) => void this.#composition.select(name) },
      namespace: { install: (label, tree) => this.#composition.install(label, tree) },
      resources: { declare: (update) => this.#composition.declare(update) },
    })
    const { bind: host, port } = this.#composition
    await this.#server.listen(port, host)
    const index = this.#composition.semanticIndex
    if (index?.port !== undefined) {
      try {
        this.#index = await SemanticIndex.start({
          door: this.#composition.door,
          directory: index.directory,
          port: index.port,
          ...(index.embedUrl === undefined ? {} : { embedder: new TeiEmbedder(index.embedUrl) }),
          log: this.#composition.logger.channel("indexer"),
        })
      } catch (error) {
        this.#composition.logger.channel("indexer").fault("index_start_failed", { hint: error instanceof Error ? error.message : String(error) })
      }
    }
    const world = this.#composition.world
    console.log(`berry ${world.registers.tag.value} at ${world.registers.head.value} — http://${host}:${port} — ${world.modelName}`)
  }

  async stop(): Promise<void> {
    const index = this.#index
    this.#index = undefined
    const server = this.#server
    this.#server = undefined
    try {
      if (index !== undefined) await index.close()
    } finally {
      if (server !== undefined) await server.close()
    }
  }
}

const application = new Application(process.env)
await application.start()
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void application.stop().finally(() => process.exit(0))
  })
}
// CRASH-ONLY: the record is the state and restart restores it, so an
// uncaught host fault is answered by a stated exit — the supervisor
// relaunches, the head stands, and no half-broken process lingers to
// corrupt what a clean restore would read.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (error: unknown) => {
    console.error(`host_${event}`, error instanceof Error ? error.stack ?? error.message : String(error))
    process.exit(1)
  })
}
