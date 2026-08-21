import { isAbsolute, join, relative, sep } from "node:path"
import { FileBytes, FileTape } from "./adapters/file-storage.ts"
import type { BlockReader } from "./tape/closure.ts"
import { Processor, restOf } from "./processor/processor.ts"
import { Port } from "./world/port.ts"
import { DISK_REGISTER, WORKSPACE_DIR, mirrorRing, mountDisk, provisionDisk, remounting, restoringBytes, ringFallback } from "./world/disk.ts"
import { loadDotEnv } from "./infra/env.ts"
import type { Model } from "./model/model.ts"
import { readCatalog } from "./model/catalog.ts"
import { assembleModel } from "./adapters/assemble.ts"
import { switchboard } from "./adapters/switchboard.ts"
import type { ToolWire } from "./processor/instructions.ts"
import { readToolWires } from "./world/tools.ts"
import { treeOf } from "./world/tree.ts"
import { DELIVER_WIRE, mountRoster, peerDeliver, peerIdentity, peerReturn, pullMail, rosterOf, rosterRemounting } from "./world/peer.ts"
import type { PeerSeat } from "./world/peer.ts"
import { SEND_WIRE, SWITCH_WIRE, monitorReturn, monitorSend, monitorSwitch } from "./monitor/monitor.ts"
import { WEB_SEARCH_WIRE, serperSearch } from "./adapters/serper.ts"
import { INLINE_LIMIT, RUN_WIRE, computerRun, sealedEnv } from "./world/computer.ts"
import { WEB_FETCH_WIRE, webFetch } from "./adapters/web-fetch.ts"
import { Processes, SPAWN_WIRE, STDIN_WIRE, STOP_WIRE, processSpawn, processStdin, processStop, reviveSessions } from "./world/processes.ts"
import { HostComputer, sealAvailable } from "./adapters/host-computer.ts"
import { hostClock } from "./adapters/host-clock.ts"
import { CLOCK_WIRE, clockRead } from "./world/clock.ts"
import type { Handler } from "./processor/instructions.ts"
import { TRAP_TABLE } from "./processor/instructions.ts"
import { logOf } from "./infra/log.ts"
import { WatchableTape } from "./server/watch.ts"
import { serve } from "./server/server.ts"

const log = logOf("berry")

/**
 * The composition root: env in, machine up, door open.
 *
 *   npx tsx berry/main.ts
 *
 *   BERRY_DIR     the machine's directory   (default: berry/.berry —
 *                 the tape, the plane, the peer key, the roster AND the
 *                 disk: one directory is one machine)
 *   BERRY_SEED    the boot image a new machine's disk is born from
 *                 (default: berry/seed)
 *   BERRY_MODEL   catalog model name        (default: gpt-4o-mini)
 *   BERRY_PORT    HTTP port                 (default: 8787)
 *   BERRY_BIND    bind address              (default: 127.0.0.1; 0.0.0.0 opens the LAN)
 *   BERRY_ORIGINS comma-separated extra allowed Origin values
 *   BERRY_BUDGET  cycles per slice before the supervisor cuts (default: 64)
 *   (the roster — the machines this one knows, by name and place — is
 *    the file peers.json beside the tape, read live: `peer.ts add`
 *    takes effect at once; never an env)
 *   BERRY_WORKSPACE  the computer's working directory (default: the
 *                 machine's own disk/workspace — the ring as a MOUNTED
 *                 sub-partition; the partition root is the operator's)
 *   BERRY_RUN_MS  wall-clock budget for one run gesture (default: 120000)
 *   BERRY_HTTP_MS wall-clock budget for one web-fetch/web-search (default: 30000)
 *   BERRY_STDIN_MS  budget for one stdin write into a standing process (default: 5000)
 *   BERRY_GRACE_MS  the TERM→KILL grace when a program is stopped (default: 2000)
 *   BERRY_INLINE_LIMIT  the inline ceiling in bytes — output beyond it rides the
 *                 byte plane as a descriptor (default: 65536)
 *   BERRY_SPAWN_WATCH_MS  launch watch before a spawn pair settles (default: 1000)
 *   BERRY_BLOB_MAX  the most bytes one poured payload may carry (default: 1 GiB)
 *   BERRY_SEAL    off refuses the filesystem seal knowingly (default: sealed
 *                 through bubblewrap when the host has it; a host without
 *                 it runs programs unsealed and the diary says so)
 */

