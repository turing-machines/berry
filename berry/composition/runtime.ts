import { existsSync, readFileSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { dirname, join, relative, resolve } from "node:path"
import { FileEpochs } from "../adapters/file-storage.ts"
import { FileSystem } from "../adapters/file-system.ts"
import type { Address } from "../memory/address.ts"
import { INLINE_BYTES } from "../memory/quote.ts"
import { HostClock } from "../adapters/host-clock.ts"
import { HostComputer, SANDBOX_WORKSPACE } from "../adapters/host-computer.ts"
import { RecallTool } from "../adapters/recall.ts"
import { ModelAssembler } from "../adapters/assemble.ts"
import { WebSearch } from "../adapters/serper.ts"
import { WebFetch } from "../adapters/web-fetch.ts"
import { Environment } from "../infra/env.ts"
import { LogConfig, Logger, StderrSink } from "../infra/log.ts"
import { Machine, type ModelAssembly } from "../machine.ts"
import { Bundle } from "../memory/bundle.ts"
import type { Content } from "../memory/block.ts"
import { Memory } from "../memory/memory.ts"
import { ModelCatalog, REASONING_EFFORTS } from "../model/catalog.ts"
import type { ReasoningEffort } from "../model/catalog.ts"
import { EffortGovernor } from "./governor.ts"
import { ModelEvents } from "../model/model.ts"
import { DeadlineMonitor } from "../world/monitor.ts"
import { Clock } from "../world/clock.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { FileGraph, FileTools, mediaTypeOf } from "../world/files.ts"
import { ComputerSessions } from "../world/process.ts"
import { Deliver, PeerDoor, Peers, ROSTER_FILE, peerIdentity, rosterOf } from "../world/peer.ts"
import { World } from "../world/port.ts"
import type { Tool } from "../world/tool.ts"
import { Tools } from "../world/tool.ts"
import { seedBundle } from "./seed.ts"
import type { Resources } from "../processor/port.ts"

const ROOT = join(import.meta.dirname, "..")

/** THE RESOURCE KNOBS: the operator's numbers for the declared table (§12),
 * one environment word per flow or capacity. An unset word declares no
 * wall; BERRY_BUDGET (steps) alone has a default, the run's own patience. */
const RESOURCE_KNOBS: Readonly<Record<keyof Resources, string>> = {
  steps: "BERRY_BUDGET",
  tokens: "BERRY_TOKENS",
  acts: "BERRY_ACTS",
  deadlineS: "BERRY_DEADLINE_S",
  slots: "BERRY_SLOTS",
  frames: "BERRY_FRAMES",
  depth: "BERRY_DEPTH",
  sessions: "BERRY_SESSIONS",
}

/** A resource number is a non-negative safe integer or absent. */
export const resourceNumber = (name: string, value: unknown): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined
  const held = typeof value === "string" ? Number(value) : value
  if (!Number.isSafeInteger(held) || (held as number) < 0) throw new Error(`${name}: expected a non-negative integer`)
  return held as number
}

/** THE PROJECTION IDENTITY: the content hash of the compiler's source
 * closure — `processor/compile.ts` and every module it reaches through its
 * relative imports, transitively. The declaration names it, it does not
 * store it: the logical context a cycle saw is reconstructible from the
 * record and the sources the identity names; a changed closure is a
 * changed assembly. Sources outside the closure change nothing here. */
const projectionIdentity = (): string => {
  const sources = new Map<string, Buffer>()
  const visit = (file: string): void => {
    if (sources.has(file)) return
    const bytes = readFileSync(file)
    sources.set(file, bytes)
    for (const match of bytes.toString("utf8").matchAll(/from\s+"(\.[^"]+)"/g)) visit(resolve(dirname(file), match[1] as string))
  }
  visit(join(ROOT, "processor", "compile.ts"))
  const hash = createHash("sha256")
  for (const file of [...sources.keys()].sort()) hash.update(relative(ROOT, file)).update("\0").update(sources.get(file) as Buffer).update("\0")
  return `sha256:${hash.digest("hex")}`
}

