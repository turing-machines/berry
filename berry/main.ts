import { isAbsolute, join, relative, sep } from "node:path"
import { FileBlobStore, FileTape } from "./adapters/file-storage.ts"
import type { BlockReader } from "./tape/closure.ts"
import { Processor } from "./processor/processor.ts"
import { idleHooks } from "./processor/policy.ts"
import { Port } from "./world/port.ts"
import { DISK_REGISTER, WORKSPACE_DIR, mirrorWorkspace, mountDisk, provisionDisk, remounting, lazyBlobStore, cwdFallback } from "./world/disk.ts"
import { loadDotEnv } from "./infra/env.ts"
import type { Model } from "./model/model.ts"
import { emitter } from "./model/model.ts"
import { readCatalog } from "./model/catalog.ts"
import { assembleModel } from "./adapters/assemble.ts"
import { switchboard } from "./adapters/switchboard.ts"
import type { ToolDefinition } from "./processor/handler.ts"
import { readToolDefinitions } from "./world/tools.ts"
import { treeOf } from "./world/tree.ts"
import { DELIVER_TOOL, mountRoster, peerDeliver, peerIdentity, peerReply, pullMail, rosterOf, rosterRemounting } from "./world/peer.ts"
import type { PeerDeps } from "./world/peer.ts"
import { ATTACH_TOOL, SEND_TOOL, SWITCH_TOOL, contextWindow, monitorAttach, monitorReturn, monitorSend, monitorSwitch } from "./monitor/monitor.ts"
import { dispatcherOf } from "./monitor/dispatch.ts"
import { WEB_SEARCH_TOOL, serperSearch } from "./adapters/serper.ts"
import { INLINE_LIMIT, RUN_TOOL, computerRun, scrubbedEnv } from "./world/computer.ts"
import { WEB_FETCH_TOOL, webFetch } from "./adapters/web-fetch.ts"
import { Processes, SPAWN_TOOL, STDIN_TOOL, STOP_TOOL, processSpawn, processStdin, processStop, respawnSessions } from "./world/processes.ts"
import { HostComputer, sandboxAvailable } from "./adapters/host-computer.ts"
import { hostClock } from "./adapters/host-clock.ts"
import { DATE_TOOL, dateRead } from "./world/clock.ts"
import type { Handler } from "./processor/handler.ts"
import { TRAP_TABLE } from "./processor/instructions.ts"
import { logOf } from "./infra/log.ts"
import { WatchableTape } from "./tape/watch.ts"
import { serve } from "./server/server.ts"

const log = logOf("berry")

/**
 * The composition root: env in, machine up, endpoint open.
 *
 *   npx tsx berry/main.ts
 *
 *   BERRY_DIR     the machine's directory   (default: berry/.berry —
 *                 the tape, the blob store, the peer key, the roster AND the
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
 *                 machine's own disk/workspace — the workspace as a MOUNTED
 *                 sub-partition; the partition root is the operator's)
 *   BERRY_RUN_MS  wall-clock budget for one run tool call (default: 120000)
 *   BERRY_HTTP_MS wall-clock budget for one web-fetch/web-search (default: 30000)
 *   BERRY_STDIN_MS  budget for one stdin write into a running process (default: 5000)
 *   BERRY_GRACE_MS  the TERM→KILL grace when a program is stopped (default: 2000)
 *   BERRY_INLINE_LIMIT  the inline ceiling in bytes — output beyond it rides the
 *                 blob store as a descriptor (default: 65536)
 *   BERRY_SPAWN_WATCH_MS  launch watch before a spawn pair settles (default: 1000)
 *   BERRY_BLOB_MAX  the most bytes one streamed payload may carry (default: 1 GiB)
 *   BERRY_SANDBOX    off refuses the filesystem sandbox knowingly (default: sandboxed
 *                 through bubblewrap when the host has it; a host without
 *                 it runs programs unsealed and the log says so)
 */

loadDotEnv(join(import.meta.dirname, "..", ".env"))

const dir = process.env["BERRY_DIR"] ?? join(import.meta.dirname, ".berry")
const modelName = process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const port = Number(process.env["BERRY_PORT"] ?? 8787)
const bind = process.env["BERRY_BIND"] ?? "127.0.0.1"
const origins = (process.env["BERRY_ORIGINS"] ?? "").split(",").filter((held) => held !== "")
const budget = Number(process.env["BERRY_BUDGET"] ?? 64)
// the machine's own name among machines, assigned at first power-on and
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
// the blob store (§3): payloads beside the tape, one file per digest
// the lazy workspace's blob store: workspace payloads restore from the disk on
// first read by address — the eager mirror died of 102 ffmpeg frames
const bytes = lazyBlobStore(new FileBlobStore(join(dir, "blobs")))