loadDotEnv(join(import.meta.dirname, "..", ".env"))

const dir = process.env["BERRY_DIR"] ?? join(import.meta.dirname, ".berry")
const modelName = process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const port = Number(process.env["BERRY_PORT"] ?? 8787)
const bind = process.env["BERRY_BIND"] ?? "127.0.0.1"
const origins = (process.env["BERRY_ORIGINS"] ?? "").split(",").filter((held) => held !== "")
const budget = Number(process.env["BERRY_BUDGET"] ?? 64)
// the machine's own name among machines, minted at first power-on and
// living beside the tape — hand it to a peer's roster; and the ROSTER:
// the machines this one knows (peers.json beside the tape), read LIVE —
// the first reading is now, and a malformed roster refuses the boot
const identity = peerIdentity(dir)
const roster = rosterOf(dir)
const spawnWatchMs = Number(process.env["BERRY_SPAWN_WATCH_MS"] ?? 1000)
const runMs = Number(process.env["BERRY_RUN_MS"] ?? 120_000)
const httpMs = Number(process.env["BERRY_HTTP_MS"] ?? 30_000)
const stdinMs = Number(process.env["BERRY_STDIN_MS"] ?? 5000)
const graceMs = Number(process.env["BERRY_GRACE_MS"] ?? 2000)
const inlineLimit = Number(process.env["BERRY_INLINE_LIMIT"] ?? INLINE_LIMIT)

const catalog = readCatalog(join(import.meta.dirname, "catalog", "models.yaml"))

const tape = new WatchableTape(new FileTape(dir))
// the byte plane (§3): payloads beside the tape, one file per digest
// the lazy ring's plane: workspace payloads restore from the disk on
// first read by address — the eager mirror died of 102 ffmpeg frames
const bytes = restoringBytes(new FileBytes(join(dir, "blobs")))

// THE SEED LAW (world/disk.ts): the repo carries the SEED — the boot
// image; the machine's own disk lives INSIDE its directory, beside the
// tape and the plane, born from the seed at first power-on. One
// directory is one machine: erase it (dev:fresh) and the next start is
// a fresh copy of the seed; keep it and the machine's own edits — its
// rewritten prompts, its workspace — persist.
const seedDir = process.env["BERRY_SEED"] ?? join(import.meta.dirname, "seed")
const diskDir = join(dir, "disk")
if (provisionDisk(seedDir, diskDir)) console.log(`disk born from the seed at ${diskDir}`)

// the computer's one device instance. The workspace is the RING — the
// shared memory of both machines — but a SUB-partition of the disk:
// programs write disk/workspace/*, the remount rides the gesture, the
// model loads it by path; the partition ROOT stays the operator's, so a
// program's droppings (a live one once wrote package.json into the boot
// partition) land in the ring, never beside system.md. Environment is
// sealed with the catalog-derived deny list.
const workspace = process.env["BERRY_WORKSPACE"] ?? join(diskDir, WORKSPACE_DIR)
// the ring's mirror: `disk/…` spells the same files inside any shell
// command — one addressing vocabulary across both worlds
mirrorRing(diskDir, workspace)
// the ring's machine-side path, DERIVED from where the workspace really
// stands (never a spelled literal): a workspace outside the partition
// has no machine path, so the bare-name fallback simply does not seat
const ringRelative = relative(diskDir, workspace)
const ringPath =
  ringRelative !== "" && !ringRelative.startsWith("..") && !isAbsolute(ringRelative)
    ? [DISK_REGISTER, ...ringRelative.split(sep)].join("/")
    : undefined
const consumed = [...new Set([...catalog.providers.values()].map((held) => held.authEnv)), "SERPER_API_KEY"]
// THE FILESYSTEM SEAL (adapters/host-computer.ts): the machine's own
// directory — tape, plane, private key, roster — does not exist from
// inside a program; the ring is its one window. Bubblewrap when the host
// has it; otherwise the diary shouts and programs run unsealed — the
// operator's choice, never a silent one
const sealWanted = process.env["BERRY_SEAL"] !== "off"
const seal = sealWanted && sealAvailable() ? { hide: dir, show: [...new Set([diskDir, workspace])] } : undefined
if (sealWanted && seal === undefined) log.warn("ring_unsealed", { hint: "bubblewrap (bwrap) is not on this host — a program can read the machine's own directory, its private key included; install bubblewrap" })
const computer = new HostComputer({ workspace, env: sealedEnv(process.env, consumed), graceMs, ...(seal === undefined ? {} : { seal }) })
// the session manager seats after the port stands; the gestures reach it
// through the closure, first called long after both exist
let processes: Processes

