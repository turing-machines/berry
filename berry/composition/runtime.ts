import { GenerationActivity } from "./generation-activity.ts"
import { Environment } from "../utils/env.ts"
import { Secrets, type KeyCustody, type SecretStore } from "../world/secrets.ts"
import { secretIntake } from "../world/secret-intake.ts"
import { composedSecretStore } from "./secret-store.ts"
import { errorMessage } from "../utils/errors.cjs"
import { SpendMeter } from "./meter.ts"
import { Redactor } from "../utils/redact.ts"
import { guardGeneration, guardTools } from "../world/guard.ts"
import type { UsagePage } from "../server/wire.ts"
import { LOG_ROTATION, LogConfig, Logger, StderrSink, WireDirectory, logFileNames } from "../utils/log.ts"
import { basename, dirname, extname, join, resolve, sep } from "node:path"
import { createRequire } from "node:module"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { eraseDirectory } from "../adapters/storage/erase-directory.ts"
import { Browsers } from "../world/browser.ts"
import { ProcessBrowserHost } from "../adapters/browser/process-browser.ts"
import { Casts } from "../world/cast.ts"
import { FilePersistence } from "../adapters/storage/file-persistence.ts"
import { WRITER_LOCK_FILE } from "../adapters/storage/writer-lock.ts"
import { FileSystem } from "../adapters/computer/file-system.ts"
import type { FileIo } from "../adapters/resources/file-io.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { WebFetch } from "../adapters/web/web-fetch.ts"
import { PublicHttp } from "../adapters/web/public-http.ts"
import { WebLinkPreviews } from "../adapters/web/link-previews.ts"
import { WEB_SEARCH_DEFINITION, WebSearch } from "../world/search-tool.ts"
import { Services } from "./services.ts"
import type { ServiceAccess } from "./service-access.ts"
import { Machine } from "../machine.ts"
import { MessageTool } from "../world/message-tool.ts"
import { InterruptTool } from "../world/interrupt-tool.ts"
import { Timers } from "../world/timers.ts"
import { MailInbox, MailTool } from "../world/mail.ts"
import { Recordings } from "../world/recordings.ts"
import type { RecordingSounds } from "../world/audio.ts"
import { SoundFiles } from "../adapters/audio/sound-files.ts"
import { Understanding } from "../world/understanding.ts"
import { AccountProfileSync } from "./account-profile.ts"
import { Recall } from "../world/recall.ts"
import { SemanticIndex } from "../indexer/semantic.ts"
import { Address } from "../memory/address.ts"
import { encodeHex } from "../utils/hex.ts"
import { Memory } from "../memory/memory.ts"
import { importBundle } from "../memory/bundle.ts"
import { VoiceCalls, type LiveModels } from "./voice-calls.ts"
import { Recorders } from "./recorders.ts"
import type { VoiceCall, VoiceCallOptions } from "../world/voice-call.ts"
import type { Recording, RecordingOptions } from "../world/recording.ts"
import type { MediaPeers } from "../world/media.ts"
import { WebRtcPeers } from "../adapters/media/webrtc-peer.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { appendValue, CALL_NAME } from "../processor/invocation.ts"
import { PROCESSOR_TOOL_NAMES } from "../processor/tools.ts"
import { ContextBindings } from "./context-bindings.ts"
import { RuntimeCompatibility } from "./runtime-compatibility.ts"
import { contextDescriptorAt, routineClass, readContextDescriptor, type ContextDescriptor } from "../processor/context-descriptor.ts"
import { closure } from "../memory/graph.ts"
import { parseReference, reference } from "../processor/references.ts"
import { readEvent } from "../processor/record.ts"
import { LOAD_NAME } from "../processor/tools.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { REASONING_EFFORTS, classifierFrame, type ReasoningEffort, type Model, type Generation, type Classifier, type ModelClass, type ModalityDefinition } from "../model.ts"
import { AlgorithmicCompaction, ClassifierCompaction, SummaryCompaction } from "../processor/compaction.ts"
import { Attention } from "./attention.ts"
import { Prospection } from "./prospection.ts"
import { Reflection, REVIEW_TOKENS } from "./reflection.ts"
import { REFLECTION_POLICY, ReflectionObserver } from "./reflection-observer.ts"
import { EPISODE_QUIET_MS, Episodes } from "./episodes.ts"
import { responseSchema } from "../llmjson/index.ts"
import type { NoticeDelivery } from "../world/attention.ts"
import { Routing } from "./routing.ts"
import { recordingModel } from "./recording-model.ts"
import { AssistantSessions } from "./assistant-sessions.ts"
import type { SessionKind } from "../world/session.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { Mcp } from "../world/mcp.ts"
import { Workspace } from "../world/workspace.ts"
import { FileTools, type Files } from "../world/files.ts"
import { Pages } from "../world/pages.ts"
import { codeIdentity } from "./code-identity.ts"
import { World } from "../world/world.ts"
import { Build } from "./build.ts"
import { pace, walls, wallsInARow, reserveOf } from "./governor.ts"
import { Diagnostics } from "./diagnostics.ts"
import { compileSeed, offeredBy, withReturns } from "./seed.ts"
import { sourceEntry } from "../compiler/compile.ts"
import type { Tool, ToolInvocation } from "../processor/invocation.ts"
import { requestId } from "../processor/record.ts"
import type { ToolDefinition } from "../model.ts"
import { readSource } from "./source.ts"
import type { Computer } from "../world/computer.ts"
import { pdfText } from "../adapters/documents/pdf-text.ts"

const ROOT = join(import.meta.dirname, "..")

/** A birth past this (BERRY_BOOT_BUDGET_MS) is logged as a warning with its phases: healthy births measured 1–7 s on
 * staging, and a host's lease must never be the first to learn that one took longer (Stan staging trace 2026-09-23:
 * 14–22 s). */
const BOOT_BUDGET_MS = 10_000

/** The machine's log on disk: LOG_FILE, append-only across restarts and resets and bounded by rotation, LOG_FILE_BYTES
 * a generation and LOG_FILE_KEPT of them (32 MiB and three unless named). */
const positive = (text: string | undefined, otherwise: number): number => { const value = Number(text); return Number.isSafeInteger(value) && value > 0 ? value : otherwise }
const logSink = (environment: Readonly<Record<string, string | undefined>>): StderrSink =>
  new StderrSink(environment["LOG_FILE"], undefined, { bytes: positive(environment["LOG_FILE_BYTES"], LOG_ROTATION.bytes), kept: positive(environment["LOG_FILE_KEPT"], LOG_ROTATION.kept) })

/** Where the browser server keeps the files it writes unasked, relative to the workspace it runs in. */
export const BROWSER_OUTPUT = ".mcp/browser"

/** The call that attaches the pinned Playwright server to the page, made with the connection: the server connects to
 * its endpoint and reads the pages there on a tab tool's first call alone, and a tool that takes the current tab as it
 * finds it, `browser_wait_for` among them, called first answers "No open pages available" with the page standing
 * (hosted 2026-09-19: the receipt said connected, the wait called after it found no page; a process browser on this
 * computer answers the same). Listing the tabs reads them and changes nothing; the receipt then says driving. */
export const BROWSER_ATTACH = { tool: "browser_tabs", args: { action: "list" } } as const

/** One step of a deployment's prelude: a skill of the seed read by its name, or a tool called by the name the window
 * offers once the steps before it have landed. */
export type PreludeStep = Readonly<{ skill: string }> | Readonly<{ tool: string; args: Json }>

export type CompositionOptions = Readonly<{
  environment: Readonly<Record<string, string | undefined>>
  argument?: Json
  catalog?: ModelCatalog
  models?: Pick<ModelFactory, "create"> & Partial<LiveModels> & Partial<Pick<ModelFactory, "classify">>
  /** One authority for every paid capability, independent of machine placement. Omitted means OSS BYOK. */
  services?: ServiceAccess
  /** Host-selected ICE/TURN configuration or a different physical media adapter. */
  media?: MediaPeers
  /** Host-owned secrets excluded from the default local Computer's filesystem view. */
  computerHidden?: readonly string[]
  /** Who holds the key the machine's sealed secrets open with: the platform keychain on Desktop, the Cloud on a hosted
   * machine. Omitted, a standalone runtime keeps a key file beside the record. */
  secretCustody?: KeyCustody
  /** A store the host passes whole (a test's, an operator's own adapter), over any vendor BERRY_SECRETS names. */
  secretStore?: SecretStore
  /** Free filesystem capacity retained for head selection and recovery; the host owns hard disk limits. */
  storageReserve?: Readonly<{ bytes: number; inodes: number }>
  /** Explicit page host in the same resource namespace as Computer; omitted for Desktop-hosted guests. */
  browserCommand?: readonly string[]
  /** Whether attached sessions stay on the computer or stop at orderly machine shutdown. */
  processLifetime?: "computer" | "machine"
  /** The deployment's contract on the root's return: a JSON Schema the final answer must match, refused by the
   * machine otherwise, so a structured deployment never takes a narration for its answer. */
  returns?: Json
  /** Physical executor admission, shared by every session of this machine. */
  yield?: (signal?: AbortSignal) => Promise<void>
}> & (Readonly<{ computer?: never; files?: never; fileIo?: FileIo }> | Readonly<{ computer: Computer; files: Files; fileIo?: never }>)

const doorHost = (bind: string): string =>
  bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "[::1]" : bind.includes(":") && !bind.startsWith("[") ? `[${bind}]` : bind

