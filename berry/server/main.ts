import { join } from "node:path"
import { FileTape } from "../adapters/file-storage.ts"
import type { HeadId } from "../tape/block.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { seedFrom } from "../world/seed.ts"
import { deliverTermination, sweepDebts } from "../world/debt.ts"
import { loadDotEnv } from "../world/env.ts"
import { readCatalog } from "../model/catalog.ts"
import { assembleModel } from "../adapters/assemble.ts"
import { readToolWires } from "../world/tools.ts"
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
 */

loadDotEnv(join(import.meta.dirname, "..", "..", ".env"))

const dir = process.env["BERRY_DIR"] ?? join(import.meta.dirname, "..", ".berry")
const modelName = process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const port = Number(process.env["BERRY_PORT"] ?? 8787)
const bind = process.env["BERRY_BIND"] ?? "127.0.0.1"
const origins = (process.env["BERRY_ORIGINS"] ?? "").split(",").filter((held) => held !== "")

const catalog = readCatalog(join(import.meta.dirname, "..", "catalog", "models.yaml"))

// user tools: the definition lives on the seed disk; the capability is a
// handler seated here by name — a definition without its capability is
// not projected (a dead tool teaches nobody) and the diary says why
const seedDir = join(import.meta.dirname, "..", "seed")
const executors: Readonly<{ [name: string]: (env: Readonly<{ [key: string]: string | undefined }>) => Handler | undefined }> = {
  "web-search": (env) => {
    const key = env["SERPER_API_KEY"]
    return key === undefined || key === "" ? undefined : serperSearch({ key })
  },
}
const table: { [tool: string]: Handler } = { ...TRAP_TABLE }
const toolWires = []
for (const wire of readToolWires(join(seedDir, "tools"))) {
  const seat = executors[wire.name]
  const handler = seat === undefined ? undefined : seat(process.env)
  if (handler === undefined) {
    log.warn("tool_not_seated", { tool: wire.name, hint: seat === undefined ? "no executor for this definition" : "its key is not in the environment" })
    continue
  }
  table[wire.name] = handler
  toolWires.push(wire)
}

const model = assembleModel(catalog, modelName, process.env, toolWires)
const tape = new WatchableTape(new FileTape(dir))
const machine = new Machine(tape, model, table)
const berryPort = new Port(machine)

// the machine loads from its tape; power-on reads the seed directory —
// the boot disk — landing its closure (an unchanged seed costs nothing)
// and booting main from its pins on a virgin tape only
// the debt program (§6): a program over the tape — every terminated
// child's answer closure returns to its parent; the power-on sweep heals
// any crash between a close and its delivery (replay is a dedup no-op)
sweepDebts(machine, berryPort)
tape.watch((hash) => {
  const block = machine.read(hash)
  if (block !== undefined && block.body.kind === "result" && machine.headOf(block.head)?.status === "closed") {
    deliverTermination(machine, berryPort, block.head)
  }
})

const seed = seedFrom(machine, berryPort, "main" as HeadId, seedDir)
console.log(`seed ${seed.root.slice(0, 18)}… ${seed.booted ? "— main head powered on from the boot disk" : "landed; the tape already holds main"}`)

// power-on continues what the tape owes — recovery pairs and resumed
// debts settle without waiting for the first knock on the door
void machine.settle().catch((error: unknown) => log.fault("settle_failed", { hint: String(error).slice(0, 300) }))

const server = serve({ machine, port: berryPort, tape, model: modelName, origins })
server.listen(port, bind, () => {
  console.log(`berry door: http://${bind}:${port} — model ${modelName}, tape ${dir}`)
})
