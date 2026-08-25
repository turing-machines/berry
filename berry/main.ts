import { Composition } from "./composition/runtime.ts"
import { BerryServer } from "./server/server.ts"

class Application {
  readonly #composition: Composition
  #server: BerryServer | undefined

  constructor(values: Readonly<Record<string, string | undefined>>) {
    this.#composition = new Composition(values)
  }

  async start(): Promise<void> {
    this.#server = new BerryServer({
      world: this.#composition.world,
      events: this.#composition.events,
      logger: this.#composition.logger.channel("server"),
      origins: (this.#composition.environment.get("BERRY_ORIGINS") ?? "").split(",").map((origin) => origin.trim()).filter((origin) => origin !== ""),
      uploadLimit: this.#composition.integer("BERRY_BLOB_MAX", 64 * 1024 * 1024),
    })
    const port = this.#composition.integer("BERRY_PORT", 8787)
    const host = this.#composition.environment.get("BERRY_BIND") ?? "127.0.0.1"
    await this.#server.listen(port, host)
    const world = this.#composition.world
    console.log(`berry ${world.registers.tag.value} at ${world.registers.head.value} — http://${host}:${port} — ${world.modelName}`)
  }

  async stop(): Promise<void> {
    const server = this.#server
    this.#server = undefined
    if (server !== undefined) await server.close()
  }
}

const application = new Application(process.env)
await application.start()
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void application.stop().finally(() => process.exit(0))
  })
}