/** The composition root for one durable language machine. */
/** Whether a catalog row reads and writes every modality a routine names. */
const covers = (catalog: ModelCatalog, row: string, needs: ModalityDefinition): boolean => {
  const own = catalog.entry(row).modalities
  return needs.input.every(modality => own.input.includes(modality)) && needs.output.every(modality => own.output.includes(modality))
}

class Runtime {
  readonly environment: Environment
  readonly logger: Logger
  readonly bind: string
  readonly port: number
  readonly door: string
  readonly world: World
  readonly timers: Timers
  /** The machine's subscription to its own inbox, where its host gave it an address. */
  readonly #mailInbox: MailInbox | undefined
  /** The machine's own mail address, once its host has named it: a fact the chat and the call read in their context. */
  #mailAddress: string | undefined
  readonly #accountProfile: AccountProfileSync | undefined
  readonly recordings: Recordings
  /** Each captured recording's sound, lane by lane, beside the graph in the machine's directory. */
  readonly sounds: RecordingSounds
  readonly pages: Pages
  #recall: SemanticIndex | undefined
  get recall(): SemanticIndex {
    if (!this.#recall) throw new Error("Recall index is not ready; use load or history by address meanwhile")
    return this.#recall
  }
  readonly ready: Promise<void>
  readonly browsers: Browsers
  readonly casts: Casts
  readonly #browserHost: ProcessBrowserHost | undefined
  readonly #memory: Memory
  /** The chat as this generation imported it: the root every prelude's skill is named from. */
  readonly #chat: Address
  /** The machine's MCP connections: made by the model or by a page opening, listed and ended here. */
  readonly mcp: Mcp
  readonly modelNames: readonly string[]
  readonly liveModelNames: readonly string[]
  readonly #calls: VoiceCalls
  readonly #recorders: Recorders
  readonly #assistant: AssistantSessions
  readonly #prospection: Prospection
  readonly #reflection: ReflectionObserver
  /** The person's interaction, on every channel, in episodes: the one notion reflection and whatever follows episodes read. */
  readonly episodes: Episodes
  /** How loudly words the person has not seen reach them: the seed's attention program, classified once per reply. */
  readonly attention: Attention
  /** Where words nobody saw are told, when the host named a deliverer: the server's one road to a client that is not running. */
  readonly delivery: NoticeDelivery | undefined
  /** The routing owner: where a request for work goes, a session the line launched or one of its own, classified by the seed's routing program. */
  readonly routing: Routing
  readonly #factory: Pick<ModelFactory, "create"> & Partial<LiveModels> & Partial<Pick<ModelFactory, "classify">>
  readonly #catalog: ModelCatalog
  /** The roles bound at boot: the row each role of the seed's programs resolved to, or why it did not. A program
   * whose role stands unbound is withheld from the surface, by its address, with the reason. */
  readonly #bindings = new Map<string, Readonly<{ row: string } | { absent: string }>>()
  readonly #withheld = new Map<string, string>()
  /** The machine's own programs, the compactors: the window's pressure calls them, never a model, so they are not
   * on the surface a model sees (sessions on models 2026-09-18: fourteen compactor generations in one scenario). */
  /** The models opened for roles beside the default generation one, and the classifiers, each once per row. */
  readonly #generators = new Map<string, Model>()
  readonly #classifiers = new Map<string, Classifier>()
  readonly #computerTools: ComputerTools
  readonly computer: Computer
  #modelName: string
  readonly #overrides: Readonly<{ maxOutput?: number; reasoningWall?: number; reasoningEffort?: ReasoningEffort }>
  /** One clock: the instant BERRY_DEADLINE_S names on the machine's clock, from the composition's birth. */
  readonly #deadlineAt: number | undefined
  /** The wall in the budget's unit: the share of the remaining wall clock one generation may spend on hidden reasoning. */
  readonly #reasoningShare: number
  /** The wall's ceiling: hidden reasoning one generation may spend whatever remains, in milliseconds. */
  readonly #reasoningCeilingMs: number
  #model: Model
  /** What the machine's generations cost, off the record and priced by the catalog; the budget's wall in USD. */
  readonly meter: SpendMeter
  /** The guard at every door: the secrets the composition holds are marked, never written, wherever bytes enter
   * the record, the log or a provider. */
  readonly redactor: Redactor
  /** The machine's secrets, one owner over the composed vendor's store: tools resolve `{secret:NAME}` here for one
   * use at a time, the Settings door and the input door write here, and every value it holds or is given is learned by
   * the redactor first. */
  readonly secrets: Secrets

  /** The composition's one teller of what generations are making: a reset replaces the runtime and never the watchers. */
  readonly generations: GenerationActivity

  constructor(options: CompositionOptions, generations: GenerationActivity) {
    const born = performance.now()
    this.generations = generations
    this.environment = new Environment(options.environment)
    // The secrets rest in the store BERRY_SECRETS names, the sealed file beside the record by default: never in the
    // record, the workspace or the machine's environment. The redactor is taught the environment's credentials now and
    // every stored value at birth, before any door opens, so no value it knows can reach the record, a log or a model.
    this.redactor = Redactor.fromEnvironment(this.environment.snapshot())
    this.secrets = new Secrets(composedSecretStore(this.environment, resolve(this.environment.get("BERRY_DIR") ?? join(ROOT, ".berry")), this.environment.get("BERRY_MACHINE_ID") ?? "local",
      { ...(options.secretStore === undefined ? {} : { store: options.secretStore }), ...(options.secretCustody === undefined ? {} : { custody: options.secretCustody }) }), this.redactor, () => new Date().toISOString())
    this.logger = new Logger("berry", new LogConfig(this.environment.get("LOG")), this.redactor.sink(logSink(this.environment.snapshot())))
    this.bind = this.environment.get("BERRY_BIND") ?? "127.0.0.1"
    this.port = this.environment.integer("BERRY_PORT", 8787)
    this.door = `http://${doorHost(this.bind)}:${this.port}`
    const displayOptions = {
      token: randomUUID,
      clock: () => performance.now(),
      later: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms)
        timer.unref()
        return () => clearTimeout(timer)
      },
      limit: this.environment.integer("BERRY_BROWSER_SESSIONS", 8),
    }
    const browserDoor = new URL(this.environment.get("BERRY_BROWSER_DOOR") ?? this.door)
    if (!["http:", "https:"].includes(browserDoor.protocol) || browserDoor.username || browserDoor.password || browserDoor.search || browserDoor.hash) throw new Error("browser door must be an HTTP(S) base URL without credentials")
    this.casts = new Casts(displayOptions)
    this.#browserHost = options.browserCommand === undefined ? undefined : new ProcessBrowserHost(options.browserCommand, this.casts)
    // MCP connections are the machine's: the server's shell line runs behind the installed client, spelled for the
    // Computer's shell; the Computer base launches and ends the process, and the connection's tools stand as bindings
    // while it does. The names the machine's own tools hold stay theirs. The browser connects the pinned Playwright
    // server on its driver when a page opens (WebArena 2026-09-15: 17 of 24 attempts spent a generation probing env
    // before spawning the client by hand, and every attempt framed its own stdin lines).
    const windows = process.platform === "win32" && options.computer === undefined
    let connected: Tool[] = []
    this.mcp = new Mcp(
      { launch: (id, command, signal, environment) => this.#computerTools.launch(id, command, signal, environment), end: id => this.#computerTools.end(id) },
      command => windows ? `& $env:BERRY_NODE $env:BERRY_MCP_CLIENT ${command}` : `"$BERRY_NODE" "$BERRY_MCP_CLIENT" ${command}`,
      () => [...connected.map(tool => tool.definition.name), ...PROCESSOR_TOOL_NAMES, CALL_NAME],
      () => performance.now(),
      { secrets: this.secrets, variable: name => windows ? `$env:${name}` : `"$${name}"` },
    )
    // What the browser server writes on its own, a page snapshot, a console log, a download, stands in a directory of
    // its own beside the MCP client's results, under the workspace's `.mcp`: with `--output-dir .` every such file
    // landed in the workspace root, among the person's files (phone tape 2026-09-19T22:54–23:11Z). A result links
    // them relative to the server's working directory, the workspace, so the client and read_file find them as before;
    // a file the model names with `filename` stands where it named it.
    const browserServer = (driver: string): string => windows
      ? `$env:BERRY_NODE $env:BERRY_BROWSER_SERVER --cdp-endpoint '${driver}' --output-dir ${BROWSER_OUTPUT}`
      : `"$BERRY_NODE" "$BERRY_BROWSER_SERVER" --cdp-endpoint '${driver}' --output-dir ${BROWSER_OUTPUT}`
    const automation = {
      connect: (driver: string, memory: Memory, invocation: ToolInvocation, signal?: AbortSignal) => this.mcp.connect(memory, requestId(invocation.request, invocation.slot), browserServer(driver), "browser", undefined, signal, { first: BROWSER_ATTACH }),
      disconnect: (connection: string) => this.mcp.disconnect(connection),
    }
    this.browsers = new Browsers({ ...displayOptions, door: browserDoor.href.replace(/\/$/, ""), relayed: this.environment.get("BERRY_BROWSER_DOOR") !== undefined, automation,
      ...(this.#browserHost === undefined ? {} : { open: (session) => this.#browserHost!.open(session) }) })

    const directory = resolve(this.environment.get("BERRY_DIR") ?? join(ROOT, ".berry"))
    const workspace = resolve(this.environment.get("BERRY_WORKSPACE") ?? join(directory, "workspace"))
    const diagnostics = new Diagnostics(this.logger, () => performance.now())
    const persistence = new FilePersistence(directory, { ...(options.storageReserve === undefined ? {} : { reserve: options.storageReserve }) })
    const memory = new Memory(persistence.storage, diagnostics.observe)
    this.#memory = memory
    // The catalog is the deployment's: BERRY_CATALOG names the file, the package's own catalog is the BYOK example.
    const catalog = options.catalog ?? ModelCatalog.fromFile(this.environment.get("BERRY_CATALOG") ?? join(ROOT, "catalog", "models.yaml"))
    this.meter = new SpendMeter(catalog, this.environment.get("BERRY_BUDGET_USD") === undefined || this.environment.get("BERRY_BUDGET_USD") === "" ? undefined : Number(this.environment.get("BERRY_BUDGET_USD")))
    this.modelNames = catalog.names()
    // Under a deadline the road is retried while the run has clock: a provider's outage is waited out rather than
    // faulted on with time to spare (caffe-cifar-10 2026-09-09: five server errors in 300 s, the run faulted with
    // 1100 s left); without a deadline the patience is five minutes.
    const deadlineS = this.environment.integer("BERRY_DEADLINE_S", 0)
    if (options.services && options.models) throw new Error("configured_services_cannot_override_models")
    const embedUrl = this.environment.get("BERRY_EMBED_URL")
    const services = new Services(options.services ?? { default: { mode: "byok", environment: this.environment.snapshot() },
      ...(embedUrl ? { embeddings: { mode: "self-host" as const, endpoint: embedUrl } } : {}),
    }, catalog)
    this.#factory = options.models ?? services.models({
      maxAttempts: this.environment.integer("BERRY_MODEL_ATTEMPTS", deadlineS > 0 ? 60 : 12),
      // The window's album of native media rides whole (48 MiB of bytes as base64 in JSON); the gateway admits the same.
      maxRequestBytes: this.environment.integer("BERRY_MODEL_REQUEST_BYTES", 96 * 1024 * 1024),
      timeoutMs: this.environment.integer("BERRY_MODEL_TIMEOUT_MS", 600_000),
      streamIdleMs: this.environment.integer("BERRY_MODEL_STREAM_IDLE_MS", 60_000),
      patienceMs: this.environment.integer("BERRY_MODEL_PATIENCE_MS", deadlineS > 0 ? deadlineS * 1000 : 300_000),
      maxConcurrency: this.environment.integer("BERRY_MODEL_CONCURRENCY", 64),
      log: this.logger.channel("model"),
      wire: WireDirectory.fromEnvironment(this.environment.snapshot()),
    })
    this.#catalog = catalog
    this.#modelName = this.environment.get("BERRY_MODEL") ?? "minimax-m3"
    // BERRY_MAX_OUTPUT is deployment policy over one generation's output; the catalog holds the model's own ceiling.
    const maxOutput = this.environment.integer("BERRY_MAX_OUTPUT", 0)
    // BERRY_REASONING_CHARS is the reasoning wall: hidden reasoning one generation may spend before its first visible
    // item, in characters of the streamed reasoning text (about four per token). 0 removes the wall and the stream.
    // 32768 by measurement (27 Terminal-Bench tapes, 2026-09-07): productive generations reason p95 5.4k tokens,
    // 3.7% past 8k; a ceiling spiral cost 260 s, a 64K wall 162 s.
    const reasoningWall = this.environment.integer("BERRY_REASONING_CHARS", 32_768)
    // BERRY_REASONING_EFFORT supplies the deployment default; recovery requests are per generation.
    const reasoningEffort = this.environment.get("BERRY_REASONING_EFFORT")
    if (reasoningEffort !== undefined && !(REASONING_EFFORTS as readonly string[]).includes(reasoningEffort)) throw new Error(`BERRY_REASONING_EFFORT must be one of ${REASONING_EFFORTS.join(", ")}`)
    this.#overrides = { ...(maxOutput > 0 ? { maxOutput } : {}), ...(reasoningWall > 0 ? { reasoningWall } : {}), ...(reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as ReasoningEffort }) }
    // the clock is the operator's timer's: the deadline and the machine's clock run on monotonic time, the clock an
    // operator's timeout runs on (harbor's asyncio timer), never the wall clock, which the host may slew against it
    // (8 % on 2026-09-09 under Hyper-V timesync: two runs on the wall clock returned at 852 s of 890 and were killed
    // at 833 s of the timer's 900).
    this.#deadlineAt = deadlineS > 0 ? performance.now() + deadlineS * 1000 : undefined
    this.#reasoningShare = Number(this.environment.get("BERRY_REASONING_SHARE") ?? "0.2")
    if (!(this.#reasoningShare > 0 && this.#reasoningShare <= 1)) throw new Error("BERRY_REASONING_SHARE must lie in (0, 1]")
    // The ceiling is a fold's number (bench folds, 2026-09-09, 3114 productive generations): hidden reasoning before
    // the first visible item stood at 4 s median, 62 s at the 99th percentile, 306 s at most, 6 over 120 s; every
    // generation the output limit cut with nothing visible had reasoned 100 to 250 s, and a generation cut by the
    // wall was followed by a productive one in 54 of 56 cases, at 7.5 s median. Under an hour's clock the share
    // alone allowed twelve minutes; the ceiling makes the wall bind there too.
    this.#reasoningCeilingMs = this.environment.integer("BERRY_REASONING_CEILING_MS", 120_000)
    if (this.#reasoningCeilingMs <= 0) throw new Error("BERRY_REASONING_CEILING_MS must be positive")
    this.#model = this.#factory.create(this.#modelName, this.#overrides)

    const heads = persistence.heads
    // Spoken paths mean one thing at the file port and in the shell: the
    // /workspace and /tmp spellings exist only where the sandbox binds them.
    const isolated = this.environment.get("BERRY_COMPUTER_UNSAFE") !== "1"
    const temporary = join(workspace, ".tmp")
    const fileBytes = this.environment.integer("BERRY_FILE_BYTES", 16 * 1024 * 1024)
    const fileEntries = this.environment.integer("BERRY_FILE_ENTRIES", 10_000)
    const fileDepth = this.environment.integer("BERRY_FILE_DEPTH", 64)
    const files = options.files ?? new FileSystem({
      root: workspace,
      create: true,
      limits: { entries: fileEntries, depth: fileDepth },
      ...(options.fileIo ? { io: options.fileIo } : {}),
      ...(isolated ? { spellings: { "/workspace": workspace, "/tmp": temporary } } : { confinement: false }),
    })
    // The process journal: every process's output rests under the record's own directory, kept after it ends, so a
    // machine born later attaches to what still runs and a shell line reads what any process said.
    const computer = options.computer ?? new HostComputer({
      root: workspace,
      ...(isolated ? { temporary } : {}),
      hidden: [directory, join(ROOT, "..", ".env"), ...(options.computerHidden ?? [])],
      isolated,
      journal: this.environment.get("BERRY_JOURNAL_DIR") ?? join(directory, "journal"),
      journalBytes: this.environment.integer("BERRY_JOURNAL_BYTES", 64 * 1024 * 1024),
      environment: {
        BERRY_NODE: this.environment.get("BERRY_NODE") ?? process.execPath,
        ELECTRON_RUN_AS_NODE: this.environment.get("ELECTRON_RUN_AS_NODE"),
        BERRY_MCP_CLIENT: join(ROOT, "seed", "mcp", `client${extname(import.meta.filename)}`),
        BERRY_TERMINAL: join(ROOT, "seed", "terminal", `main${extname(import.meta.filename)}`),
        BERRY_BROWSER_SERVER: join(dirname(createRequire(import.meta.url).resolve("@playwright/mcp/package.json")), "cli.js"),
        HOME: workspace,
        ...(isolated ? { TMPDIR: temporary } : {}),
        PATH: this.environment.get("PATH"),
        LANG: this.environment.get("LANG"),
        LC_ALL: this.environment.get("LC_ALL"),
        SystemRoot: this.environment.get("SystemRoot"),
        TEMP: this.environment.get("TEMP"),
        TMP: this.environment.get("TMP"),
        // Application caches belong to machine-owned, unsurveyed state, never artifacts.
        USERPROFILE: join(workspace, ".cache"),
        APPDATA: join(workspace, ".cache", "Roaming"),
        LOCALAPPDATA: join(workspace, ".cache", "Local"),
      },
    })
    const computerOutputBytes = this.environment.integer("BERRY_COMPUTER_OUTPUT_BYTES", 1_048_576)
    this.computer = computer
    // The world at birth: the workspace's files within the bounds are appended to the record at every power-on, and
    // every exec line's receipt names what it created, changed or removed with the address of what stood, so no act on
    // the files is irreversible from the record. What the last birth saw is named beside the record, so an unchanged
    // file costs a stat, never its bytes; the pointer is not part of a checkpoint, whose restore reads the files once.
    const seenAt = join(directory, "workspace-seen")
    const worldFiles = new Workspace(files, { bytes: this.environment.integer("BERRY_WORLD_BYTES", 64 * 1024 * 1024), fileBytes, entries: fileEntries }, {
      // A pointer that cannot be read costs one full reading, never a wrong address: the Block it names must stand.
      read: () => { try { return Address.parse(readFileSync(seenAt, "utf8")) } catch { return undefined } },
      write: address => writeFileSync(seenAt, address.toString(), { mode: 0o600 }),
    })
    const retained = worldFiles.retain(memory).then(value => {
      diagnostics.observe({ kind: "computer.files", files: value.files, bytes: value.bytes, skipped: value.skipped, partial: value.partial })
      return { value, ms: Math.round(performance.now() - born) }
    })
    // Attach a rejection handler immediately; ready remains the authoritative startup barrier.
    void retained.catch(() => {})
    this.#computerTools = new ComputerTools(computer, computerOutputBytes, diagnostics.observe, options.processLifetime === undefined ? !isolated : options.processLifetime === "computer", worldFiles, this.secrets)
    const fileTools = new FileTools(files, {
      bytes: fileBytes,
      entries: fileEntries,
      depth: fileDepth,
    }, worldFiles, { pdf: pdfText })
    // A page is published by the link that names its path, through the same file port and bounds as the file tools.
    this.pages = new Pages(files, memory, { bytes: fileBytes, entries: fileEntries, depth: fileDepth })
    this.timers = new Timers(memory, () => this.world, {
      now: Date.now,
      later: displayOptions.later,
      fault: error => this.logger.fault("timer.fault", { error: String(error) }),
    }, { entries: this.environment.integer("BERRY_PENDING_TIMERS", 128), valueBytes: this.environment.integer("BERRY_RETAINED_VALUE_BYTES", 64 * 1024) })
    this.recordings = new Recordings(memory, () => this.world, { entries: this.environment.integer("BERRY_OPEN_RECORDINGS", 128), valueBytes: this.environment.integer("BERRY_RETAINED_VALUE_BYTES", 64 * 1024) })
    const understanding = new Understanding(memory, () => this.world, { entries: this.environment.integer("BERRY_UNDERSTANDING_ENTRIES", 256), valueBytes: this.environment.integer("BERRY_RETAINED_VALUE_BYTES", 64 * 1024) })
    this.#accountProfile = services.profile ? new AccountProfileSync(services.profile, understanding, this.logger.channel("account-profile")) : undefined
    let reflectionTarget: Address | undefined
    let reflectionAssessment: Address | undefined
    const generationWallMs = this.environment.integer("BERRY_GENERATION_WALL_MS", 600_000)
    // Reflection reads as much as its models' windows hold, within one review's economic bound.
    const reflection = new Reflection(memory, () => this.world, understanding, () => reflectionTarget, generationWallMs, () => reflectionAssessment, undefined, this.logger.channel("reflection"), {
      windowOf: target => { try { return this.#catalog.entry(this.#rowOf(readContextDescriptor(memory, target))).window } catch { return undefined } },
      reviewTokens: this.environment.integer("BERRY_REFLECTION_TOKENS", REVIEW_TOKENS) })
    connected = [
      // The tool stands everywhere so the seed compiles; without an address it refuses, and mail-work is withheld.
      new MailTool(services.mail, files),
      new Recall({ search: (query, signal) => this.recall.search(query, signal) }, Math.floor(this.environment.integer("BERRY_RESULT_BYTES", 128 * 1024) / 2)),
      this.timers,
      this.recordings,
      understanding,
      reflection,
      new MessageTool((...args) => machine.send(...args)),
      // A line's word for the one road that interrupts: the registry decides what may be, the receipt names what ended.
      new InterruptTool(async (invocation, session, reason) => {
        const line = machine.identityOf(invocation.request)
        const interrupted = await this.#assistant.interrupt(session, { by: reference(line), ...(reason === undefined ? {} : { reason }) })
        return appendValue(memory, { sessid: reference(session), interrupted, ...(interrupted ? { ended: "cancelled" } : {}) })
      }),
      this.browsers,
      new Build({
        sources: this.environment.integer("BERRY_BUILD_SOURCES", 1_024),
        bytes: this.environment.integer("BERRY_BUILD_BYTES", 16 * 1024 * 1024),
        offered: (): ReadonlyMap<string, ToolDefinition> => offered,
      }),
      ...this.#computerTools.tools,
      this.mcp,
      ...fileTools.tools,
      new WebFetch({
        files,
        timeoutMs: this.environment.integer("BERRY_WEB_TIMEOUT_MS", 30_000),
        maxBytes: this.environment.integer("BERRY_WEB_BYTES", 16 * 1024 * 1024),
        secrets: this.secrets,
      }),
    ]
    // The tool list is the surface: the seed's descriptors name what they hold, and a name the composition never
    // offers is refused at birth; web_search is a name wherever a search service stands, keyed or keyless.
    const offered: ReadonlyMap<string, ToolDefinition> = new Map([...offeredBy(connected), [WEB_SEARCH_DEFINITION.name, WEB_SEARCH_DEFINITION] as const])
    const read = readSource(join(ROOT, "seed"))
    const source = sourceEntry(read, "reflection-update") === undefined ? read : withReturns(read, "reflection-update", responseSchema)
    const restored = heads.read() !== undefined
    // The machine's mechanisms are its vocabulary, and the seed fills each by a program of that name, compiled as its
    // own root: the chat, the call, and the machine's own compaction and attention. A routine the seed
    // lacks leaves the machine without that organ; none of them is linked from the chat, so none stands on the
    // model's surface, and the chat's tools are what the model calls, nothing else.
    const compiled = (name: string): ReturnType<typeof compileSeed> | undefined => sourceEntry(source, name) === undefined ? undefined : compileSeed(name === "chat" && options.returns !== undefined ? withReturns(source, "chat", options.returns) : source, name, offered)
    const program = (name: string): Address | undefined => { const held = compiled(name); return held === undefined ? undefined : importBundle(memory, held) }
    const bundle = compiled("chat")
    if (bundle === undefined) throw new Error("the seed has no chat program: seed/chat.md is the machine's conversation")
    const chat = importBundle(memory, bundle)
    this.#chat = chat
    try { new ContextBindings(memory, offered.values()).validate(chat) }
    catch (error) {
      void this.#computerTools.revived.then(() => this.#computerTools.shutdown()).catch(() => undefined)
      throw error
    }
    const voice = program("voice")
    if (voice === undefined) throw new Error("the seed has no voice program: seed/voice/voice.md is the machine's call")
    const own = { task: program("task"), fold: program("compact-fold"), summary: program("compact-summary"), attention: program("attention"), routing: program("routing"), completion: program("completion"), recording: program("transcribe"), callSummary: program("voice-summary"), intention: program("intention-signal"), prospect: program("prospect"), reflection: program("reflection-update"), reflectionSignal: program("reflection-signal"), reflectionAssessment: program("reflection-assessment") }
    // The roles the seed's programs declare are bound once, here: env for a run, the catalog's roles, the class's
    // own row. A program whose role stands unbound is withheld, not refused: the machine boots without the organ.
    for (const root of [chat, voice, ...Object.values(own).filter((address): address is Address => address !== undefined)]) for (const block of closure(memory, root)) {
      const program = contextDescriptorAt(memory, block.address)
      if (program === undefined) continue
      const cls = routineClass(program)
      const role = program.model?.role ?? cls
      const needs = program.model?.modalities
      if (needs !== undefined && !catalog.names(cls).some(row => covers(catalog, row, needs))) {
        this.#withheld.set(block.address.toString(), `${program.name} needs a ${cls} row that reads ${needs.input.join(", ")} and writes ${needs.output.join(", ")}, and the catalog has none`)
        continue
      }
      if (cls === "live" && role === "speech") {
        if (services.speech === undefined) this.#withheld.set(block.address.toString(), "speech capture is unavailable")
        continue
      }
      if (cls === "generation" && role === "generation") continue
      const binding = this.#bindings.get(role) ?? this.#bind(role, cls)
      this.#bindings.set(role, binding)
      if ("absent" in binding) this.#withheld.set(block.address.toString(), `${program.name} runs on a ${cls} model by the role ${role}, and ${binding.absent}`)
    }
    {
      const mailWork = program("mail-work")
      if (mailWork !== undefined && services.mail === undefined) this.#withheld.set(mailWork.toString(), "mail is not offered on this machine: it has no address")
    }
    this.logger.channel("model").info("model.roles", { generation: this.#modelName, bound: Object.fromEntries([...this.#bindings].flatMap(([role, binding]) => "row" in binding ? [[role, binding.row]] : [])),
      withheld: [...this.#withheld.values()] })
    reflectionTarget = own.reflection !== undefined && !this.#withheld.has(own.reflection.toString()) ? own.reflection : undefined
    reflectionAssessment = own.reflectionAssessment !== undefined && !this.#withheld.has(own.reflectionAssessment.toString()) ? own.reflectionAssessment : undefined
    if (services.search) connected.push(new WebSearch(services.search))
    const contextBytes = this.environment.integer("BERRY_CONTEXT_BYTES", 0) > 0 ? this.environment.integer("BERRY_CONTEXT_BYTES", 0) : ((tokens) => tokens === undefined ? 256 * 1024 : 4 * tokens)(catalog.entry(this.#modelName).window)
    const returnReserveMs = this.environment.integer("BERRY_RETURN_RESERVE_MS", 15_000)
    const machine = new Machine({
      memory,
      heads,
      connected: () => guardTools(this.redactor, this.mcp.tools),
      model: (target, registers) => {
        const meter = this.meter, redactor = this.redactor
        // A program that decides runs on the Classifier port: its frame's argument is the state, its questions are
        // asked, its answers are its one generation, metered and guarded as any generation is.
        const program = readContextDescriptor(memory, target)
        if (program.model?.class === "live" && program.model.role === "speech") return recordingModel(memory, this.recordings, () => this.world)
        if (routineClass(program) === "classifier") {
          const classifies = classifierFrame(this.#classifier(program), program.questions!)
          return { generate: async (context, signal) => {
            meter.admit()
            let generation: Generation
            try { generation = await classifies.generate(context, signal) }
            catch (error) { throw redactor.error(error) }
            if (generation.usage !== undefined) meter.add(generation.usage)
            return guardGeneration(redactor, generation)
          } }
        }
        const live = this.#calls.select(target, registers)
        const model = live ?? this.#generator(program)
        // The walls in the budget's unit, the governor's policy over the record's measured pace (db-wal-recovery
        // 2026-09-08: walls of 64, 43, 27, 20 and 12 s against a natural deliberation of 54 s, before the wall stood
        // above the pace).
        const wall = (): Readonly<{ reasoningWallMs?: number; generationWallMs?: number }> => {
          // A machine with no deadline still bounds one generation: the idle wall counts the wire's bytes, so a router
          // that sends keep-alives over a dead upstream would otherwise hold a generation for as long as the person let
          // it. Ten minutes stand well above the longest real one on record (134.9 s for 18 890 output tokens,
          // 2026-09-19); BERRY_GENERATION_WALL_MS moves it.
          if (this.#deadlineAt === undefined) return { generationWallMs: generationWallMs }
          return walls(Math.max(0, this.#deadlineAt - performance.now()), pace(memory, registers.head) ?? 0, reserveOf(memory, registers.head) ?? returnReserveMs, { reasoningShare: this.#reasoningShare, reasoningCeilingMs: this.#reasoningCeilingMs }, wallsInARow(memory, registers.head))
        }
        // The budget's wall stands before the generation, and what the generation cost joins the meter as it lands;
        // the guard stands at the provider door, over the words and over the fault a provider echoes a key in.
        return { generate: async (context, signal) => {
          meter.admit()
          let generation: Generation
          const began = performance.now()
          // What the generation is making is told to whoever watches, by its session, and its end whatever the end.
          const session = registers.sessid.toString()
          try { generation = await (live === undefined ? model.generate(context, signal, { ...wall(), progress: progress => {
            // A child frame is represented by its caller's pending invocation.
            if (registers.frame === undefined) this.generations.report(session, registers.head.toString(), progress)
          } }) : live.generate(context, signal)) }
          catch (error) { throw redactor.error(error) }
          finally { if (registers.frame === undefined) this.generations.done(session) }
          if (generation.usage !== undefined) meter.add(generation.usage)
          // A call's turn leaves a line in the log as a generation does: what was spoken, what was called, and a turn
          // that ended with nothing, since the record keeps the words but not why they stopped.
          if (live !== undefined) this.logger.channel("voice").info("voice.turn", { session: reference(registers.sessid), ms: Math.round(performance.now() - began),
            characters: generation.items.reduce((sum, item) => item.kind === "text" ? sum + item.text.length : sum, 0),
            calls: generation.items.flatMap(item => item.kind === "call" ? [item.tool] : []), finish: generation.finishReason,
            ...(generation.usage === undefined ? {} : { usage: generation.usage }) })
          // Publication admits artifact links. Routine control and completion checks execute in Processor.
          if (live !== undefined) return guardGeneration(redactor, generation)
          const arrived = performance.now()
          const pages = await this.pages.published(guardGeneration(redactor, generation), registers.frame === undefined && context.responseSchema === undefined)
          const admitted = pages.generation
          // Artifact publication is admission of this generation, before any declared continuation.
          if (!generation.items.some(item => item.kind === "call")) this.logger.channel("door").info("door.generation", () => {
            const absent = pages.links.some(link => link.outcome === "absent")
            return { ...this.#assistant.tag(registers.sessid), request: context.request, turn: context.messages.length, ...(registers.frame === undefined ? {} : { frame: registers.frame.toString() }),
              finish: generation.finishReason, characters: generation.items.reduce((sum, item) => item.kind === "text" ? sum + item.text.length : sum, 0), generationMs: Math.round(arrived - began), doorMs: Math.round(performance.now() - arrived),
              pages: { ran: pages.skipped === undefined, ...(pages.skipped === undefined ? {} : { skipped: pages.skipped }), links: pages.links.slice(0, 16), ...(pages.links.length > 16 ? { links_more: pages.links.length - 16 } : {}), ...(absent ? { refused: true } : {}), ...(pages.unsaid === undefined ? {} : { unsaid: pages.unsaid }) },
              admitted: admitted.finishReason !== "limit", ...(admitted.cause === undefined ? {} : { cause: admitted.cause }), ...(admitted.limit === undefined ? {} : { reason: admitted.limit.slice(0, 300) }),
              ...(admitted.made === undefined ? {} : { made: admitted.made.length }) }
          })
          return admitted
        } }
      },
      // The shown part of a result: above the receipt's inline bound with its own escaping, so an inline stream is never cut a second time.
      resultBytes: this.environment.integer("BERRY_RESULT_BYTES", 1024 * 1024),
      inspection: {
        blocks: this.environment.integer("BERRY_INSPECTION_BLOCKS", 100_000),
        bytes: this.environment.integer("BERRY_INSPECTION_BYTES", 64 * 1024 * 1024),
      },
      // The window is the model's: pressure is the provider's own token count over the catalog's context length, and
      // compaction starts at BERRY_CONTEXT_PRESSURE of it; BERRY_CONTEXT_BYTES is the machine's admission wall over
      // the bytes it can see before sending, four bytes per context token when the length is known, else 256 KB.
      // The window has a price: BERRY_CONTEXT_TOKENS names a working window below the model's own, where each
      // generation's cost is the operator's to pay; the smaller of the two is the window pressure is measured against.
      contextTokens: (target, registers) => {
        const program = readContextDescriptor(memory, target)
        if (program.model?.class === "live" && program.model.role === "speech") return undefined
        const own = catalog.entry(this.#calls.modelName(registers) ?? this.#rowOf(program)).window
        const asked = [this.environment.integer("BERRY_CONTEXT_TOKENS", 0), program.model?.window ?? 0].filter(value => value > 0)
        return own === undefined ? (asked.length === 0 ? undefined : Math.min(...asked)) : Math.min(own, ...asked)
      },
      contextPressure: Number(this.environment.get("BERRY_CONTEXT_PRESSURE") ?? "0.75"),
      contextBytes,
      // The pictures scroll: pictures stand in the window within half the byte bound, so a frame-by-frame look at a
      // video presses the byte wall before it breaks the request, and older frames stay one read_file away.
      mediaBytes: Math.floor(contextBytes / 2),
      // The compaction, BERRY_COMPACTION: `classifier` (the default while the classifier road is proved) folds by the
      // seed's compact-fold program on the classifier row and summarizes only at the wall; `ladder` tries the fold, the
      // rule alone, then the summary, dearest last; `summary` is the summary alone. Each mechanism is present only
      // where the seed and the catalog offer it.
      compactors: () => {
        const fold = own.fold, compact = own.summary
        const classifies = fold !== undefined && !this.#withheld.has(fold.toString())
        const rule = { keepRecent: this.environment.integer("BERRY_FOLD_KEEP", 6), head: this.environment.integer("BERRY_FOLD_HEAD", 300) }
        const mode = this.environment.get("BERRY_COMPACTION") ?? "classifier"
        if (!["classifier", "ladder", "summary"].includes(mode)) throw new Error("BERRY_COMPACTION must be classifier, ladder or summary")
        const decision = classifies ? [new ClassifierCompaction(fold, { ...rule, minBytes: this.environment.integer("BERRY_FOLD_CLASSIFY_BYTES", 512), batch: this.environment.integer("BERRY_FOLD_BATCH", 12), threshold: Number(this.environment.get("BERRY_FOLD_THRESHOLD") ?? "0.5") })] : []
        const summary = compact === undefined ? [] : [new SummaryCompaction(compact, { onlyAtWall: mode === "classifier" && classifies })]
        if (mode === "summary") return summary
        if (mode === "classifier") return [...decision, ...summary]
        return [...decision, new AlgorithmicCompaction({ ...rule, minBytes: this.environment.integer("BERRY_FOLD_BYTES", 2048) }, compact === undefined ? [] : [compact], classifies ? [fold] : []), ...summary]
      },
      tools: guardTools(this.redactor, connected),
      withheld: program => this.#withheld.get(program.toString()),
      own: program => this.#assistant.hidden(program),
      held: registers => this.#assistant.held(registers),
      // Where a request for work lives is the machine's classification at the task's door, by the seed's routing program.
      routing: invocation => this.routing.plan(invocation),
      relaunch: (sessid, routed) => this.routing.relaunch(sessid, routed),
      observe: diagnostics.observe,
      yield: options.yield ?? createHostYield(),
      frameSteps: this.environment.integer("BERRY_FRAME_STEPS", 256),
      maxSessions: this.environment.integer("BERRY_MAX_SESSIONS", 32),
      clock: () => performance.now(),
      // One clock: BERRY_DEADLINE_S counts from the composition's birth; every run under it sees the same instant.
      utcNow: () => new Date().toISOString(),
      ...(this.#deadlineAt === undefined ? {} : { deadlineAt: this.#deadlineAt }),
      returnReserveMs,
      live: () => this.#computerTools.ledger(),
      background: target => {
        const program = readContextDescriptor(memory, target)
        if (program.name !== "chat" && program.name !== "voice") return undefined
        const portrait = understanding.portrait()
        // The machine's own address is a fact of the machine the conversation states, never a task's to learn: asked
        // for it, the chat said it would find out and launched a task to read it (phone 2026-09-23T08:35Z).
        return this.#mailAddress === undefined ? portrait
          : appendValue(memory, `${String(decodeJson(memory.get(portrait)!.data()))}\n\nThis machine's own email address: ${this.#mailAddress}`)
      },
    })
    const started = restored ? machine.start().then(() => machine.updateContext(bundle))
      : machine.start(bundle, appendValue(memory, options.argument === undefined ? {} : options.argument, "origin argument"))
    this.#mailInbox = services.mail === undefined ? undefined : new MailInbox(() => this.world, services.mail, this.logger.channel("mail"))
    this.world = new World(machine, {
      maxSteps: this.environment.integer("BERRY_STEPS", 256),
      observe: diagnostics.observe,
      redact: this.redactor,
      intake: secretIntake(this.secrets, this.redactor),
    })
    this.liveModelNames = this.#factory.openLive === undefined ? [] : catalog.names("live")
    // The live session's own trace goes to the log and no further: why a sound was cut, why a session was rebuilt, how
    // the provider ended a turn. A call that sounded wrong is read from these lines (desktop 2026-09-19: an answer
    // stopped mid-word and a line was said twice, and the log held neither cause).
    const live = this.logger.channel("voice")
    this.#calls = new VoiceCalls(memory, this.world, voice, this.#factory.openLive === undefined ? undefined : {
      openLive: (name, options) => this.#factory.openLive!(name, { ...options, onEvent: event => {
        if (event.kind === "trace") { live.info(`voice.live.${event.event}`, event.data); return }
        options.onEvent(event)
      } }),
    }, target => { const model = readContextDescriptor(memory, target).model; return model?.class === "live" && model.role !== "speech" }, own.callSummary)
    this.routing = new Routing(memory, () => this.world, own.routing !== undefined && !this.#withheld.has(own.routing.toString()) ? own.routing : undefined, this.logger.channel("routing"),
      { threshold: Number(this.environment.get("BERRY_ROUTING_THRESHOLD") ?? "0.7"), timeoutMs: this.environment.integer("BERRY_ROUTING_CLASSIFY_MS", 20_000),
        liveTimeoutMs: this.environment.integer("BERRY_ROUTING_CALL_CLASSIFY_MS", 2500), live: line => this.#assistant.isCall(line) })
    // Assistant policy binds compiled programs explicitly. Execution itself has no chat/task/classifier subclasses.
    this.#assistant = new AssistantSessions(memory, () => this.world, { chat, voice, ...(own.task === undefined ? {} : { task: own.task }), classifications: [own.attention, own.routing, own.completion, own.intention, own.reflectionSignal, own.reflectionAssessment].filter((target): target is Address => target !== undefined), summaries: [own.recording, own.prospect, own.callSummary, own.reflection].filter((target): target is Address => target !== undefined) }, { logger: this.logger })
    const recordingLog = this.logger.channel("recording")
    this.sounds = new SoundFiles(join(directory, "sound"), (event, data) => recordingLog.warn(event, data))
    this.#recorders = new Recorders(this.recordings, services.speech, this.sounds, memory, this.world, () => new Date().toISOString(), this.logger, own.recording)
    // Attention stands where the seed has the program and the catalog binds a classifier row to it.
    this.attention = new Attention(memory, () => this.world, own.attention !== undefined && !this.#withheld.has(own.attention.toString()) ? own.attention : undefined, this.logger.channel("attention"))
    this.#prospection = new Prospection(memory, () => this.world, understanding,
      own.intention !== undefined && own.prospect !== undefined && !this.#withheld.has(own.intention.toString()) && !this.#withheld.has(own.prospect.toString()) ? { signal: own.intention, consider: own.prospect } : undefined,
      this.logger.channel("prospection"))
    // The person's interaction on every channel, cut into episodes by quiet on the machine's own clock.
    this.episodes = new Episodes(memory, () => this.world,
      target => { const name = readContextDescriptor(memory, target).name; return name === "chat" || name === "voice" ? name : undefined },
      { quietMs: this.environment.integer("BERRY_EPISODE_QUIET_MS", EPISODE_QUIET_MS), logger: this.logger.channel("episodes") })
    this.#reflection = new ReflectionObserver(memory, () => this.world, reflection, this.episodes,
      own.reflectionSignal !== undefined && !this.#withheld.has(own.reflectionSignal.toString()) ? own.reflectionSignal : undefined,
      { logger: this.logger.channel("reflection"), policy: { ...REFLECTION_POLICY, daily: this.environment.integer("BERRY_REFLECTION_DAILY", REFLECTION_POLICY.daily) } })
    this.delivery = services.notices
    // One line says which code and which switches produced this log: the checkout's commit and the digest of the code
    // as this process read it (a hosted machine runs a build, which may be older than the source beside it), the
    // seed's programs by the addresses they compiled to, and every switch the decisions below are read against.
    const compiledMs = Math.round(performance.now() - born)
    this.logger.channel("machine").info("machine.boot", () => ({ code: codeIdentity(ROOT, this.environment.snapshot()), node: process.version, pid: process.pid, restored, model: this.#modelName, compiledMs,
      seed: { chat: chat.toString(), voice: voice.toString(), ...Object.fromEntries(Object.entries(own).flatMap(([name, address]) => address === undefined ? [] : [[name, address.toString()]])) },
      withheld: [...this.#withheld.values()].map(reason => reason.slice(0, 200)),
      switches: { LOG: this.environment.get("LOG") ?? "warn", LOG_FILE: this.environment.get("LOG_FILE") ?? null,
        routing: { offered: this.routing.offered, threshold: Number(this.environment.get("BERRY_ROUTING_THRESHOLD") ?? "0.7") },
        generationWallMs, returnReserveMs, deadline: this.#deadlineAt !== undefined, steps: this.environment.integer("BERRY_STEPS", 256), frameSteps: this.environment.integer("BERRY_FRAME_STEPS", 256), compaction: this.environment.get("BERRY_COMPACTION") ?? "classifier", contextPressure: Number(this.environment.get("BERRY_CONTEXT_PRESSURE") ?? "0.75") } }))
    // Each phase of the birth is stamped with the milliseconds from birth at which it stood; phases run partly side by
    // side, so the stamps read as a timeline. A birth past its budget is a warning, the level the hosted log keeps
    // (Stan staging trace 2026-09-23: births of 14–22 s against a lease of 15 s, no line saying where the time went).
    const phases: Record<string, number> = { compiled: compiledMs }, budgetMs = this.environment.integer("BERRY_BOOT_BUDGET_MS", BOOT_BUDGET_MS)
    const stood = (phase: string): void => { phases[phase] = Math.round(performance.now() - born) }
    this.ready = started.then(async () => {
      stood("started")
      // Every stored value is learned before the first door opens; a store that cannot be read now refuses its values
      // by name when a tool asks, and the machine stands without them.
      await this.secrets.birth().then(entries => this.logger.channel("machine").info("secrets.birth", { vendor: this.secrets.vendor, names: entries.length }),
        error => this.logger.channel("machine").warn("secrets.birth_failed", { vendor: this.secrets.vendor, reason: errorMessage(error) }))
      stood("secrets")
      // The record is the meter's source: what every session's line already cost is folded once, at birth.
      this.meter.seed(memory, this.world.sessions({ ended: true }).map(session => session.head))
      await this.#assistant.retain()
      stood("sessions")
      const [workspaceFiles] = await Promise.all([retained, this.#computerTools.revived.then(() => stood("computer")), this.#calls.recover().then(() => stood("calls")),
        this.#recorders.recover().then(() => stood("recordings")), this.#accountProfile?.start().then(() => stood("account"))])
      phases["workspace"] = workspaceFiles.ms
      this.#recall = await SemanticIndex.start({
        source: {
          identity: this.world.sessions()[0]!.sessid.toString(),
          snapshot: async signal => { signal?.throwIfAborted(); return { head: this.world.head.toString() } },
          read: async (value, signal) => {
            signal?.throwIfAborted()
            const block = this.world.read(Address.parse(value))
            if (!block) throw new Error(`recall block is absent: ${value}`)
            return { address: value, data: encodeHex(block.data()), edges: block.edges.map(String) }
          },
          listen: wake => ({ close: this.world.subscribe(() => wake()) }),
        },
        directory: join(directory, "recall"),
        ...(services.embeddings === undefined ? {} : { embedder: services.embeddings }),
        scopeBlocks: this.environment.integer("BERRY_RECALL_SCOPE_BLOCKS", 100_000),
        log: { info: (message, data) => this.logger.debug(`recall.${message}`, data), fault: (message, data) => this.logger.fault(`recall.${message}`, data) },
      })
      stood("recall")
      this.timers.start()
      this.#mailInbox?.start()
      if (services.mail !== undefined) void services.mail.address(AbortSignal.timeout(10_000)).then(address => { this.#mailAddress = address }, () => this.logger.channel("mail").warn("mail.address.unavailable", {}))
      if (restored) void this.world.resumeSessions().catch(error => this.logger.fault("machine.recovery", error))
      this.#prospection.start()
      this.#reflection.start()
      const ms = Math.round(performance.now() - born)
      this.logger.channel("machine")[ms > budgetMs ? "warn" : "info"]("machine.ready", { ms, budgetMs, phases, workspace: workspaceFiles.value })
    })
  }

  get callName(): string { return this.#calls.name }
  /** The person's Stop, through the one road: the chat's reply when no session is named. */
  interrupt(session?: Address): Promise<boolean> { return this.#assistant.interrupt(session) }
  sessionKind(target: Address): SessionKind { return this.#assistant.kindOfRoutine(target) }

  startCall(options: VoiceCallOptions): Promise<VoiceCall> {
    if (!this.liveModelNames.includes(options.model)) throw new Error("live model is unavailable in this composition")
    return this.#calls.start(options)
  }
  /** Whether a microphone can be transcribed into a recording here: Cloud offers a speech stream. */
  get recordingOffered(): boolean { return this.#recorders.offered }
  /** Pending media is derived from open invocations and their resource bindings. */
  get mediaRequests(): readonly Readonly<{ sessid: string; kind: "call" | "recording" }>[] {
    return this.world.sessions().flatMap<{ sessid: string; kind: "call" | "recording" }>(session => {
      const state = this.world.execution(session.sessid)
      if (state === undefined || state.status === "terminal" || state.control !== undefined) return []
      const origin = readEvent(this.#memory, session.sessid)
      if (origin.kind !== "origin") return []
      const model = readContextDescriptor(this.#memory, origin.target).model
      if (model?.class !== "live") return []
      if (model.role !== "speech") return this.#calls.owns(session.sessid) ? [] : [{ sessid: reference(session.sessid), kind: "call" as const }]
      const argument = decodeJson(this.#memory.get(origin.argument)!.data())
      if (isJsonObject(argument) && typeof argument["recording"] === "string") return []
      for (const address of this.recordings.list(true)) {
        const manifest = decodeJson(this.#memory.get(address)!.data())
        if (!isJsonObject(manifest) || typeof manifest["metadata"] !== "string") continue
        const metadata = decodeJson(this.#memory.get(parseReference(manifest["metadata"], "recording metadata"))!.data())
        if (isJsonObject(metadata) && metadata["session"] === reference(session.sessid)) return []
      }
      return [{ sessid: reference(session.sessid), kind: "recording" as const }]
    })
  }
  startRecording(options: RecordingOptions): Promise<Recording> { return this.#recorders.start(options) }

  get modelName(): string {
    return this.#modelName
  }

  /** A role resolved: BERRY_MODEL_<ROLE> for the run, the catalog's roles, the class's own row; a row of another
   * class is a configuration fault, refused at boot; no row at all is an absent organ, and the reason is kept. */
  #bind(role: string, cls: ModelClass): Readonly<{ row: string } | { absent: string }> {
    const variable = `BERRY_MODEL_${role.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`
    const fromEnvironment = this.environment.get(variable)
    const row = (fromEnvironment !== undefined && fromEnvironment !== "" ? fromEnvironment : undefined) ?? this.#catalog.role(role) ?? this.#catalog.classRow(cls)
    if (row === undefined) return { absent: `no ${cls} row is bound to it: name roles.${role} or roles.${cls} in the catalog, or ${variable} for a run` }
    const entry = this.#catalog.entry(row)
    if (entry.class !== cls) throw new Error(`the role ${role} binds ${row}, a ${entry.class} row, to a program of the ${cls} class`)
    if (cls === "classifier" && this.#factory.classify === undefined) return { absent: "the composed models cannot classify" }
    if (cls === "live" && this.#factory.openLive === undefined) return { absent: "no live session opens in this composition" }
    return { row }
  }

  /** The row a program's frames run on: the default generation model or a role's row, when it covers the modalities
   * the program names; else the first row of its class in catalog order that does. Asked what a picture showed, a
   * text-only row installed OCR for fourteen minutes and never answered (dev 2026-09-21, 36 generations). */
  #rowOf(program: ContextDescriptor): string {
    const cls = routineClass(program), role = program.model?.role ?? cls
    const binding = cls === "generation" && role === "generation" ? { row: this.#modelName } : this.#bindings.get(role)
    if (binding === undefined || "absent" in binding) throw new Error(`${program.name} is withheld on this machine: ${binding === undefined ? "its role was never bound" : binding.absent}`)
    const needs = program.model?.modalities
    if (needs === undefined || covers(this.#catalog, binding.row, needs)) return binding.row
    const row = this.#catalog.names(cls).find(name => covers(this.#catalog, name, needs))
    if (row === undefined) throw new Error(`${program.name} is withheld on this machine: no ${cls} row reads ${needs.input.join(", ")} and writes ${needs.output.join(", ")}`)
    return row
  }

  /** The generation model of a program: the default one, or its row opened once with the program's effort. */
  #generator(program: ContextDescriptor): Model {
    const row = this.#rowOf(program), effort = program.model?.effort
    if (row === this.#modelName && effort === undefined) return this.#model
    const key = `${row}\u0000${effort ?? ""}`
    let model = this.#generators.get(key)
    if (model === undefined) {
      model = this.#factory.create(row, { ...this.#overrides, ...(effort === undefined ? {} : { reasoningEffort: effort }) })
      this.#generators.set(key, model)
    }
    return model
  }

  #classifier(program: ContextDescriptor): Classifier {
    const row = this.#rowOf(program)
    let decision = this.#classifiers.get(row)
    if (decision === undefined) {
      decision = this.#factory.classify!(row)
      this.#classifiers.set(row, decision)
    }
    return decision
  }

  select(name: string): void {
    if (this.world.busy) throw new Error("cannot select a model while the machine is running")
    const model = this.#factory.create(name, this.#overrides)
    this.#modelName = name
    this.#model = model
    this.#generators.clear()
  }

  async shutdown(force = false): Promise<void> {
    await this.#accountProfile?.close()
    await this.#prospection.close()
    await this.#reflection.close()
    await this.#mailInbox?.close()
    await this.timers.close()
    await this.#recall?.close()
    await this.#calls.shutdown()
    await this.#recorders.shutdown()
    await this.world.shutdown()
    this.browsers.shutdown()
    await this.#browserHost?.close()
    this.casts.shutdown()
    await this.mcp.shutdown()
    await this.#computerTools.shutdown(force)
  }

  get activity(): Readonly<{ busy: boolean; processes: number; browsers: number; casts: number }> {
    return { busy: this.world.busy || this.#prospection.busy || this.#reflection.busy || this.#calls.active || this.#recorders.active || this.timers.pending().length > 0, processes: this.#computerTools.running, browsers: this.browsers.list().length, casts: this.casts.list().length }
  }

  /** The machine's own invocations before the model's first generation: a skill read, a page opened, its snapshot
   * taken, each landing as the machine's receipt in the window, so the model begins from the scene the deployment
   * prepared instead of spending a generation on each (WebArena 2026-09-16: the first three generations of 31 of 34
   * runs were the skill load, the browser open and the first snapshot, 15 percent of all generations). Each step is
   * resolved when its turn comes: a tool a page's automation binds is named after the open that bound it. */
  async prelude(steps: readonly PreludeStep[]): Promise<void> {
    // The prelude never faults the run: a step that failed stands in the window as the failure it met, and the steps
    // after it that name a tool the machine no longer offers are skipped; the model begins from what stands
    // (WebArena 2026-09-16: the browser did not start within its bound and the snapshot step faulted the run).
    let failed = false
    for (const step of steps) {
      let tool: Address | undefined
      let argument: Address
      if ("skill" in step) {
        const skill = this.#descriptorNamed(step.skill)
        if (skill === undefined) throw new Error(`the prelude names no skill of the seed: ${step.skill}`)
        tool = this.world.tool(LOAD_NAME)
        argument = appendValue(this.#memory, { from: reference(skill) })
      } else {
        tool = this.world.tool(step.tool)
        argument = appendValue(this.#memory, step.args)
      }
      if (tool === undefined) {
        if (failed) continue
        throw new Error(`the prelude names no tool the machine offers: ${"skill" in step ? LOAD_NAME : step.tool}`)
      }
      const settled = await this.world.settle([{ tool, argument }])
      failed ||= settled.failed
    }
  }

  /** A descriptor of the seed by its name, reached from the chat through the readings it lists and the routines it holds. */
  #descriptorNamed(name: string): Address | undefined {
    const seen = new Set<string>()
    const queue: Address[] = [this.#chat]
    while (queue.length > 0) {
      const address = queue.shift()!
      if (seen.has(address.toString())) continue
      seen.add(address.toString())
      const descriptor = contextDescriptorAt(this.#memory, address)
      if (descriptor === undefined) continue
      if (descriptor.name === name) return address
      queue.push(...(this.#memory.get(descriptor.system)?.edges ?? []), ...descriptor.tools)
    }
    return undefined
  }

  prepareUpdate(): Readonly<{ ready: boolean; reason?: string }> {
    if (this.#calls.active) return { ready: false, reason: "Your call is still active." }
    if (this.world.busy) return { ready: false, reason: "Berry is finishing your work." }
    if (this.#computerTools.commands) return { ready: false, reason: "Commands are still running on this computer." }
    const trace = this.world.trace()
    // Background facts do not activate the root. Retaining application bindings at boot must not make an
    // otherwise dormant computation look like unfinished model work.
    const untouched = trace.events.every(({ event }) => event.kind === "origin" || event.kind === "context" || (event.kind === "input" && event.source === "machine" && event.wake === false))
    const pending = this.world.sessions().map(session => session.sessid)
    while (pending.length) {
      const state = this.world.execution(pending.pop()!)
      if (!state) continue
      if (state.tools.length || (state.status === "ready" && !(untouched && state.registers.sessid.equals(trace.registers.sessid)))) return { ready: false, reason: "Unfinished work needs to settle before restarting." }
      pending.push(...state.children.map(child => child.frame))
    }
    return { ready: this.world.quiesce() }
  }
}

/** One durable machine identity, with replaceable execution generations. */
export class Composition {
  readonly #options: CompositionOptions
  readonly #directory: string
  readonly ready: Promise<void>
  readonly identity: string
  readonly media: MediaPeers
  /** What each session's generation is making right now, for the clients that watch: disposable, never the record. */
  readonly generations = new GenerationActivity(() => performance.now())
  #linkPreviews = new WebLinkPreviews(new PublicHttp())
  get linkPreviews(): WebLinkPreviews { return this.#linkPreviews }
  #runtime: Runtime | undefined
  #reset: Promise<void> | undefined
  #closed = false
  #unavailable = false
  #generation: string
  #lifetime = new AbortController()

  constructor(options: CompositionOptions) {
    if ((options.computer === undefined) !== (options.files === undefined)) throw new Error("custom Computer and Files must be supplied together for one workspace")
    this.#options = options
    this.media = options.media ?? new WebRtcPeers()
    this.#directory = resolve(options.environment.BERRY_DIR ?? join(ROOT, ".berry"))
    mkdirSync(this.#directory, { recursive: true })
    new RuntimeCompatibility(this.#directory).open()
    const identity = join(this.#directory, "identity")
    this.identity = existsSync(identity) ? readFileSync(identity, "utf8").trim() : randomUUID()
    if (!existsSync(identity)) writeFileSync(identity, this.identity, { mode: 0o600, flush: true })
    const generation = join(this.#directory, "generation")
    this.#generation = existsSync(generation) ? readFileSync(generation, "utf8").trim() : randomUUID()
    if (!existsSync(generation)) writeFileSync(generation, this.#generation, { mode: 0o600, flush: true })
    // A committed reset intent survives process death. Do not reopen partial data.
    if (existsSync(join(this.#directory, "reset-pending"))) this.ready = this.reset()
    else { this.#runtime = new Runtime(options, this.generations); this.ready = this.#runtime.ready }
  }

  get #current(): Runtime {
    if (!this.#runtime) throw new Error("machine is resetting")
    return this.#runtime
  }
  get environment(): Environment { return this.#current.environment }
  /** The machine's secrets and the guard they teach: the Settings door and the input door write through the owner. */
  get secrets(): Secrets { return this.#current.secrets }
  get redactor(): Redactor { return this.#current.redactor }
  get timers(): Timers { return this.#current.timers }
  get recordings(): Recordings { return this.#current.recordings }
  get recall(): SemanticIndex { return this.#current.recall }
  get logger(): Logger { return this.#current.logger }
  get bind(): string { return this.#current.bind }
  get port(): number { return this.#current.port }
  get door(): string { return this.#current.door }
  get world(): World { return this.#current.world }
  get browsers(): Browsers { return this.#current.browsers }
  get pages(): Pages { return this.#current.pages }
  get casts(): Casts { return this.#current.casts }
  /** The machine's MCP connections, made by the model or by a page opening. */
  get mcp(): Mcp { return this.#current.mcp }
  get modelName(): string { return this.#current.modelName }
  get modelNames(): readonly string[] { return this.#current.modelNames }
  get liveModelNames(): readonly string[] { return this.#current.liveModelNames }
  get mediaRequests() { return this.#current.mediaRequests }
  get attention(): Attention { return this.#current.attention }
  get delivery(): NoticeDelivery | undefined { return this.#current.delivery }
  /** What this machine's generations have cost, and the budget they stand under. */
  usage(): UsagePage { return this.#current.meter.page() }
  /** The machine's own invocations before the model's first generation; see Runtime.prelude. */
  prelude(steps: readonly PreludeStep[]): Promise<void> { return this.#current.prelude(steps) }
  get generation(): string { return this.#generation }
  get lifetime(): AbortSignal { return this.#lifetime.signal }
  get resetting(): boolean { return this.#unavailable || this.#reset !== undefined || !this.#runtime }
  get updating(): boolean { return this.#runtime?.world.quiescent ?? false }
  async prepareUpdate(): Promise<Readonly<{ ready: boolean; reason?: string }>> {
    await this.ready
    if (this.#closed || this.resetting) return { ready: false, reason: "The machine is not ready to restart." }
    return this.#current.prepareUpdate()
  }
  cancelUpdate(): void { this.#runtime?.world.release() }
  get activity(): Runtime["activity"] {
    return this.resetting || this.updating ? { busy: true, processes: 0, browsers: 0, casts: 0 } : this.#current.activity
  }
  select(name: string): void { if (this.resetting || this.updating) throw new Error("machine is unavailable"); this.#current.select(name) }
  get callName(): string { return this.#current.callName }
  interrupt(session?: Address): Promise<boolean> { return this.#current.interrupt(session) }
  sessionKind(target: Address): SessionKind { return this.#current.sessionKind(target) }

  startCall(options: VoiceCallOptions): Promise<VoiceCall> {
    if (this.#closed || this.resetting || this.updating) throw new Error("machine is unavailable")
    return this.#current.startCall(options)
  }
  get recordingOffered(): boolean { return this.#current.recordingOffered }
  startRecording(options: RecordingOptions): Promise<Recording> {
    if (this.#closed || this.resetting || this.updating) throw new Error("machine is unavailable")
    return this.#current.startRecording(options)
  }

  reset(): Promise<void> {
    if (this.#closed) return Promise.reject(new Error("machine is closed"))
    if (this.updating) return Promise.reject(new Error("machine is preparing to restart"))
    if (this.#reset) return this.#reset
    this.#reset = Promise.resolve().then(async () => {
      this.#linkPreviews = new WebLinkPreviews(new PublicHttp())
      const options = this.#options
      const workspace = resolve(options.environment.BERRY_WORKSPACE ?? join(this.#directory, "workspace"))
      const contains = (parent: string, child: string) => child === parent || child.startsWith(`${parent}${sep}`)
      if (contains(this.#directory, ROOT) || (!options.computer && contains(workspace, this.#directory))) throw new Error("reset directories overlap installation or machine control state")
      const wire = options.environment.BERRY_WIRE_DIR ? resolve(options.environment.BERRY_WIRE_DIR) : undefined
      if (wire && (contains(wire, this.#directory) || contains(wire, ROOT))) throw new Error("wire directory is not exclusively owned runtime data")
      const held = this.#runtime
      const computer = options.computer ?? held?.computer ?? new HostComputer({
        root: options.environment.BERRY_WORKSPACE ?? join(this.#directory, "workspace"),
        journal: options.environment.BERRY_JOURNAL_DIR ?? join(this.#directory, "journal"),
        isolated: false, environment: options.environment,
      })
      if (!computer.reset) throw new Error("this Computer does not support a full reset")
      this.#unavailable = true
      // The log outlives the reset: it is the one thing that explains the machine that is being erased, so a reset
      // says so in it and never removes it (2026-09-20: the reset removed LOG_FILE, and a hosted machine that had run
      // for hours held the 38 lines written since its last reset, none of them about the task the owner asked of).
      const log = options.environment.LOG_FILE ? resolve(options.environment.LOG_FILE) : undefined
      const logger = (held?.logger ?? new Logger("berry", new LogConfig(options.environment.LOG), logSink(options.environment))).channel("machine")
      const began = performance.now()
      logger.info("machine.reset", () => { let sessions = 0; try { sessions = held?.world.sessions().length ?? 0 } catch { /* a machine that never started holds none */ } return { phase: "begin", generation: this.#generation, sessions } })
      const marker = join(this.#directory, "reset-pending")
      writeFileSync(marker, "reset\n", { mode: 0o600, flush: true })
      this.#lifetime.abort()
      await held?.shutdown(true)
      this.#runtime = undefined
      await computer.reset()
      // Preserve only the durable intent until all physical resources and the
      // fresh seed are ready. Account credentials are outside these owned paths.
      await eraseDirectory(this.#directory, ["reset-pending", "identity", WRITER_LOCK_FILE, ...(log !== undefined && dirname(log) === this.#directory ? logFileNames(basename(log), { bytes: LOG_ROTATION.bytes, kept: positive(options.environment.LOG_FILE_KEPT, LOG_ROTATION.kept) }) : [])])
      new RuntimeCompatibility(this.#directory).open()
      if (wire) await eraseDirectory(wire)
      const generation = randomUUID()
      writeFileSync(join(this.#directory, "generation"), generation, { mode: 0o600, flush: true })
      const fresh = new Runtime(options, this.generations)
      await fresh.ready
      this.#runtime = fresh
      await rm(marker)
      this.#generation = generation
      this.#lifetime = new AbortController()
      this.#unavailable = false
      fresh.logger.channel("machine").info("machine.reset", { phase: "done", generation, ms: Math.round(performance.now() - began) })
    }).finally(() => { this.#reset = undefined })
    return this.#reset
  }

  async shutdown(): Promise<void> {
    this.#closed = true
    this.#lifetime.abort()
    await this.#reset?.catch(() => undefined)
    // A pending reset may have replaced the generation while shutdown waited.
    this.#lifetime.abort()
    await this.#runtime?.shutdown()
  }
}
