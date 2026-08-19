import { join } from "node:path"
import { FileBytes, FileTape } from "../adapters/file-storage.ts"
import { readerOf } from "../machine/fold.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { mountDisk, remounting } from "../world/disk.ts"
import { loadDotEnv } from "../world/env.ts"
import type { Model } from "../model/model.ts"
import { readCatalog } from "../model/catalog.ts"
import { assembleModel } from "../adapters/assemble.ts"
import { switchboard } from "../adapters/switchboard.ts"
import { readToolWires } from "../world/tools.ts"
import { treeOf } from "../world/tree.ts"
import { peerIdentity } from "../world/peer.ts"
import { monitorSend, monitorSwitch } from "../world/monitor.ts"
import { serperSearch } from "../adapters/serper.ts"
import { INLINE_LIMIT, computerRun, sealedEnv } from "../world/computer.ts"
import { webFetch } from "../adapters/web-fetch.ts"
import { Processes, processSpawn, processStdin, processStop } from "../world/processes.ts"
import { HostComputer } from "../adapters/host-computer.ts"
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
 *   BERRY_PEERS   comma-separated trusted peer public keys (base64 SPKI)
 *   BERRY_WORKSPACE  the computer's working directory (default: the disk partition — the ring)
 *   BERRY_RUN_MS  wall-clock budget for one run gesture (default: 120000)
 *   BERRY_SPAWN_WATCH_MS  launch watch before a spawn pair settles (default: 1000)
 *   BERRY_BLOB_MAX  the most bytes one poured payload may carry (default: 1 GiB)
 */

loadDotEnv(join(import.meta.dirname, "..", "..", ".env"))

const dir = process.env["BERRY_DIR"] ?? join(import.meta.dirname, "..", ".berry")
const modelName = process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const port = Number(process.env["BERRY_PORT"] ?? 8787)
const bind = process.env["BERRY_BIND"] ?? "127.0.0.1"
const origins = (process.env["BERRY_ORIGINS"] ?? "").split(",").filter((held) => held !== "")
const budget = Number(process.env["BERRY_BUDGET"] ?? 64)
const peers = (process.env["BERRY_PEERS"] ?? "").split(",").map((held) => held.trim()).filter((held) => held !== "")

const catalog = readCatalog(join(import.meta.dirname, "..", "catalog", "models.yaml"))

const tape = new WatchableTape(new FileTape(dir))
// the byte plane (§3): payloads beside the tape, one file per digest
const bytes = new FileBytes(join(dir, "blobs"))

const diskDir = join(import.meta.dirname, "..", "disk")

// the computer's one device instance: workspace = the partition (the
// ring), environment sealed with the catalog-derived deny list
const workspace = process.env["BERRY_WORKSPACE"] ?? diskDir
const consumed = [...new Set([...catalog.providers.values()].map((held) => held.authEnv)), "SERPER_API_KEY"]
const computer = new HostComputer({ workspace, env: sealedEnv(process.env, consumed) })
// the session manager seats after the port stands; the gestures reach it
// through the closure, first called long after both exist
let processes: Processes

// user tools: the definition lives on the disk; the capability is a
// handler seated here by name — a definition without its capability is
// not projected (a dead tool teaches nobody) and the diary says why
const executors: Readonly<{ [name: string]: (env: Readonly<{ [key: string]: string | undefined }>) => Handler | undefined }> = {
  "web-search": (env) => {
    const key = env["SERPER_API_KEY"]
    return key === undefined || key === "" ? undefined : serperSearch({ key })
  },
  // one GET, the page's own bytes — search finds, fetch reads; no key
  "web-fetch": () => webFetch({ bytes, inlineLimit: INLINE_LIMIT }),
  // the monitor's services (§13): extracodes — no key, no world; programs
  // over what the machine already hands a handler
  switch: () => monitorSwitch(),
  send: () => monitorSend(),
  // the computer (§8): the host as a device of the world. The workspace
  // IS the partition — one filesystem as the shared memory of both
  // machines (the ring: a program writes a file, the remount rides the
  // gesture, the model loads it by path); the tape and the plane stay
  // outside it. The child's environment is the host's minus every handle
  // the composition consumes — the deny list DERIVES from the catalog
  // (auth_env), never hand-enumerated
  run: (env) => remounting(computerRun({ computer, bytes, budgetMs: Number(env["BERRY_RUN_MS"] ?? 120_000) }), diskDir, bytes),
  // standing processes: the machine gains atoms, never protocols — an
  // MCP or ACP client is a program expressed over these three gestures
  spawn: (env) => processSpawn({ computer, plane: bytes, processes: () => processes, watchMs: Number(env["BERRY_SPAWN_WATCH_MS"] ?? 1000) }),
  stdin: () => processStdin({ processes: () => processes }),
  stop: () => processStop({ processes: () => processes }),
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
const read = readerOf(tape)
// the seat's sight (§4): a model whose catalog entry reads images gets
// the plane's reader; assembly gates by modality — per seat
const vision = { read, bytes }
const fallback = assembleModel(catalog, modelName, process.env, toolWires, vision)
const seatOf = (name: string): Model | undefined => {
  try {
    return assembleModel(catalog, name, process.env, toolWires, vision)
  } catch (error) {
    log.warn("seat_refused", { name, hint: String(error).slice(0, 200) })
    return undefined
  }
}
// the switchboard (§5): the composition's one reader of the model pin —
// it closes over the machine built one line below; the first completion
// runs long after both stand
let machine: Machine
const model = switchboard({ pin: () => machine.state().registers.model, read, fallback, seat: seatOf })
machine = new Machine(tape, model, table, budget)
const berryPort = new Port(machine)
processes = new Processes({ port: berryPort, plane: bytes })

// power-on mounts the disk — the exchange is a closure (an unchanged
// disk costs nothing) and the registers write from its pins
const disk = mountDisk(machine, berryPort, diskDir, bytes)
console.log(`disk ${disk.root.slice(0, 18)}… — registers written from the mounted partition`)

// the catalog lands as a partition too: `load models` lists the seats,
// `bind model models/<name>` moves the compute organ next cycle
const seats = treeOf(Object.fromEntries([...catalog.models.keys()].map((name) => [name, name])))
berryPort.land(seats.drafts)
machine.writeRegisters([{ name: "models", block: seats.root }])

// power-on continues what the tape owes — recovery pairs and resumed
// debts settle without waiting for the first knock on the door
void machine.settle().catch((error: unknown) => log.fault("settle_failed", { hint: String(error).slice(0, 300) }))

// the machine's own name among machines: minted at first power-on,
// living beside the tape — hand it to a peer's BERRY_PEERS
const identity = peerIdentity(dir)
console.log(`peer identity ${identity.spki}`)

const server = serve({
  machine,
  port: berryPort,
  tape,
  bytes,
  model: modelName,
  origins,
  peers,
  // the cap's default lives with the door; only an operator's word overrides
  ...(process.env["BERRY_BLOB_MAX"] === undefined ? {} : { blobCap: Number(process.env["BERRY_BLOB_MAX"]) }),
})
server.listen(port, bind, () => {
  console.log(`berry door: http://${bind}:${port} — model ${modelName}, tape ${dir}`)
})

// power-off ends every standing session's group — no daemon outlives its
// machine as an orphan (revival is the next floor; today's honesty is
// the TERM)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    processes.suspendAll()
    process.exit(0)
  })
}