// THE SEED LAW (world/disk.ts): the repo carries the SEED — the boot
// image; the machine's own disk lives INSIDE its directory, beside the
// tape and the blob store, born from the seed at first power-on. One
// directory is one machine: erase it (dev:fresh) and the next start is
// a fresh copy of the seed; keep it and the machine's own edits — its
// rewritten prompts, its workspace — persist.
const seedDir = process.env["BERRY_SEED"] ?? join(import.meta.dirname, "seed")
const diskDir = join(dir, "disk")
if (provisionDisk(seedDir, diskDir)) console.log(`disk born from the seed at ${diskDir}`)

// the computer's one device instance. The workspace is the WORKSPACE — the
// shared memory of both machines — but a SUB-partition of the disk:
// programs write disk/workspace/*, the remount rides the tool call, the
// model loads it by path; the partition ROOT stays the operator's, so a
// program's droppings (a live one once wrote package.json into the boot
// partition) commit in the workspace, never beside system.md. Environment is
// scrubbed with the catalog-derived deny list.
const workspace = process.env["BERRY_WORKSPACE"] ?? join(diskDir, WORKSPACE_DIR)
// the workspace's mirror: `disk/…` writes the same files inside any shell
// command — one addressing vocabulary across both worlds
mirrorWorkspace(diskDir, workspace)
// the workspace's machine-side path, DERIVED from where the workspace really
// stands (never a written literal): a workspace outside the partition
// has no machine path, so the bare-name fallback simply does not model
const workspaceRelative = relative(diskDir, workspace)
const workspacePath =
  workspaceRelative !== "" && !workspaceRelative.startsWith("..") && !isAbsolute(workspaceRelative)
    ? [DISK_REGISTER, ...workspaceRelative.split(sep)].join("/")
    : undefined
const consumed = [...new Set([...catalog.providers.values()].map((held) => held.authEnv)), "SERPER_API_KEY"]
// THE FILESYSTEM SEAL (adapters/host-computer.ts): the machine's own
// directory — tape, blob store, private key, roster — does not exist from
// inside a program; the workspace is its one window. Bubblewrap when the host
// has it; otherwise the log shouts and programs run unsealed — the
// operator's choice, never a silent one
const sandboxWanted = process.env["BERRY_SANDBOX"] !== "off"
const sandbox = sandboxWanted && sandboxAvailable() ? { hide: dir, show: [...new Set([diskDir, workspace])] } : undefined
if (sandboxWanted && sandbox === undefined) log.warn("workspace_unsandboxed", { hint: "bubblewrap (bwrap) is not on this host — a program can read the machine's own directory, its private key included; install bubblewrap" })
const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, consumed), graceMs, ...(sandbox === undefined ? {} : { sandbox }) })
// the session manager models after the port stands; the tool calls reach it
// through the closure, first called long after both exist
let processes: Processes

// the workspace rides every tool call at the computer AND the model's own look:
// a daemon moves the shared filesystem in ANSWER to a tool call (an MCP
// screenshot commits after the stdin that asked), so each of these
// refreshes the partition's closure with its own outcome
const withWorkspace = (handler: Handler): Handler => rosterRemounting(remounting(handler, diskDir, bytes), roster)

// the peer road's model: identity, roster, blob store, workspace, clocks — the
// tool and the return program read one
const peerDeps: PeerDeps = { identity, roster, bytes, budgetMs: httpMs, clock: hostClock, ...(workspacePath === undefined ? {} : { cwd: workspacePath }) }