// the ring rides every gesture at the computer AND the model's own look:
// a daemon moves the shared filesystem in ANSWER to a gesture (an MCP
// screenshot lands after the stdin that asked), so each of these
// refreshes the partition's closure with its own outcome
const ringed = (handler: Handler): Handler => rosterRemounting(remounting(handler, diskDir, bytes), roster)

// the peer road's seat: identity, roster, plane, ring, clocks — the
// instrument and the return program read one
const peerSeat: PeerSeat = { identity, roster, bytes, budgetMs: httpMs, clock: hostClock, ...(ringPath === undefined ? {} : { ring: ringPath }) }

// resident instruments: the wire lives WITH its handler — control rides
// the code, never the partition. The ring is content, writable by any
// run program (one rewrote disk/package.json on a live machine); a
// definition that gates seating is control and stays out of its reach.
// A seat without its key is not projected (a dead tool teaches nobody)
// and the diary says why.
const instruments: readonly Readonly<{ wire: ToolWire; seat: (env: Readonly<{ [key: string]: string | undefined }>) => Handler | undefined }>[] = [
  {
    wire: WEB_SEARCH_WIRE,
    seat: (env) => {
      const key = env["SERPER_API_KEY"]
      return key === undefined || key === "" ? undefined : serperSearch({ key, budgetMs: httpMs })
    },
  },
  // one GET, the page's own bytes — search finds, fetch reads; no key
  { wire: WEB_FETCH_WIRE, seat: () => webFetch({ bytes, inlineLimit, budgetMs: httpMs }) },
  // the clock (§8): a device of the world — the time of day read by
  // gesture, the reading landing as the pair (STORE CLOCK's road); the
  // same host clock stamps every word the world speaks through the port
  { wire: CLOCK_WIRE, seat: () => clockRead({ clock: hostClock }) },
  // the monitor's services (§13): extracodes — no key, no world; programs
  // over what the machine already hands a handler
  { wire: SWITCH_WIRE, seat: () => monitorSwitch },
  { wire: SEND_WIRE, seat: () => monitorSend },
  // the peer road (§8): deliver an input to another machine by name —
  // the port's own act on a far tape, a world instrument like run
  { wire: DELIVER_WIRE, seat: () => ringed(peerDeliver(peerSeat)) },
  // the computer (§8): the host as a device of the world. The workspace
  // IS the partition — one filesystem as the shared memory of both
  // machines (the ring: a program writes a file, the remount rides the
  // gesture, the model loads it by path); the tape and the plane stay
  // outside it. The child's environment is the host's minus every handle
  // the composition consumes — the deny list DERIVES from the catalog
  // (auth_env), never hand-enumerated
  { wire: RUN_WIRE, seat: () => ringed(computerRun({ computer, bytes, budgetMs: runMs, inlineLimit })) },
  // standing processes: the machine gains atoms, never protocols — an
  // MCP or ACP client is a program expressed over these three gestures
  { wire: SPAWN_WIRE, seat: () => ringed(processSpawn({ computer, plane: bytes, processes: () => processes, watchMs: spawnWatchMs })) },
  { wire: STDIN_WIRE, seat: () => ringed(processStdin({ processes: () => processes, budgetMs: stdinMs })) },
  { wire: STOP_WIRE, seat: () => ringed(processStop({ processes: () => processes })) },
]
const table: { [tool: string]: Handler } = { ...TRAP_TABLE }
// the model's LOOK at the ring refreshes it too: a file a daemon wrote
// asynchronously reads name_unknown ONCE — the failed look's own outcome
// carries the remount, and the same load once more sees it
// …and a bare file name falls to the ring's cwd before its fault stands
const bareLoad = TRAP_TABLE["load"] as Handler
table["load"] = ringed(ringPath === undefined ? bareLoad : ringFallback(bareLoad, ringPath))
const toolWires: ToolWire[] = []
for (const { wire, seat } of instruments) {
  const handler = seat(process.env)
  if (handler === undefined) {
    log.warn("tool_not_seated", { tool: wire.name, hint: "its key is not in the environment" })
    continue
  }
  table[wire.name] = handler
  toolWires.push(wire)
}
// the partition may declare user tools — a definition whose implementation
// also lives on the disk. None seat today: a definition without its
// capability is not projected, and the diary says why.
for (const wire of readToolWires(join(diskDir, "tools"))) {
  log.warn("tool_not_seated", { tool: wire.name, hint: "no executor for this definition" })
}
// the ONE decode memo is the processor's own reader: every organ that
// reads the tape beside it (the seat's sight, the switchboard, revival)
// reads through the machine built below — late-bound, first called long
// after it stands
let processor: Processor
const read: BlockReader = (hash) => processor.read(hash)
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
const model = switchboard({ pin: () => processor.state().registers.model, read, fallback, seat: seatOf })
// the monitor's rest program rides beside the budget: a called context's
// rest returns to its caller — the debt along the Wheeler edge (§13)
// …and a turn a peer's word woke that rests without answering returns
// to that peer — the same debt over the federation edge (world/peer.ts)
processor = new Processor(tape, model, table, budget, restOf(peerReturn(peerSeat), monitorReturn), { tap: (fault, detail) => log.warn(fault, detail) })
const berryPort = new Port(processor, hostClock)
processes = new Processes({ port: berryPort, plane: bytes, inlineLimit, clock: hostClock })

