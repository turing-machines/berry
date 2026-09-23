const { join, dirname, delimiter } = require("node:path")
const { pathToFileURL } = require("node:url")
const { createServer } = require("node:net")
let runtime, server, starting, closing
let phase = "bootstrap"
let heartbeat = performance.now()

// The IPC channel, not an ambient environment or command-line credential, owns
// boot authority. The resident supervisor outlives Glass windows. Losing that
// supervisor ends this writer before a new Desktop instance can recover it.
const stop = () => {
  if (closing) return closing
  closing = (async () => {
    const wall = setTimeout(() => process.exit(1), 8000)
    try {
      await starting?.catch(() => {})
      // Drain the outside door while its graph is still readable. Glass may
      // have an in-flight state request when an explicit Quit begins.
      try { await server?.close() } finally { await runtime?.shutdown() }
    } finally { clearTimeout(wall); process.exit(0) }
  })()
  return closing
}

async function boot(configuration) {
  phase = "load-package"
  const { Composition, BerryServer, ModelCatalog, HostKeyCustody } = await import(pathToFileURL(join(__dirname, "dist", "public.js")).href)
  // The Cloud may be newer than this runtime: a row it projects that this parser cannot read is dropped and said,
  // never a failed boot, as long as the rows that stand carry the account's model.
  const catalog = ModelCatalog.fromProjection(configuration.catalog, (row, reason) => process.stderr.write(`runtime: catalog row ${row} dropped: ${reason}\n`))
  phase = "reserve-listener"
  // No connection to another process is inferred from a remembered port. A bind
  // race fails startup; the shell receives an origin only after this server owns it.
  const reservation = createServer()
  await new Promise((resolve, reject) => { reservation.once("error", reject); reservation.listen(0, "127.0.0.1", resolve) })
  const port = reservation.address().port
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
  phase = "compose-machine"
  // The model door is the gateway; the machine's own mail stands beside it at /api/services on the same Cloud, which
  // tells a runtime once when it offers no address, so a Cloud without mail costs nothing more than that answer.
  const services = new URL("/api/services", configuration.gateway).href
  runtime = new Composition({ catalog, services: { default: { mode: "cloud", gateway: configuration.gateway, token: configuration.credentials.BERRY_CLOUD_TOKEN },
    mail: { mode: "cloud", gateway: services, token: configuration.credentials.BERRY_CLOUD_TOKEN } }, processLifetime: "machine",
    // The data key of the machine's secrets is kept by the shell's platform keychain, asked over this IPC alone.
    secretCustody: HostKeyCustody.overProcess(process), environment: {
    BERRY_DIR: join(configuration.directory, "state"), BERRY_WORKSPACE: join(configuration.directory, "workspace"),
    BERRY_MODEL: configuration.model, BERRY_PORT: String(port), BERRY_WEB: "off", BERRY_COMPUTER_UNSAFE: "1",
    LOG: "info", LOG_FILE: join(configuration.directory, "runtime.log"),
    BERRY_NODE: configuration.executable,
    PATH: `${dirname(configuration.executable)}${delimiter}${process.env.PATH ?? ""}`, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, LANG: process.env.LANG,
  } })
  phase = "recover-machine"
  await runtime.ready
  phase = "open-server"
  server = new BerryServer({ runtime, logger: runtime.logger.channel("server"),
    models: { current: () => runtime.modelName, names: () => runtime.modelNames, select: name => runtime.select(name) } })
  await server.listen(port, "127.0.0.1")
  if (!closing && process.connected) process.send({ kind: "ready", origin: `http://127.0.0.1:${port}` })
}

process.on("message", message => {
  if (message?.kind === "heartbeat") heartbeat = performance.now()
  else if (message?.kind === "health" && typeof message.nonce === "string" && server?.address() && !closing) {
    const origin = `http://127.0.0.1:${server.address().port}`
    void fetch(`${origin}/state`, { signal: AbortSignal.timeout(3000) }).then(async response => {
      await response.body?.cancel()
      if (response.ok && process.connected && !closing) process.send({ kind: "health", nonce: message.nonce, origin })
    }).catch(() => {})
  }
  else if (message?.kind === "stop") void stop()
  else if (message?.kind === "update" && typeof message.nonce === "string" && runtime && !closing) {
    const reply = result => { if (process.connected) process.send({ kind: "update", nonce: message.nonce, ...result }) }
    if (message.action === "cancel") { runtime.cancelUpdate(); reply({ ready: false }) }
    else if (message.action === "prepare") void runtime.prepareUpdate().then(result => reply({ ...result, ...(result.ready ? { head: runtime.world.head.toString() } : {}) })).catch(() => reply({ ready: false, reason: "Your agent could not prepare to restart." }))
  }
  else if (message?.kind === "boot" && !starting && !closing) {
    starting = boot(message.configuration)
    void starting.catch(error => {
      const code = error?.code === "runtime_incompatible" ? error.code : "runtime_start_failed"
      // Stack locations identify the failing layer without copying exception
      // messages, which may contain provider payloads or credentials.
      const frames = typeof error?.stack === "string" ? error.stack.split("\n").filter(line => /^\s+at /.test(line)).slice(0, 12).map(line => line.slice(0, 512)) : []
      require("node:fs").appendFileSync(join(message.configuration.directory, "startup.log"), JSON.stringify({ time: new Date().toISOString(), code, phase, frames, ...(code === "runtime_incompatible" ? { detail: error.message } : {}) }) + "\n", { mode: 0o600 })
      if (process.connected) process.send({ kind: "failed", code })
      void stop()
    })
  }
})
process.once("disconnect", stop)
process.once("SIGTERM", stop)
process.once("SIGINT", stop)
setInterval(() => { if (performance.now() - heartbeat > 10_000) void stop() }, 2000).unref()