// resident tools: the wire lives WITH its handler — control rides
// the code, never the partition. The workspace is content, writable by any
// run program (one rewrote disk/package.json on a live machine); a
// definition that gates configuring is control and stays out of its reach.
// A model without its key is not projected (a dead tool states nobody)
// and the log says why.
const tools: readonly Readonly<{ tool: ToolDefinition; handler: (env: Readonly<{ [key: string]: string | undefined }>) => Handler | undefined }>[] = [
  {
    tool: WEB_SEARCH_TOOL,
    handler: (env) => {
      const key = env["SERPER_API_KEY"]
      return key === undefined || key === "" ? undefined : serperSearch({ key, budgetMs: httpMs })
    },
  },
  // one GET, the page's own bytes — search finds, fetch reads; no key
  { tool: WEB_FETCH_TOOL, handler: () => webFetch({ bytes, inlineLimit, budgetMs: httpMs }) },
  // the clock (§8): a device of the world — the time of day read by
  // tool call, the reading returns as the result (STORE CLOCK's road); the
  // same host clock timestamps every message the world speaks through the port
  { tool: DATE_TOOL, handler: () => dateRead({ clock: hostClock }) },
  // the monitor's services (§13): extracodes — no key, no world; programs
  // over what the machine already hands a handler
  { tool: SWITCH_TOOL, handler: () => monitorSwitch },
  { tool: ATTACH_TOOL, handler: () => monitorAttach },
  { tool: SEND_TOOL, handler: () => monitorSend },
  // the peer road (§8): deliver an input to another machine by name —
  // the port's own act on a far tape, a world tool like run
  { tool: DELIVER_TOOL, handler: () => withWorkspace(peerDeliver(peerDeps)) },
  // the computer (§8): the host as a device of the world. The workspace
  // IS the partition — one filesystem as the shared memory of both
  // machines (the workspace: a program writes a file, the remount rides the
  // tool call, the model loads it by path); the tape and the blob store stay
  // outside it. The child's environment is the host's minus every handle
  // the composition consumes — the deny list DERIVES from the catalog
  // (auth_env), never hand-enumerated
  { tool: RUN_TOOL, handler: () => withWorkspace(computerRun({ computer, bytes, budgetMs: runMs, inlineLimit })) },
  // running processes: the machine gains atoms, never protocols — an
  // MCP or ACP client is a program expressed over these three tool calls
  { tool: SPAWN_TOOL, handler: () => withWorkspace(processSpawn({ computer, blobs: bytes, processes: () => processes, watchMs: spawnWatchMs })) },
  { tool: STDIN_TOOL, handler: () => withWorkspace(processStdin({ processes: () => processes, budgetMs: stdinMs })) },
  { tool: STOP_TOOL, handler: () => withWorkspace(processStop({ processes: () => processes })) },
]
const table: { [tool: string]: Handler } = { ...TRAP_TABLE }
// the model's LOOK at the workspace refreshes it too: a file a daemon wrote
// asynchronously reads name_unknown ONCE — the failed look's own outcome
// carries the remount, and the same load once more sees it
// …and a bare file name falls to the workspace's cwd before its fault stands
const bareLoad = TRAP_TABLE["load"] as Handler
table["load"] = withWorkspace(workspacePath === undefined ? bareLoad : cwdFallback(bareLoad, workspacePath))
const toolDefinitions: ToolDefinition[] = []
for (const { tool, handler } of tools) {
  const configured = handler(process.env)
  if (configured === undefined) {
    log.warn("tool_not_configured", { tool: tool.name, hint: "its key is not in the environment" })
    continue
  }
  table[tool.name] = configured
  toolDefinitions.push(tool)
}
// the partition may declare user tools — a definition whose implementation
// also lives on the disk. None model today: a definition without its
// capability is not projected, and the log says why.
for (const tool of readToolDefinitions(join(diskDir, "tools"))) {
  log.warn("tool_not_configured", { tool: tool.name, hint: "no executor for this definition" })
}
// the ONE decode memo is the processor's own reader: every organ that
// reads the tape beside it (the model's vision, the switchboard, respawn)
// reads through the machine built below — late-bound, first called long
// after it stands
let processor: Processor
const read: BlockReader = (hash) => processor.read(hash)
// the model's vision (§4): a model whose catalog entry reads images gets
// the blob store's reader; assembly gates by modality — per model
const vision = { read, bytes }
// THE TRANSIENT: every model's pass in flight fans out to the endpoint
// (GET /stream) — provisional, never a commit path; the record is
// what the step appends
const stream = emitter()
const fallback = assembleModel(catalog, modelName, process.env, toolDefinitions, vision, stream.emit)
const backendOf = (name: string): Model | undefined => {
  try {
    return assembleModel(catalog, name, process.env, toolDefinitions, vision, stream.emit)
  } catch (error) {
    log.warn("backend_refused", { name, hint: String(error).slice(0, 200) })
    return undefined
  }
}
// the switchboard (§5): the composition's one reader of the model register —
// it closes over the machine built one line below; the first completion
// runs long after both stand
const model = switchboard({ register: () => processor.state().registers.model, read, fallback, backend: backendOf })
// the monitor's idle hook rides beside the budget: a called context's
// idling returns it to its caller — the pending work along the Wheeler edge (§13)
// …and a turn a peer's message woke that idles without answering returns
// to that peer — the same pending work over the federation edge (world/peer.ts)
// THE POLICY (§6, §13; processor/policy.ts): the supervisor's slice, the
// idle acts (the monitor's return, the peer's reply) and its ear, the
// telemetry — installed into the processor by the composition, the way OS/360
// installed its vectors and timer values. The telemetry fans out: the log hears
// every fault (a drain that threw at fault level, the rest as warnings) and
// the transient carries it to whoever watches — a carrier backoff is what
// the machine is doing now
processor = new Processor(tape, model, table, {
  budget,
  idle: idleHooks(peerReply(peerDeps), monitorReturn),
  window: contextWindow,
  // the dispatcher (§13, MVT): attached threads run beside the base —
  // schedule, queue slices and end-of-task all derive from the tape
  dispatch: dispatcherOf(),
  telemetry: (fault, detail) => {
    ;(fault === "drain_failed" ? log.fault : log.warn)(fault, detail)
    stream.emit({ kind: "fault", fault, detail })
  },
})
// THE TAPE ACTIVATES (§6): the tape is watchable, so the processor takes
// its look from every committed write by construction — no route, no
// program, no line here remembers to wake the machine
const berryPort = new Port(processor, hostClock)
processes = new Processes({ port: berryPort, blobs: bytes, inlineLimit, clock: hostClock })

