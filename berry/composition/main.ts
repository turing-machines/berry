import { join } from "node:path"
import { CODEC } from "../core/codec.ts"
import { FileBlobs } from "../adapters/storage/file-blobs.ts"
import { FileRecords } from "../adapters/storage/file-records.ts"
import { OpenAiChat } from "../adapters/model/openai/chat.ts"
import { OpenRouterChat } from "../adapters/model/openrouter/chat.ts"
import { LogHub } from "../adapters/log/console-hub.ts"
import { HostComputer } from "../adapters/computer/host.ts"
import { FileBridge } from "../adapters/computer/file-bridge.ts"
import { LineBridge } from "../adapters/computer/line-bridge.ts"
import { COMPUTER_CAPABILITY, SystoolTable } from "../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../machine/systools.ts"
import { computerSystools } from "../machine/computer-systools.ts"
import { ProcessManager } from "../machine/process-manager.ts"
import { Machine } from "../machine/machine.ts"
import { buildRedactor } from "./redactor.ts"
import { loadSeedImage } from "./seed.ts"
import { boot } from "./boot.ts"
import { startHttp } from "../server/http.ts"

/**
 * The composition entrypoint (§19.3): adapters, secrets, authority and
 * fixed operational limits are supplied here and only here — none of it
 * is portable graph state.
 *
 * Environment: BERRY_DIR (seed/ and .berry/ live under it), BERRY_MODEL,
 * OPENROUTER_API_KEY or OPENAI_API_KEY, BERRY_BASE_URL, PORT.
 */
export const run = async (): Promise<void> => {
  const dir = process.env["BERRY_DIR"] ?? "."
  const model = process.env["BERRY_MODEL"]
  const apiKey = process.env["OPENROUTER_API_KEY"] ?? process.env["OPENAI_API_KEY"]
  // §18.2/§11.16: the one composition redactor — built from every
  // credential-shaped environment value, passed to each door a live
  // value could cross: log lines, process frames entering the record,
  // the composed ModelContext leaving for a provider.
  const redactor = buildRedactor(process.env)
  // §18.4: LOG dials the levels.
  const hub = new LogHub({
    ...(process.env["LOG"] === undefined ? {} : { levels: process.env["LOG"] }),
    ...(process.env["LOG_FORMAT"] === "json" ? { format: "json" as const } : {}),
    redact: (line) => redactor.text(line),
  })
  const berryLog = hub.channel("berry")
  if (model === undefined || apiKey === undefined) {
    berryLog.error("boot refused", { expected: "BERRY_MODEL and OPENROUTER_API_KEY (or OPENAI_API_KEY)" })
    process.exitCode = 1
    return
  }
  // §17.1: the key names the provider, the provider names the adapter —
  // OpenRouter's model-zoo absorbers never ride along to api.openai.com.
  const provider = process.env["OPENROUTER_API_KEY"] !== undefined ? "openrouter" : "openai"
  const baseURL = process.env["BERRY_BASE_URL"]

  const blobs = await FileBlobs.open(join(dir, ".berry", "blobs"))
  const records = await FileRecords.open(join(dir, ".berry", "records"), blobs)
  const table = SystoolTable.build(new Set([COMPUTER_CAPABILITY]))
  await boot(records, await loadSeedImage(join(dir, "seed")))
  berryLog.info("booted", { dir })

  // §11.3: the host Computer operates inside a configured workspace;
  // §11.6: composition supplies newline framing; §7.5: delivery wakes.
  let machine: Machine
  const manager = new ProcessManager({
    records,
    blobs,
    computer: new HostComputer({ workspace: join(dir, ".berry", "workspace") }), // everything machine-lived stays under .berry
    bridge: (kind) => (kind === "file" ? new FileBridge() : new LineBridge()), // §11.7: the boundary selects the framing
    wake: (head) => machine.wake(head),
    log: hub.channel("machine.process"),
    redact: redactor, // §11.16: a secret value never becomes a block
  })
  machine = new Machine({
    records,
    blobs,
    model:
      provider === "openrouter"
        ? new OpenRouterChat({ apiKey, ...(baseURL === undefined ? {} : { baseURL }), log: hub.channel("model.openrouter") })
        : new OpenAiChat({ apiKey, ...(baseURL === undefined ? {} : { baseURL }), log: hub.channel("model.openai") }),
    config: { model: { provider, model } },
    table,
    handlers: { ...SYSTOOL_HANDLERS, ...computerSystools(manager, blobs) },
    manager,
    toolProcessBudgetMs: 60_000, // §11.12: a Computer-backed call detaches here
    passCallLimit: 16, // §17 Priors 5: overflow lands as one inert record
    walls: { silenceMs: 60_000, progressMs: 180_000 },
    budget: { max: 400_000, sizeOf: (block) => CODEC.text(block.payload).length },
    baseDelayMs: 1000,
    log: hub.channel("machine.step"),
    schedulerLog: hub.channel("machine.scheduler"),
    redact: redactor, // §11.16: no ModelContext carries a secret value
  })
  await machine.start()

  const port = Number(process.env["PORT"] ?? 4400)
  const origins = process.env["BERRY_ORIGINS"]
  const http = await startHttp({
    records,
    blobs,
    machine,
    port,
    redact: redactor, // §12.2: scrubbed at the door
    ...(origins === undefined ? {} : { allowedOrigins: origins.split(",") }),
    log: hub.channel("server.http"),
  })
  berryLog.info("listening", { url: `http://127.0.0.1:${http.port}` })
  console.log(`berry listening on http://127.0.0.1:${http.port}`)

  // §18.3 shutdown: the door closes, children end under the lifetime
  // signal, the log releases its lock — the record needs nothing said;
  // boot recovery is the other half of this gesture.
  const shutdown = async (signalName: string): Promise<void> => {
    berryLog.info("shutdown", { signal: signalName })
    await http.close().catch(() => undefined)
    manager.shutdown()
    await records.close().catch(() => undefined)
    process.exit(0)
  }
  process.once("SIGINT", () => void shutdown("SIGINT"))
  process.once("SIGTERM", () => void shutdown("SIGTERM"))
}

if (process.argv[1]?.endsWith("main.ts")) {
  void run()
}