/** The host a loopback client dials to reach a server bound at `bind`:
 * a wildcard bind answers on loopback, a bare IPv6 literal needs brackets. */
const doorHostOf = (bind: string): string =>
  bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "[::1]" : bind.includes(":") && !bind.startsWith("[") ? `[${bind}]` : bind

export type CompositionFeatures = Readonly<{
  /** The application really attaches BerryServer to this composition. */
  viewServer?: true
}>

/** The one authority that turns host configuration into a running World. */
export class Composition {
  readonly environment: Environment
  readonly logger: Logger
  readonly events: ModelEvents
  /** The catalog's names — what the operator may move the machine onto. */
  readonly models: readonly string[]
  readonly #assemble: (name: string) => ModelAssembly
  readonly semanticIndex: Readonly<{ url: string; directory: string; port?: number; embedUrl?: string }> | undefined
  /** Where the server listens (BERRY_BIND, BERRY_PORT) and the one URL a
   * loopback client — the pane drive wire, the indexer — dials to reach it. */
  readonly bind: string
  readonly port: number
  readonly door: string
  readonly world: World
  /** the peer door's admission (§12) — present when the roster file stands */
  readonly peers: PeerDoor | undefined
  /** THE SEED DIRECTORY (BERRY_SEED): the namespace's source outside the
   * machine, read at every power-on and grown by installation; absent when
   * BERRY_BUNDLE fixes the namespace to one exported closure. */
  readonly #seed: FileSystem | undefined
  readonly #graph: FileGraph
  /** THE RESOURCE TABLE the assembly declares — the standing numbers,
   * moved only by the operator's declaration act. */
  #resources: Resources

