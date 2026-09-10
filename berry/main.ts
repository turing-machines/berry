import { Composition } from "./composition/runtime.ts"
import { BerryServer } from "./server/server.ts"

const composition = new Composition(process.env)
const server = new BerryServer({
  world: composition.world,
  browsers: composition.browsers,
  casts: composition.casts,
  logger: composition.logger.channel("server"),
  origins: (composition.environment.get("BERRY_ORIGINS") ?? "").split(",").map((origin) => origin.trim()).filter((origin) => origin !== ""),
  models: {
    current: () => composition.modelName,
    names: () => composition.modelNames,
    select: (name) => composition.select(name),
  },
})

await server.listen(composition.port, composition.bind)
console.log(`berry ${composition.world.head} — http://${composition.bind}:${composition.port} — ${composition.modelName}`)

let stopping = false
const stop = async (): Promise<void> => {
  if (stopping) return
  stopping = true
  try {
    await server.close()
  } finally {
    await composition.shutdown()
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void stop().finally(() => process.exit(0)) })
}

for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (error: unknown) => {
    console.error(`host_${event}`, error instanceof Error ? error.stack ?? error.message : String(error))
    void stop().finally(() => process.exit(1))
  })
}
