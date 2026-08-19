import { join } from "node:path"
import { FileBytes, FileTape } from "../adapters/file-storage.ts"
import { readerOf } from "../machine/fold.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { mountDisk } from "../world/disk.ts"
import { loadDotEnv } from "../world/env.ts"
import { readCatalog } from "../model/catalog.ts"
import { assembleModel } from "../adapters/assemble.ts"
import { readToolWires } from "../world/tools.ts"
import { monitorSend, monitorSwitch } from "../world/monitor.ts"
import { serperSearch } from "../adapters/serper.ts"
import type { Handler } from "../machine/instructions.ts"
import { TRAP_TABLE } from "../machine/instructions.ts"
import { logOf } from "../infra/log.ts"
import { WatchableTape } from "./watch.ts"
import { serve } from "./server.ts"

const log = logOf("berry")

/**
 * The composition root: env in, machine up, door open.
 *
 *   npx tsx berry/server/main.ts
 *
 *   BERRY_DIR     tape directory            (default: berry/.berry)
 *   BERRY_MODEL   catalog model name        (default: gpt-4o-mini)
 *   BERRY_PORT    HTTP port                 (default: 8787)
 *   BERRY_BIND    bind address              (default: 127.0.0.1; 0.0.0.0 opens the LAN)
 *   BERRY_ORIGINS comma-separated extra allowed Origin values
 *   BERRY_BUDGET  cycles per slice before the supervisor cuts (default: 64)
 */

loadDotEnv(join(import.meta.dirname, "..", "..", ".env"))

const dir = process.env["BERRY_DIR"] ?? join(import.meta.dirname, "..", ".berry")
const modelName = process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const port = Number(process.env["BERRY_PORT"] ?? 8787)
const bind = process.env["BERRY_BIND"] ?? "127.0.0.1"
const origins = (process.env["BERRY_ORIGINS"] ?? "").split(",").filter((held) => held !== "")
const budget = Number(process.env["BERRY_BUDGET"] ?? 64)

const catalog = readCatalog(join(import.meta.dirname, "..", "catalog", "models.yaml"))

// user tools: the definition lives on the disk; the capability is a
// handler seated here by name — a definition without its capability is
// not projected (a dead tool teaches nobody) and the diary says why
const diskDir = join(import.meta.dirname, "..", "disk")
const executors: Readonly<{ [name: string]: (env: Readonly<{ [key: string]: string | undefined }>) => Handler | undefined }> = {
  "web-search": (env) => {
    const key = env["SERPER_API_KEY"]
    return key === undefined || key === "" ? undefined : serperSearch({ key })
  },
  // the monitor's services (§13): extracodes — no key, no world; programs
  // over what the machine already hands a handler
  switch: () => monitorSwitch(),
  send: () => monitorSend(),
}
const table: { [tool: string]: Handler } = { ...TRAP_TABLE }
const toolWires = []
for (const wire of readToolWires(join(diskDir, "tools"))) {
  const seat = executors[wire.name]
  const handler = seat === undefined ? undefined : seat(process.env)
  if (handler === undefined) {
    log.warn("tool_not_seated", { tool: wire.name, hint: seat === undefined ? "no executor for this definition" : "its key is not in the environment" })
    continue
  }
  table[wire.name] = handler
  toolWires.push(wire)
}

const tape = new WatchableTape(new FileTape(dir))
// the byte plane (§3): payloads beside the tape, one file per digest
const bytes = new FileBytes(join(dir, "blobs"))
// the seat's sight (§4): a model whose catalog entry reads images gets
// the plane's reader; assembly gates by modality
const model = assembleModel(catalog, modelName, process.env, toolWires, { read: readerOf(tape), bytes })
const machine = new Machine(tape, model, table, budget)
const berryPort = new Port(machine)

// power-on mounts the disk — the exchange is a closure (an unchanged
// disk costs nothing) and the registers write from its pins
const disk = mountDisk(machine, berryPort, diskDir)
console.log(`disk ${disk.root.slice(0, 18)}… — registers written from the mounted partition`)

// power-on continues what the tape owes — recovery pairs and resumed
// debts settle without waiting for the first knock on the door
void machine.settle().catch((error: unknown) => log.fault("settle_failed", { hint: String(error).slice(0, 300) }))

const server = serve({ machine, port: berryPort, tape, bytes, model: modelName, origins })
server.listen(port, bind, () => {
  console.log(`berry door: http://${bind}:${port} — model ${modelName}, tape ${dir}`)
})