// power-on mounts the disk — the exchange is a closure (an unchanged
// disk costs nothing) and the registers write from its pins
const disk = mountDisk(processor, berryPort, diskDir, bytes)
console.log(`disk ${disk.root.slice(0, 18)}… — registers written from the mounted partition`)

// the catalog lands as a partition too: `load models` lists the seats,
// `bind model models/<name>` moves the compute organ next cycle
const seats = treeOf(Object.fromEntries([...catalog.models.keys()].map((name) => [name, name])))
berryPort.land(seats.drafts)
processor.writeRegisters([{ name: "models", block: seats.root }])

// the roster lands as a partition too: `load peers` lists the machines
// this one knows, `deliver { to: <name> }` speaks to one — the file beside
// the tape stays the truth (the door admits by it), the register is sight,
// refreshed with every gesture that looks at the ring
mountRoster(processor, berryPort, roster())

// power-on reconciles the standing sessions the way recovery reconciles
// the pairs (init's respawn): each power death is recorded in the exit
// vocabulary and the program relaunches as a new incarnation whose id is
// the revival record's own address
const revived = await reviveSessions({
  tape,
  read,
  registers: () => processor.state().registers,
  chain: () => processor.state().chain,
  bind: (name, block) => processor.writeRegisters([{ name, block }]),
  port: berryPort,
  plane: bytes,
  computer,
  processes: () => processes,
  watchMs: spawnWatchMs,
})
if (revived > 0) console.log(`revived ${revived} standing session(s) from the tape`)

// power-on continues what the tape owes — recovery pairs and resumed
// debts settle without waiting for the first knock on the door
void processor.settle().catch((error: unknown) => log.fault("settle_failed", { hint: String(error).slice(0, 300) }))

console.log(`peer identity ${identity.name} — knows ${Object.keys(roster()).length} machine(s)`)

const server = serve({
  processor,
  port: berryPort,
  tape,
  bytes,
  model: modelName,
  line: identity.name, // the record line: the machine's birth identity (§5.13)
  origins,
  roster, // the roster admits a signed bundle, live
  computer, // an attachment lands in the workspace as it delivers
  disk: diskDir, // GET /file serves a standing file by its disk/… path

  // the cap's default lives with the door; only an operator's word overrides
  ...(process.env["BERRY_BLOB_MAX"] === undefined ? {} : { blobCap: Number(process.env["BERRY_BLOB_MAX"]) }),
})
server.listen(port, bind, () => {
  console.log(`berry door: http://${bind}:${port} — model ${modelName}, tape ${dir}`)
})

// THE SYMMETRIC LINK (§8): for every relay the roster names (`via`),
// this machine opens the socket itself and pulls the mail left for it,
// pouring each letter into its own door — a machine behind a wall
// needs no place of its own
const stopMail = pullMail({ identity, roster, door: `http://127.0.0.1:${port}` })

// power-off ends every standing session's group — no daemon outlives its
// machine as an orphan (revival is the next floor; today's honesty is
// the TERM)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopMail()
    processes.suspendAll()
    process.exit(0)
  })
}
