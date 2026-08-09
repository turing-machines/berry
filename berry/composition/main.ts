import { join } from "node:path"
import { CODEC } from "../core/codec.ts"
import { FileBlobs } from "../adapters/storage/file-blobs.ts"
import { FileRecords } from "../adapters/storage/file-records.ts"
import { OpenAiChatLlm } from "../adapters/llm/openai-chat.ts"
import { LogHub } from "../adapters/log/console-hub.ts"
import { HostComputer } from "../adapters/computer/host.ts"
import { FileBridge } from "../adapters/computer/file-bridge.ts"
import { LineBridge } from "../adapters/computer/line-bridge.ts"
import { COMPUTER_CAPABILITY, SystoolTable } from "../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../machine/systools.ts"
import { computerSystools } from "../machine/computer-systools.ts"
import { ProcessManager } from "../machine/process-manager.ts"
import { Machine } from "../machine/machine.ts"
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
  // §18.2: the composition redactor — built from the secrets composition
  // holds, applied to every rendered line; §18.4: LOG dials the levels.
  const hub = new LogHub({
    ...(process.env["LOG"] === undefined ? {} : { levels: process.env["LOG"] }),
    ...(process.env["LOG_FORMAT"] === "json" ? { format: "json" as const } : {}),
    redact: (line) => (apiKey === undefined ? line : line.split(apiKey).join("•••")),
  })
  const berryLog = hub.channel("berry")
  if (model === undefined || apiKey === undefined) {
    berryLog.error("boot refused", { expected: "BERRY_MODEL and OPENROUTER_API_KEY (or OPENAI_API_KEY)" })
    process.exitCode = 1
    return
  }
  const baseURL =
    process.env["BERRY_BASE_URL"] ?? (process.env["OPENROUTER_API_KEY"] !== undefined ? "https://openrouter.ai/api/v1" : undefined)
  const provider = baseURL === undefined ? "openai" : "openrouter"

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
    graceMs: 2000,
    wake: (head) => machine.wake(head),
    log: hub.channel("machine.process"),
  })
  machine = new Machine({
    records,
    blobs,
    llm: new OpenAiChatLlm({ apiKey, ...(baseURL === undefined ? {} : { baseURL }), log: hub.channel(`llm.${provider}`) }),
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
  })
  await machine.start()

  const port = Number(process.env["PORT"] ?? 4400)
  const http = await startHttp({ records, blobs, machine, port, log: hub.channel("server.http") })
  berryLog.info("listening", { url: `http://127.0.0.1:${http.port}` })
  console.log(`berry listening on http://127.0.0.1:${http.port}`)
}

if (process.argv[1]?.endsWith("main.ts")) {
  void run()
}