// power-on mounts the disk — the exchange is a closure (an unchanged
// disk costs nothing) and the registers write from its control registers
const disk = mountDisk(processor, berryPort, diskDir, bytes)
console.log(`disk ${disk.root.slice(0, 18)}… — registers written from the mounted partition`)

// the catalog commits as a partition too: `load models` lists the models,
// `bind model models/<name>` moves the compute organ next cycle
const catalogTree = treeOf(Object.fromEntries([...catalog.models.keys()].map((name) => [name, name])))
berryPort.commit(catalogTree.drafts)
processor.writeRegisters([{ name: "models", block: catalogTree.root }])

// the roster commits as a partition too: `load peers` lists the machines
// this one knows, `deliver { to: <name> }` speaks to one — the file beside
// the tape stays the truth (the endpoint admits by it), the register is a view,
// refreshed with every tool call that looks at the workspace
mountRoster(processor, berryPort, roster())

// power-on reconciles the running sessions the way recovery reconciles
// the results (init's respawn): each power death is recorded in the exit
// vocabulary and the program relaunches as a new incarnation whose id is
// the respawn record's own address
const respawned = await respawnSessions({
  tape,
  read,
  registers: () => processor.state().registers,
  chain: () => processor.state().chain,
  bind: (name, block) => processor.writeRegisters([{ name, block }]),
  port: berryPort,
  blobs: bytes,
  computer,
  processes: () => processes,
  watchMs: spawnWatchMs,
})
if (respawned > 0) console.log(`respawned ${respawned} running session(s) from the tape`)

// power-on continues the outstanding work — recovery results and resumed
// turns drain without waiting for the first knock on the endpoint
void processor.drain().catch((error: unknown) => log.fault("drain_failed", { hint: String(error).slice(0, 300) }))

console.log(`peer identity ${identity.name} — knows ${Object.keys(roster()).length} machine(s)`)

const server = serve({
  processor,
  port: berryPort,
  tape,
  bytes,
  model: modelName,
  machineId: identity.name, // the record line: the machine's birth identity (§5.13)
  origins,
  roster, // the roster admits a signed bundle, live
  computer, // an attachment is written into the workspace as it delivers
  disk: diskDir, // GET /file serves a stored file by its disk/… path
  stream, // GET /stream: the pass in flight, provisional

  // the cap's default lives with the endpoint; only an operator's word overrides
  ...(process.env["BERRY_BLOB_MAX"] === undefined ? {} : { blobCap: Number(process.env["BERRY_BLOB_MAX"]) }),
})
server.listen(port, bind, () => {
  console.log(`berry endpoint: http://${bind}:${port} — model ${modelName}, tape ${dir}`)
})

// THE SYMMETRIC LINK (§8): for every relay the roster names (`via`),
// this machine opens the socket itself and pulls the mail left for it,
// streaming each message into its own endpoint — a machine behind a wall
// needs no place of its own
const stopMail = pullMail({ identity, roster, endpoint: `http://127.0.0.1:${port}` })

// power-off ends every running session's group — no daemon outlives its
// machine as an orphan (respawn is the next floor; today's honesty is
// the TERM)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopMail()
    processes.suspendAll()
    process.exit(0)
  })
}