  constructor(values: Readonly<Record<string, string | undefined>>, argument?: Content, features: CompositionFeatures = {}) {
    this.environment = new Environment(values)
    this.environment.load(join(ROOT, "..", ".env"))
    this.logger = new Logger("berry", new LogConfig(this.environment.get("LOG")), new StderrSink(this.environment.get("LOG_FILE")))
    this.events = new ModelEvents()
    const modelName = this.environment.get("BERRY_MODEL") ?? "gpt-4o-mini"
    this.bind = this.environment.get("BERRY_BIND") ?? "127.0.0.1"
    this.port = this.environment.integer("BERRY_PORT", 8787)
    this.door = `http://${doorHostOf(this.bind)}:${this.port}`

    const directory = resolve(this.environment.get("BERRY_DIR") ?? join(ROOT, ".berry"))
    const workspace = resolve(this.environment.get("BERRY_WORKSPACE") ?? join(directory, "workspace"))
    const epochs = new FileEpochs(directory, randomUUID, randomUUID)
    const memory = new Memory(epochs)
    const catalog = ModelCatalog.fromFile(join(ROOT, "catalog", "models.yaml"))
    this.models = catalog.names
    const modelLog = this.logger.channel("model")
    const assembler = new ModelAssembler({
      catalog,
      environment: this.environment.snapshot(),
      listener: (event) => this.events.emit(event),
      // Eight attempts under the doubling delay outwait ~1.5 minutes of
      // dead network; three polite knocks once lost a live session to a
      // 20-second outage (2026-08-30: infer_failed trap mid-browsing).
      maxAttempts: this.environment.integer("BERRY_MODEL_ATTEMPTS", 8),
      attemptTimeoutMs: this.environment.integer("BERRY_MODEL_TIMEOUT_MS", 600_000),
      idleTimeoutMs: this.environment.integer("BERRY_MODEL_IDLE_MS", 60_000),
      retryDelayMs: this.environment.integer("BERRY_MODEL_RETRY_MS", 1_000),
      log: modelLog,
    })
    const calm = this.environment.get("BERRY_EFFORT_CALM")
    if (calm !== undefined && !(REASONING_EFFORTS as readonly string[]).includes(calm)) {
      throw new Error(`BERRY_EFFORT_CALM: expected ${REASONING_EFFORTS.join(", ")}`)
    }
    const inlineBytes = this.environment.integer("BERRY_INLINE_LIMIT", INLINE_BYTES)
    const isolated = this.environment.get("BERRY_COMPUTER_UNSAFE") !== "1"
    const declared: Record<string, number> = { steps: this.environment.integer("BERRY_BUDGET", 256) }
    for (const [name, knob] of Object.entries(RESOURCE_KNOBS)) {
      if (name === "steps") continue
      const value = resourceNumber(knob, this.environment.get(knob))
      if (value !== undefined) declared[name] = value
    }
    this.#resources = declared as Resources
    const fileGraph = new FileGraph(memory)
    const computer = new HostComputer({
      root: workspace,
      temporary: join(workspace, ".tmp"),
      programs: join(directory, "programs"),
      modules: join(ROOT, "node_modules"),
      hidden: [directory, join(ROOT, "..", ".env")],
      isolated,
      environment: {
        HOME: workspace,
        TMPDIR: join(workspace, ".tmp"),
        PATH: this.environment.get("PATH"),
        LANG: this.environment.get("LANG"),
        LC_ALL: this.environment.get("LC_ALL"),
      },
    })
    // The workspace file door reads every spelling the computer teaches: pwd
    // inside isolation prints /workspace, and /tmp there is the workspace's .tmp.
    const workspaceFiles = new FileSystem({ root: workspace, mediaType: mediaTypeOf, create: true, spellings: computer.spellings() })
    const sessions = new ComputerSessions({
      memory,
      inlineBytes,
      log: this.logger.channel("session"),
      // The pane drive wire absolutizes against the machine's own door.
      door: this.door,
      computer,
      // the live-session ceiling reads the standing table, so a redeclared
      // number governs the next spawn without a rebuild
      capacity: () => this.#resources.sessions,
    })
    const indexDirectory = join(directory, "indexes", "semantic")
    const httpMs = this.environment.integer("BERRY_HTTP_MS", 30_000)
    const externalValue = this.environment.get("BERRY_RECALL_URL")
    const portValue = this.environment.get("BERRY_RECALL_PORT")
    const externalIndex = externalValue === undefined || externalValue === "" ? undefined : externalValue
    const indexPort = portValue === undefined || portValue === "" || portValue === "off" ? undefined : portValue
    if (externalIndex !== undefined && indexPort !== undefined) throw new Error("set either BERRY_RECALL_URL or BERRY_RECALL_PORT, not both")
    if (externalIndex !== undefined) {
      this.semanticIndex = { url: externalIndex, directory: indexDirectory }
    } else if (indexPort !== undefined) {
      const port = this.environment.integer("BERRY_RECALL_PORT", 7787)
      if (port > 65_535) throw new Error("BERRY_RECALL_PORT must be at most 65535")
      const embedUrl = this.environment.get("BERRY_EMBED_URL")
      this.semanticIndex = {
        url: `http://127.0.0.1:${port}`,
        directory: indexDirectory,
        port,
        ...(embedUrl === undefined || embedUrl === "" ? {} : { embedUrl }),
      }
    }
    const tools: Tool[] = [
      new Clock(new HostClock()),
      new WebFetch({
        memory,
        timeoutMs: httpMs,
        inlineBytes,
        maxBytes: this.environment.integer("BERRY_WEB_MAX", 16 * 1024 * 1024),
        files: workspaceFiles,
        conceal: (text) => sessions.conceal(text),
      }),
      ...new ComputerTools({ memory, inlineBytes, sessions, files: fileGraph }).tools,
      ...new FileTools({ files: workspaceFiles, graph: fileGraph, conceal: (text) => sessions.conceal(text) }).tools,
      ...(this.semanticIndex === undefined ? [] : [new RecallTool({ url: this.semanticIndex.url, machineId: epochs.identity, memory })]),
    ]
    const searchKey = this.environment.get("SERPER_API_KEY")
    if (searchKey !== undefined && searchKey !== "") tools.push(new WebSearch(searchKey, undefined, memory))
    // Peer federation (§12): the roster file is the operator's act of
    // joining a network — its presence wires the peer Tools and the door;
    // the roster itself is read live, so added peers need no restart.
    const federated = existsSync(join(directory, ROSTER_FILE))
    const identity = federated ? peerIdentity(directory) : undefined
    const roster = federated ? rosterOf(directory) : undefined
    if (identity !== undefined && roster !== undefined) {
      tools.push(new Deliver({ identity, roster, memory, timeoutMs: httpMs }))
      tools.push(new Peers({ identity, roster }))
    }
    // THE CAPABILITIES DECLARATION: composition derives what this assembly
    // can do — from the catalog's own facts and the wired computer, never
    // hand-written — and the machine records it at birth beside the tool
    // table, so the model reads its modalities instead of guessing them
    // (a live model refused to look at a scan, sure it had no eyes).
    const assembled = {
      computer: {
        isolated,
        isolation: computer.isolation(),
        workspace: isolated ? SANDBOX_WORKSPACE : workspace,
        platform: process.platform,
        arch: process.arch,
        node: process.version,
      },
      ...(features.viewServer === true ? {
        presentation: {
          machineServer: {
            addressedValues: true,
            liveLoopbackProcessViews: true,
          },
        },
      } : {}),
    }
    const fold = this.environment.integer("BERRY_COMPACT_CHARS", 131_072)
    const mediaFold = this.environment.integer("BERRY_MEDIA_CHARS", 20_971_520)
    const projection = projectionIdentity()
    // THE ASSEMBLY of one catalog entry, spelled once for birth and for
    // every later selection: the wire (under the effort governor when one
    // is configured), the compiler's windows, and the capabilities record.
    // The advertised window contains prompt and completion. Reserving the
    // configured completion cap leaves the compiler its lawful input side.
    // The fold budget is the economic window: past it, stale result pages
    // render as address stubs (BERRY_COMPACT_CHARS, 0 turns folding off).
    // Carried media (image and video) are budgeted at wire weight the
    // same way (BERRY_MEDIA_CHARS, base64 characters): past the budget a
    // stale one folds to its stub, so the carried window stays under
    // provider byte caps by law. 20 MiB is the legacy's provider-ceiling
    // guess; a two-video operator turn (≈15.6M chars) once split under
    // the old 8M and the model described the unseen half.
    this.#assemble = (name: string): ModelAssembly => {
      const modelEntry = catalog.entry(name)
      const inputWindow = modelEntry.contextWindow - modelEntry.maxOutput
      const model = calm === undefined
        ? assembler.model(name)
        : new EffortGovernor({
          calm: assembler.model(name, { reasoningEffort: calm as ReasoningEffort }),
          sharp: assembler.model(name),
          log: modelLog,
        })
      // The window policy rides the declaration as the model's own fact:
      // the same limits the compiler runs under, spelled once.
      const limits = {
        contextWindow: inputWindow,
        outputWindow: modelEntry.maxOutput,
        zipper: Math.min(inputWindow, modelEntry.maxOutput),
        ...(fold > 0 ? { fold } : {}),
        ...(mediaFold > 0 ? { mediaFold } : {}),
      }
      // THE RESOURCE TABLE rides the same declaration: the walls and
      // ceilings a cycle ran under are facts of the record, and the price
      // row that costs its usage stands beside the windows.
      const resources = this.#resources
      return {
        modelName: name,
        model,
        limits,
        resources,
        ...(modelEntry.price === undefined ? {} : { price: modelEntry.price }),
        capabilities: {
          model: {
            name,
            inputModalities: [...modelEntry.inputModalities],
            outputModalities: [...modelEntry.outputModalities],
            contextWindow: modelEntry.contextWindow,
            maxOutput: modelEntry.maxOutput,
            window: limits,
            ...(modelEntry.price === undefined ? {} : { price: modelEntry.price }),
          },
          resources,
          projection,
          ...assembled,
        },
      }
    }
    const machine = new Machine({
      machineId: epochs.identity,
      memory,
      ...this.#assemble(modelName),
      tools: new Tools(tools),
      head: epochs,
      epochs,
      log: this.logger.channel("machine"),
    })
    // The bundle rides EVERY power-on, not birth alone: a standing
    // machine reconciles a changed seed (or tool table, capabilities,
    // model) as one fresh declaration on its own line — rebirth is no
    // longer the price of an updated seed.
    const bundlePath = this.environment.get("BERRY_BUNDLE")
    this.#seed = bundlePath === undefined || bundlePath === ""
      ? new FileSystem({ root: resolve(this.environment.get("BERRY_SEED") ?? join(ROOT, "seed")), mediaType: mediaTypeOf })
      : undefined
    this.#graph = fileGraph
    const bundle = this.#seed === undefined
      ? Bundle.decode(readFileSync(resolve(bundlePath as string)))
      : seedBundle(this.#seed)
    machine.start(bundle, argument)
    this.world = new World(machine, {
      maxSteps: this.#resources.steps ?? 256,
      sessions,
      files: fileGraph,
      log: this.logger.channel("world"),
    })
    this.peers = roster === undefined
      ? undefined
      : new PeerDoor({
        memory,
        roster,
        head: () => this.world.registers.head,
        word: (content) => this.world.notice(content, "world", true),
      })
    const deadline = this.#resources.deadlineS
    if (deadline !== undefined && deadline > 0) {
      new DeadlineMonitor({
        budgetMs: deadline * 1000,
        deliver: (content) => this.world.notice(content, "monitor"),
        // the wall itself: the pass tears, the watchdog fact lands
        wall: () => void this.world.wall({ exhausted: "deadline", spent: deadline, budget: deadline }).catch((error: unknown) => {
          this.logger.channel("world").fault("wall_failed", { hint: error instanceof Error ? error.message : String(error) })
        }),
      }).arm()
    }
  }

