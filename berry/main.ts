import { join } from "node:path"
import { loadDotEnv } from "./infra/env.ts"
import { logOf } from "./infra/log.ts"
import { emitter } from "./model/model.ts"
import { addressOf } from "./processor/address.ts"
import { bundleFileOf, openMachine, optionsOfEnv } from "./machine.ts"
import { serve } from "./server/server.ts"

const log = logOf("berry")

/**
 * The composition root: env in, machine up, endpoint open.
 *
 *   npx tsx berry/main.ts
 *
 *   BERRY_DIR       the machine's directory (default: berry/.berry — the
 *                   tape, the leaf store and the durable root: one directory
 *                   is one machine; the machine has no disk)
 *   BERRY_IMAGE     the bundle file the machine starts from — a closure,
 *                   folded outside the machine (scripts/bundle.ts fold);
 *                   unset: the bare genesis
 *   BERRY_MODEL     catalog model name        (default: gpt-4o-mini)
 *   BERRY_PORT      HTTP port                 (default: 8787)
 *   BERRY_BIND      bind address              (default: 127.0.0.1; 0.0.0.0 opens the LAN)
 *   BERRY_ORIGINS   comma-separated extra allowed Origin values
 *   BERRY_BUDGET    steps per run before the watchdog cuts (default: 64)
 *   BERRY_HTTP_MS   wall-clock budget for one web-fetch/web-search (default: 30000)
 *   BERRY_INLINE_LIMIT  the inline ceiling in bytes — a fetched body beyond it
 *                   rides the leaf store as a descriptor (default: 65536)
 *   BERRY_BLOB_MAX  the most bytes one streamed payload may carry (default: 1 GiB)
 *   SERPER_API_KEY  enables web-search; without it the tool is not declared
 */

loadDotEnv(join(import.meta.dirname, "..", ".env"))

const { imagePath, ...options } = optionsOfEnv(process.env, import.meta.dirname)
const port = Number(process.env["BERRY_PORT"] ?? 8787)
const bind = process.env["BERRY_BIND"] ?? "127.0.0.1"
const origins = (process.env["BERRY_ORIGINS"] ?? "").split(",").filter((held) => held !== "")

// THE TRANSIENT: the model's pass in flight fans out to the endpoint (GET /stream) — provisional, never a commit path
const stream = emitter()
const machine = await openMachine({
  ...options,
  ...(imagePath === undefined ? {} : { image: bundleFileOf(imagePath) }),
  listener: stream.emit,
  onFault: (error) => log.fault("run_failed", { hint: String(error).slice(0, 300) }),
})
for (const held of machine.missing) log.warn("tool_not_configured", held)
const { tape, processor, port: berryPort } = machine
console.log(`machine ${addressOf(berryPort.registers.tag)} at ${addressOf(berryPort.registers.head)} (${berryPort.boot}) — image ${machine.image === undefined ? "none (bare genesis)" : addressOf(machine.image)}, tools ${processor.deps.tools.map((tool) => tool.name).join(", ")}`)

const server = serve({
  processor,
  port: berryPort,
  tape,
  model: options.modelName,
  origins,
  stream,
  ...(process.env["BERRY_BLOB_MAX"] === undefined ? {} : { blobCap: Number(process.env["BERRY_BLOB_MAX"]) }),
})
server.listen(port, bind, () => {
  console.log(`berry endpoint: http://${bind}:${port} — model ${options.modelName}, tape ${options.dir}`)
})

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => process.exit(0))
}