  /** The standing resource table. */
  get resources(): Resources {
    return this.#resources
  }

  /** THE RESOURCE DECLARATION: the operator moves the machine's walls and
   * ceilings — the same act as a model selection, landing as one fresh
   * declaration on the standing line. A changed table opens a new
   * contract from that declaration on; the numbers a cycle ran under stay
   * in the record. The steps default and the deadline armed at power-on
   * are not re-armed here: the deadline is the task's, set at its start. */
  declare(update: Readonly<Record<string, unknown>>): void {
    const next: Record<string, number> = { ...this.#resources } as Record<string, number>
    for (const [name, value] of Object.entries(update)) {
      if (!Object.hasOwn(RESOURCE_KNOBS, name)) throw new Error(`${name} is not a resource — the table is ${Object.keys(RESOURCE_KNOBS).join(", ")}`)
      const number = resourceNumber(name, value)
      if (number === undefined) delete next[name]
      else next[name] = number
    }
    if (next["steps"] === undefined) throw new Error("steps is the run budget and cannot be unset")
    this.#resources = next as Resources
    this.world.select(this.#assemble(this.modelName))
  }

  /** The model answering now — the machine's own fact, moved by selection. */
  get modelName(): string {
    return this.world.modelName
  }

  /** THE MODEL SELECTION: composition assembles the named catalog entry
   * and hands it through the World door; the Machine states it on the
   * record. The catalog is read at assembly, so a name without its key
   * refuses with the key it wants. */
  select(name: string): void {
    this.world.select(this.#assemble(name))
  }

  /** THE INSTALLATION: the operator binds one admitted Tree under a label
   * in the namespace — the seed directory gains it as files, the way every
   * seed entry stands, and the running machine reseeds to the grown
   * namespace. The label is one directory segment; a taken label refuses.
   * The model door still has no binding act: this is the operator's. */
  install(label: string, tree: Address): void {
    const seed = this.#seed
    if (seed === undefined) throw new Error("the namespace is fixed by BERRY_BUNDLE: install into its seed directory and rebuild the bundle")
    const node = this.#graph.write(tree)
    if (node.kind !== "tree") throw new Error("install binds one Tree; a single value is not a package")
    seed.write(label, node)
    this.world.reseed(seedBundle(seed))
  }
}
