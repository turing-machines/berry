import { errorMessage } from "./utils/errors.cjs"
import { observeSafely } from "./utils/observation.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "./utils/json.ts"
import { Address } from "./memory/address.ts"
import { edgeSet, type Block } from "./memory/block.ts"
import { exportBundle, importBundle, type Bundle } from "./memory/bundle.ts"
import type { Memory } from "./memory/memory.ts"
import type { Context, Model } from "./model.ts"
import { ContextOverflow, REASONING_WALL_REASON, contextInstructions } from "./model.ts"
import { Processor, type ExecutionTrace, type InputContent, type ProcessorOptions, type ProcessorTrace, type StandingState } from "./processor/processor.ts"
import type { ProcessorStatus } from "./processor/execution.ts"
import { computationStart, contextInvocation, line, predecessor, type Registers } from "./processor/registers.ts"
import { ExecutionTree } from "./processor/execution-tree.ts"
import { adoptions, compact, maintenanceReturn, viewAt, windowFill, type Compactor, type Pressure, type WindowPolicy } from "./processor/compaction.ts"
import { appendValue, encodeValue, RETURN_VIA, ROUTE_VIA, type Tool, type ToolInvocation } from "./processor/invocation.ts"
import { parseReference, reference } from "./processor/references.ts"
import { appendContent, decodeContent, eventReader, inputOptions, invocationAt, isInvocation, readEvent, requestId, type EventReader, type InputOptions, type PersonClock } from "./processor/record.ts"
import { REFERENCE_PREFIX } from "./utils/reference-text.ts"
import { contextDescriptorAt, readContextDescriptor, toolLabelAt } from "./processor/context-descriptor.ts"
import { callSubject, returnWords, sessionAsked, sessionDoing, sessionEnd, sessionHeard, sessionHolds, sessionLeft, sessionMade, sessionRequest, sessionTitle, type Cancellation, type Failure } from "./processor/session-view.ts"
import { contextBytes, mediaBytes } from "./processor/context-size.ts"
import { binaryMediaType } from "./utils/media.ts"
import { validateSchema } from "./utils/schema.ts"

export interface HeadStorage {
  read(): Address | undefined
  compareExchange(expected: Address | undefined, replacement: Address): boolean | Promise<boolean>
}

/** Host effects lower to existing transitions. No callback receives a writable head. */
export type HostEffect =
  | Readonly<{ kind: "invoke"; target: Address; argument: Address }>
  | Readonly<{ kind: "input"; to: Address; content: InputContent; options?: InputOptions }>
/** `wake`: the publication itself wakes the root line, where every other stands as evidence that wakes nothing: an
 * ending the person must be told of by the line that promised it, one event that the feed shows and the chat answers. */
export type HostPublication = Readonly<{ value: Address; effect?: HostEffect; wake?: true }>
export type PublishedValue = Readonly<{ value: Address; active: boolean; toRoot?: boolean }>

/** An instant as a clock `offset` minutes east of UTC reads it, ISO 8601 with that offset. */
export const localTime = (utc: string, offset: number): string => {
  const sign = offset < 0 ? "-" : "+", minutes = Math.abs(offset)
  return `${new Date(Date.parse(utc) + offset * 60_000).toISOString().slice(0, 19)}${sign}${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`
}

/** Model selection is Machine scheduling state, judged fresh from the record at the registers' head; it is never embedded in a Block. */
export type ModelSelection = (target: Address, registers: Registers) => Model

/** The numeric face: a value's numbers, booleans and nulls are diagnostics; its words are payload and stay in the record. */
export type Facts = Readonly<Record<string, number | boolean | null>>

export type MachineTrace =
  | Readonly<{ kind: "machine.return"; from: string; to: string; value: string; wake: boolean }>
  | Readonly<{ kind: "machine.start"; head: string; restored: boolean }>
  | Readonly<{ kind: "machine.head"; before?: string; after: string; transition: "origin" | "input" | "observation" | "step" | "selection" | "result" | "base" | "fold" | "context" }>
  | Readonly<{ kind: "machine.compaction"; head: string; base: string; result: string; beforeBytes: number; afterBytes: number }>
  | Readonly<{ kind: "machine.fold"; head: string; by: string; entries: number; beforeBytes: number; afterBytes: number }>
  | Readonly<{ kind: "machine.routing"; line: string; session: string; continues?: string; request: string; how: string }>
  | Readonly<{ kind: "machine.launch"; line: string; session: string; routine: string; request?: string; asked?: string; how: string }>
  | Readonly<{ kind: "machine.send"; from: string; to: string; caller: boolean; delivered: boolean; continues?: string; reason?: string; value: string }>
  | Readonly<{ kind: "machine.publication"; via: string; value: string; facts: Facts; words?: string; invoked: boolean; effect?: "invoke" | "input"; to?: string; wake?: boolean }>
  | Readonly<{ kind: "machine.compaction.start"; head: string; request: string; pressure: Pressure; by: string }>
  | Readonly<{ kind: "machine.model"; head: string; target: string; sessid: string; frame?: string; request: string; turn: number; step: number; frameSteps: number; elapsedMs?: number; remainingMs?: number }>
  | Readonly<{ kind: "machine.model.end"; head: string; step: number; finishReason: string; items: number }>
  /** The window's anatomy before a generation: its bytes by kind, the pictures riding whole, and how many leading
   * messages stand unchanged since the last window, so a cache loss has a named cause (a scrolled picture, a
   * compaction, a wall's chain stepping back) and the stubs' and the compactor's policies have their numbers. */
  | Readonly<{ kind: "machine.window"; head: string; request: string; run: string; step: number; messages: number; stable: number; bytes: Readonly<Record<string, number>>; pictures: readonly string[] }>
  /** A cycle's seconds by owner: the model's, the tools' and the machine's own between the generation's end and the
   * next admission, so the harness's share of the pace is a number and not a remainder. */
  | Readonly<{ kind: "machine.cycle"; request: string; run: string; step: number; modelMs: number; toolsMs: number; doorMs: number; overheadMs: number }>
  /** overflow: the provider refused the window's size; `window` the input tokens the frame's program is measured
   * against from now on, `compacted` whether a compaction shrank the window so the generation runs again. */
  | Readonly<{ kind: "machine.model.failed"; head: string; sessid: string; frame?: string; request: string; step: number; cancelled: boolean; reason: string; overflow?: Readonly<{ window?: number; compacted: boolean }> }>
  | Readonly<{ kind: "machine.state.begin"; head: string }>
  | Readonly<{ kind: "machine.state.end"; head: string; status: ProcessorStatus; history: number; children: number; tools: number }>
  | Readonly<{ kind: "machine.tool.begin"; sessid: string; request: string; slot: number; tool: string; name: string; subject?: string; argument: string; argumentBytes: number; facts: Facts }>
  | Readonly<{ kind: "machine.tool.end"; sessid: string; request: string; slot: number; name: string; subject?: string; outcome: "success" | "failure" | "cancelled"; value?: string; valueBytes?: number; facts?: Facts; reason?: string }>
  | Readonly<{ kind: "machine.wait"; head: string; active: number }>
  | Readonly<{ kind: "machine.wake"; head: string; active: number }>
  | Readonly<{ kind: "machine.invocation.failure"; request: string; slot: number; reason: string }>
  | Readonly<{ kind: "machine.run.begin"; head: string; maxSteps: number }>
  | Readonly<{ kind: "machine.run.end"; head: string; steps: number }>
  | Readonly<{ kind: "machine.run.cancelled"; head: string; steps: number }>
  | Readonly<{ kind: "machine.fault"; head?: string; reason: string }>
  | Readonly<{ kind: "machine.exhausted"; head: string }>

export type MachineObserver = (event: MachineTrace | ProcessorTrace) => void

/** Optional host policy redirects an invocation into input on an existing session.
 * The scheduler never interprets application argument fields. */
export type InvocationRoute = Readonly<{ how: string; continued?: Readonly<{ session: Address; content: InputContent }> }>

/** One session of the machine as the one view shows it: its identity and head, its routine, what it was asked, its
 * standing, whether it works, the line that launched it and what it is at now. */
export type SessionView = Readonly<{ sessid: Address; head: Address; name: string; status: "terminal" | "waiting" | "ready"; busy: boolean; request?: string; launcher?: Address; caller?: Address; launchedBy?: string; doing?: string
  /** What the person asked, in their own words, where the record binds them to the launch: the input the asking
   * generation answered. `request` stays what the asking line passed the session, its own elaboration of them. */
  asked?: string
  title?: string
  /** What the session's calls were about, newest first, each `tool: subject`: its searches, pages, files, asks. */
  holds?: readonly string[]
  /** What it made, newest first: the files it wrote, each by its path, and the screens it stored. */
  made?: readonly string[]
  /** The words it heard after its launch, newest first: refinements and answers. */
  heard?: readonly string[]
  /** How an ended session ended is one fact of the record, read by `sessionEnd` alone: with neither of these, it
   * returned. Interrupted, by the person or by a line on their word, never with a result. */
  cancelled?: Cancellation
  /** Closed by the machine on a fault, never with a result. */
  failed?: Failure }>

/** A session's standing as a line reads it, in its observation and in the receipt of a request routed into the
 * session alike: whether it works, what it is at, what it made and what it holds. */
const sessionStanding = (session: SessionView): Readonly<Record<string, Json>> => ({ state: session.busy ? "working" : session.status === "terminal" ? session.failed !== undefined ? "failed" : session.cancelled !== undefined ? "cancelled" : "ended" : session.status === "waiting" ? "waiting for input" : "idle",
  ...(session.failed === undefined ? {} : { reason: session.failed.reason }),
  ...(session.doing === undefined ? {} : { doing: session.doing }), ...(session.made === undefined ? {} : { made: [...session.made] }), ...(session.holds === undefined ? {} : { holds: [...session.holds] }) })

export type MachineOptions = Readonly<{
  memory: Memory
  heads: HeadStorage
  model: ModelSelection
  resultBytes: number
  inspection?: ProcessorOptions["inspection"]
  /** The pictures scroll: bytes of pictures a window shows, newest first; the composition ties it to the byte bound. */
  mediaBytes?: number
  tools?: readonly Tool[]
  /** The tools the machine's standing connections bring, read as they stand. */
  connected?: () => readonly Tool[]
  observe?: MachineObserver
  yield?: (signal?: AbortSignal) => Promise<void>
  frameSteps?: number
  /** Resident independent spaces, including the chat. */
  maxSessions?: number
  /** A yielded computation retains its owner and has a bounded input wait. */
  inputTimeoutMs?: number
  /** A line held open from outside the machine: its holder ends it, so its input wait has no clock of the machine's.
   * A call is one, held by the person through its media session, whose closing ends it. */
  held?: (registers: Registers) => boolean
  clock?: () => number
  /** UTC wall time is evidence for time-sensitive work, separate from monotonic scheduling. */
  utcNow?: () => string
  /** One clock: the deadline is an instant on the machine's clock, not a span from each run's start, so every run
   * opened under it observes the same remaining wall clock the operator quotes; the observation counts it down. */
  deadlineAt?: number
  /** The clock's zero reserves the return: within this many milliseconds of the deadline the next generation is the
   * last admitted, compiled without tools so its words are the return; at zero no generation is admitted. */
  returnReserveMs?: number
  /** The observation names what lives: what the composition holds alive outside the record (attached processes),
   * sampled into the observation before each generation. */
  live?: () => readonly Json[] | Promise<readonly Json[]>
  /** Optional application context, already a standing JSON Block. Sampled and
   * recorded with each observation; Machine assigns it no domain meaning. */
  background?: (target: Address, registers: Registers) => Address | undefined
  /** Portable working-window bound. An inherited frame also reserves one frozen
   * source window; automatic compaction starts at half the working bound. */
  contextBytes?: number
  /** The window is the model's: the selected model's context length in its own tokens, when the catalog names it;
   * with it, the fill is the provider's own count of the last generation, and compaction starts at contextPressure
   * (default 0.75) of the length. Without it, the projection's bytes stand in, at half of contextBytes. */
  contextTokens?: (target: Address, registers: Registers) => number | undefined
  contextPressure?: number
  /** A routine whose organ this machine lacks: withheld from the surface with the words returned. */
  withheld?: (routine: Address) => string | undefined
  /** The machine's own routines, the compaction, attention, the speaking classifier, the summaries: their sessions are the host's
   * classifications and reports, never sessions a model or a person addresses, so no view lists them. */
  own?: (routine: Address) => boolean
  routing?: (invocation: ToolInvocation) => Promise<InvocationRoute>
  /** Optional host policy supplies the argument for a new invocation of an ended session's routine; `routed`, the
   * argument of the call the routing sent there, whose words the new invocation then carries as its own. */
  relaunch?: (sessid: Address, routed?: Address) => Address | undefined
  /** The compaction mechanisms in order; an empty list disables automatic compaction. */
  compactors?: (root: Address) => readonly Compactor[]
}>

export type RunResult = Readonly<{ head: Address; steps: number }>

/** The run's budget is spent, the clock's zero or the step cap: it unwinds every frame without joining any, and the
 * run returns what stands at its head, never a fault (schemelike-metacircular-eval 2026-09-09: the cap threw with
 * 3 min 57 s left and the run was scored as infrastructure). */
class Exhausted extends Error {
  constructor() { super("the run's budget is spent") }
}
class FinishComputation extends Error {
  readonly value: Address
  readonly complete: boolean
  constructor(value: Address, complete: boolean) { super("computation was closed by its owner"); this.value = value; this.complete = complete }
}

type RunBudget = { start: Address; steps: number; controls: number; maxSteps: number; started?: number }

type Settlement =
  | Readonly<{ ok: true; kind: "child"; head: Address }>
  | Readonly<{ ok: true; kind: "tool"; request: Address; slot: number; value: Address }>
  | Readonly<{ ok: false; request: Address; slot: number; error: unknown }>


const FACTS_LIMIT = 24

/** The numeric face of a JSON value in Memory: its top-level numbers, booleans and nulls, bounded; no words. */
const face = (memory: Memory, address: Address): Readonly<{ bytes: number; facts: Facts }> => {
  const block = memory.get(address)
  if (block === undefined) return { bytes: 0, facts: {} }
  const bytes = block.data().length
  try {
    const held = decodeJson(block.data())
    if (!isJsonObject(held)) return { bytes, facts: {} }
    return { bytes, facts: Object.fromEntries(Object.entries(held).filter(([, value]) => typeof value === "number" || typeof value === "boolean" || value === null).slice(0, FACTS_LIMIT)) as Facts }
  } catch {
    return { bytes, facts: {} }
  }
}

/** Refusals of a window's size in a row, with nothing generated between, that a frame answers by compacting and
 * generating again; the next one ends it, since compaction that no longer frees room cannot make it fit. */
const OVERFLOW_RETRIES = 3

/** A trace's head of a text: what a person reads in a log line, never the text. */
const TRACE_HEAD = 300
const traceHead = (text: string): string => text.length <= TRACE_HEAD ? text : text.slice(0, TRACE_HEAD)
/** What a call was about, as the one view reads it from the call's own argument. */
const subjectAt = (memory: Memory, argument: Address): string | undefined => {
  try { return callSubject(decodeJson(memory.get(argument)!.data())) } catch { return undefined }
}
/** The words a published value carries for a person, where it carries any: a reminder's, an ending's. */
const wordsAt = (memory: Memory, address: Address): string | undefined => {
  try {
    const held = decodeJson(memory.get(address)!.data())
    if (!isJsonObject(held)) return undefined
    const action = held["action"]
    const words = [held["text"], held["title"], isJsonObject(action) ? action["words"] : undefined, isJsonObject(action) ? action["kind"] : undefined].find(value => typeof value === "string" && value !== "")
    const said = [typeof held["kind"] === "string" ? held["kind"] : undefined, typeof held["status"] === "string" ? held["status"] : undefined, typeof held["at"] === "string" ? held["at"] : undefined, typeof words === "string" ? words : undefined].filter(part => part !== undefined).join(" ")
    return said === "" ? undefined : traceHead(said)
  } catch { return undefined }
}

class InvocationFailure extends Error {
  constructor(error: unknown) {
    super(errorMessage(error), { cause: error })
  }
}

type Transition = Extract<MachineTrace, { kind: "machine.head" }>["transition"]
type Publish = (advance: () => Address, transition: Transition | (() => Transition)) => Promise<void>
type ExecutionLine = Readonly<{ head: () => Address; publish: Publish }>

/** The window's anatomy: bytes by the kind of message that carries them, the pictures riding whole, and a digest per
 * message for the prefix that stands from one window to the next. */
const windowAnatomy = (context: Context): Readonly<{ bytes: Readonly<Record<string, number>>; pictures: readonly string[]; digests: readonly string[] }> => {
  const bytes: Record<string, number> = { system: Buffer.byteLength(contextInstructions(context)), inputs: 0, words: 0, calls: 0, receipts: 0, rejections: 0, observation: 0, pictures: 0 }
  const pictures: string[] = []
  const digests: string[] = []
  for (const message of context.messages) {
    let text = 0
    for (const part of message.content) {
      if (part.kind === "text") text += Buffer.byteLength(part.text)
      else if (/^(image|video|audio)\//.test(part.mediaType)) { bytes["pictures"] = (bytes["pictures"] ?? 0) + part.data.length; pictures.push(part.address) }
      else text += part.data.length
    }
    const kind = message.role === "assistant" ? "words" : message.role === "tool" ? "receipts"
      : "source" in message ? ("observation" in message && message.observation === true ? "observation" : "rejection" in message && message.rejection === true ? "rejections" : "receipts") : "inputs"
    bytes[kind] = (bytes[kind] ?? 0) + text
    if (message.role === "assistant" && message.calls !== undefined) { const calls = Buffer.byteLength(JSON.stringify(message.calls)); bytes["calls"] = (bytes["calls"] ?? 0) + calls }
    digests.push(Address.hash(new TextEncoder().encode(JSON.stringify({ role: message.role, ...("source" in message ? { source: message.source } : {}), content: message.content.map((part) => part.kind === "text" ? part.text : `${part.mediaType}:${part.address}`), ...(message.role === "assistant" && message.calls !== undefined ? { calls: message.calls } : {}) }))).toString())
  }
  return { bytes, pictures, digests }
}

/** Owns the selected head and schedules Processor frames to completion. */
export class Machine {
  readonly #memory: Memory
  readonly #heads: HeadStorage
  readonly #model: ModelSelection
  readonly #observe: MachineObserver | undefined
  readonly #yield: MachineOptions["yield"]
  readonly #frameSteps: number | undefined
  readonly #maxSessions: number
  readonly #inputTimeoutMs: number
  readonly #held: MachineOptions["held"]
  readonly #clock: MachineOptions["clock"]
  readonly #utcNow: MachineOptions["utcNow"]
  readonly #processor: Processor
  readonly #tree: ExecutionTree
  readonly #listeners = new Set<(head: Address) => void>()
  #head: Address | undefined
  #publication: Promise<void> = Promise.resolve()
  #pendingPublications = 0
  #persistenceFailure: Error | undefined
  #stopping = false
  #driving = false
  #wakeScheduler: (() => void) | undefined
  readonly #paused = new Set<string>()
  /** Whether this run leaves the root as it stands: a session's own launch or ending asked for the run, and the root
   * had no open work of its own. A waking input, an invocation of its own or an explicit resume lifts it. */
  #rootIdle = false
  readonly #inputWakes = new Map<string, () => void>()
  readonly #executors = new Map<string, Readonly<{ controller: AbortController; ended: Promise<void> }>>()
  /** Returned sessions whose ending needs no further delivery: already delivered, or launched by the host rather than
   * called by a line. Receipts and origins are append-only, so membership never lapses. Rescanning every line on each
   * commit for sessions that ended long ago made every commit grow with the machine's age. */
  readonly #settled = new Set<string>()
  /** Whether the record's earlier deliveries were read into `#settled`: once per process, at the first ending. */
  #deliveredRead = false
  /** Endings an earlier commit could not hand to any line; each later commit tries them again. */
  readonly #undelivered = new Set<string>()
  /** Whether a session's routine is the machine's own, decided once from its immutable origin: listing ended work
   * newest first otherwise reread every classification's origin on its way to the tasks. */
  readonly #own_ = new Map<string, boolean>()
  /** Who launched a session is fixed at its origin; folding the launching line's historic head again on every
   * listing grew with that line's length. */
  readonly #launchers = new Map<string, Readonly<{ launcher?: Address; caller?: Address; launchedBy?: string }>>()
  /** Each listed session's view at the head it was read at, a content address: all a view says but `busy` is a
   * function of that head, so an unchanged or ended session is not read again. Every client refresh reread up to 33
   * views, each through its request, its newest words and what it holds and made. */
  readonly #views = new Map<string, Readonly<{ head: Address; view: SessionView }>>()
  /** The newest clock of a person each computation knows, by the head it was read at: an admission reads its line back
   * only to that head. Reading back to the newest typed input on every admission cost a long task its whole line and
   * the root's every event since the person last typed, each step (a 61-step task spent 44 s there on a record whose
   * inputs carried no clock). */
  readonly #clocks = new Map<string, Readonly<{ head: Address; clock: PersonClock | undefined }>>()
  readonly #deadlineAt: number | undefined
  readonly #returnReserveMs: number
  /** The pace: the round trip from one admission to the next, the model's time with its tools and the machine's own,
   * so a forecast of how many more fit counts what a generation costs the clock (circuit-fibsqrt 2026-09-09: "about
   * 21 more fit" from model seconds alone, then two 120 s generator runs). */
  readonly #paceMs: number[] = []
  /** The generations that ended at the reasoning wall and the hidden time they cost: the gauge names them, so the
   * model reads its own spiral in the pace and not only in each rejection. */
  readonly #walls = { count: 0, ms: 0 }
  /** the reserve is the return's cost: the model time of this machine's productive generations, whose median with the
   * constant reserves the last, tool-less one; a round trip with its tools and waits is the pace, not the return
   * (count-dataset-tokens 2026-09-10: two 300 s waits the model chose moved the reserve 21 to 230 s and back). */
  readonly #returnMs: number[] = []
  readonly #live: MachineOptions["live"]
  readonly #background: MachineOptions["background"]
  readonly #contextBytes: number
  readonly #withheld: MachineOptions["withheld"]
  readonly #own: MachineOptions["own"]
  readonly #routing: MachineOptions["routing"]
  readonly #relaunchArgument: MachineOptions["relaunch"]
  readonly #compactorsOf: MachineOptions["compactors"]
  #compactors: readonly Compactor[] = []
  readonly #contextTokens: MachineOptions["contextTokens"]
  /** The input a provider said fits, by program: below the catalog's window once a refusal of its size proved it
   * smaller, for this process's life; a restart reads the catalog again and the next refusal narrows it again. */
  readonly #narrowed = new Map<string, number>()
  readonly #contextPressure: number
  #compactionTargets: readonly Address[] = []

  constructor(options: MachineOptions) {
    this.#maxSessions = options.maxSessions ?? 32
    if (!Number.isSafeInteger(this.#maxSessions) || this.#maxSessions < 1) throw new Error("maxSessions must be a positive integer")
    this.#contextBytes = options.contextBytes ?? 256 * 1024
    if (!Number.isSafeInteger(this.#contextBytes) || this.#contextBytes < 1 || this.#contextBytes > Math.floor(Number.MAX_SAFE_INTEGER / 2)) throw new Error("contextBytes must be a positive integer with room for one inherited reserve")
    this.#withheld = options.withheld
    this.#own = options.own
    this.#routing = options.routing
    this.#relaunchArgument = options.relaunch
    this.#compactorsOf = options.compactors
    this.#contextTokens = options.contextTokens
    this.#contextPressure = options.contextPressure ?? 0.75
    if (!(this.#contextPressure > 0 && this.#contextPressure <= 1)) throw new Error("contextPressure must lie in (0, 1]")
    if (options.frameSteps !== undefined && (!Number.isSafeInteger(options.frameSteps) || options.frameSteps < 1)) throw new Error("frameSteps must be a positive integer")
    this.#inputTimeoutMs = options.inputTimeoutMs ?? 300_000
    if (!Number.isSafeInteger(this.#inputTimeoutMs) || this.#inputTimeoutMs < 1 || this.#inputTimeoutMs > 2_147_483_647) throw new Error("inputTimeoutMs must be a positive timer duration")
    this.#held = options.held
    if (options.deadlineAt !== undefined && !Number.isFinite(options.deadlineAt)) throw new Error("deadlineAt must be a finite instant")
    this.#deadlineAt = options.deadlineAt
    this.#returnReserveMs = options.returnReserveMs ?? 15_000
    if (!Number.isSafeInteger(this.#returnReserveMs) || this.#returnReserveMs < 0) throw new Error("returnReserveMs must be a non-negative integer")
    this.#live = options.live
    this.#background = options.background
    this.#memory = options.memory
    this.#heads = options.heads
    this.#model = options.model
    this.#observe = observeSafely(options.observe)
    this.#yield = options.yield
    this.#frameSteps = options.frameSteps
    this.#clock = options.clock
    this.#utcNow = options.utcNow
    this.#processor = new Processor(options.memory, { resultBytes: options.resultBytes, launch: (invocation, target, argument) => this.launchFrom(invocation, target, argument), ...(options.connected === undefined ? {} : { connected: options.connected }), ...(options.inspection === undefined ? {} : { inspection: options.inspection }), ...(options.mediaBytes === undefined ? {} : { mediaBytes: options.mediaBytes }), ...(options.tools === undefined ? {} : { tools: options.tools }), ...(options.withheld === undefined ? {} : { withheld: options.withheld }), ...(options.observe === undefined ? {} : { observe: options.observe }) })
    this.#tree = new ExecutionTree(this.#processor)
  }

  start(): Promise<Registers>
  start(bundle: Bundle, argument: Address): Promise<Registers>
  start(bundle?: Bundle, argument?: Address): Promise<Registers> {
    return this.#serialize(async () => {
      if (this.#head !== undefined) throw new Error("machine is already started")
      const standing = this.#heads.read()
      let restored = false
      if (standing !== undefined) {
        if (bundle !== undefined || argument !== undefined) throw new Error("restored start takes neither Bundle nor argument")
        this.#head = standing
        const recovered = this.#recover(standing)
        if (!recovered.equals(standing)) await this.#commit(recovered, "result")
        this.#selectCompaction(contextInvocation(this.#memory, this.#processor.registers(recovered)).target, recovered)
        restored = true
      } else {
        if (bundle === undefined || argument === undefined) throw new Error("fresh start requires a Bundle and argument Address")
        const target = importBundle(this.#memory, bundle)
        this.#selectCompaction(target)
        const head = this.#processor.origin(target, argument)
        await this.#commit(head, "origin")
      }
      this.#observe?.({ kind: "machine.start", head: this.head.toString(), restored })
      return this.registers
    })
  }

  /** A restored line reads on: a call the machine held open to a tool of a connection that ended with its stop (a
   * page's automation, an MCP server) is answered here, on the record, with the fact that it was not made, in the
   * line that made it and in every frame and session below it; the model then reads the loss and connects again.
   * Nothing disappears: the call, its argument and this answer stand together (desktop 2026-09-16: a browser_evaluate
   * cut by the app's restart left the machine unable to start at all). */
  #recover(head: Address): Address {
    let current = head
    for (;;) {
      const orphan = this.#processor.orphans(current)[0]
      if (orphan === undefined) break
      const value = appendValue(this.#memory, { error: `${orphan.name} was not called: it belongs to a connection that ended when this machine stopped, before the call was made. Make the connection again (open the page again, connect the server again), then call it once more.`, unmade: true })
      current = this.#processor.settle(current, orphan.invocation, value)
    }
    const state = this.#processor.execution(current)
    for (const child of state.children) {
      const advanced = this.#recover(child.head)
      if (!advanced.equals(child.head)) current = this.#processor.select(current, advanced)
    }
    for (const session of state.sessions) {
      const advanced = this.#recover(session.head)
      if (!advanced.equals(session.head)) current = this.#processor.selectSession(current, advanced)
    }
    return current
  }

  async stop(): Promise<void> {
    if (this.#driving) throw new Error("cannot stop a running machine")
    this.#stopping = true
    try { await this.#publication; this.#head = undefined }
    finally { this.#stopping = false }
  }

  /** The host installs a context between runs; prior decisions and open children keep their own targets. */
  updateContext(bundle: Bundle): Promise<Registers> {
    return this.#serialize(async () => {
      if (this.#driving) throw new Error("cannot update context while the machine is running")
      const target = importBundle(this.#memory, bundle)
      const head = this.#processor.context(this.head, target)
      this.#selectCompaction(target, head)
      if (!head.equals(this.head)) await this.#commit(head, "context")
      return this.registers
    })
  }

  /** Whether a head is selected yet: a host may stand, and a server listen, before its machine starts. */
  get started(): boolean { return this.#head !== undefined }

  get head(): Address {
    const head = this.#head
    if (head === undefined) throw new Error("machine is not started")
    return head
  }

  get registers(): Registers {
    return this.#processor.execution(this.head).registers
  }

  get status(): ProcessorStatus {
    return this.#processor.status(this.head)
  }

  trace(): ExecutionTrace {
    return this.#processor.trace(this.head)
  }

  compile(identity?: Address): Context {
    const state = this.execution(identity)
    if (state === undefined) throw new Error("computation is outside this machine")
    return this.#processor.compile(state.registers.head)
  }

  execution(identity?: Address, read: EventReader = eventReader(this.#memory)) {
    return this.#tree.locate(this.head, identity ?? this.#processor.execution(this.head, read).registers.sessid, read)?.state
  }

  /** The computation a head of the record belongs to: the identity a launch's parent head names. */
  identityOf(head: Address): Address { return computationStart(this.#processor.registers(head)) }

  /** The machine's working lines: the root at the head, then every live session. Ended sessions are found by identity
   * or listed on request; nothing that runs per event walks the record's whole history. */
  #lines(read?: EventReader): readonly Readonly<{ sessid: Address; head: Address }>[] {
    const root = this.#processor.execution(this.head, read)
    return [{ sessid: root.registers.sessid, head: this.head }, ...root.sessions]
  }

  /** The root, then the live sessions; with `ended`, then the ended ones, the latest ending first. */
  sessions(options: Readonly<{ ended?: boolean }> = {}) {
    const read = eventReader(this.#memory)
    const lines = this.#lines(read).map(session => {
      const state = this.#processor.execution(session.head, read)
      return { ...session, status: state.status, busy: this.#working(state, read) }
    })
    if (options.ended !== true) return lines
    // An ended line with an executor may still be closing its open children.
    return [...lines, ...this.#processor.ended(this.head, read).map(session => ({ ...session, status: "terminal" as const,
      busy: this.#executors.has(session.sessid.toString()) && this.#working(this.#processor.execution(session.head, read), read) }))]
  }

  /** The one view of the machine's sessions, read from the record: each by its identity and routine, what it was
   * asked, whether it works or waits, which line launched it and what it is at now. A model reads it in its
   * observation, a classifier routine is handed it as state, a client lists it; one reader, so they never differ. Ended
   * sessions are left out unless asked for: what has ended is named by its ending, delivered where it belongs. The
   * machine's own routines, compaction, attention, the speaking classifier, the summaries, are never listed. */
  sessionsView(options: Readonly<{ ended?: boolean }> = {}): readonly SessionView[] {
    const read = eventReader(this.#memory)
    const lines = this.#lines(read)
    const views: SessionView[] = []
    // Live work is always shown; ended work fills what is left, the latest endings, shown in the order they ended.
    const ended = options.ended === true ? this.#processor.ended(this.head, read) : []
    const listed = [...lines, ...ended]
    for (const session of listed) {
      const view = this.#view(session, lines[0]!.sessid, read)
      if (view === undefined || view.status === "terminal" && options.ended !== true) continue
      views.push(view)
      if (views.length >= 33) break
    }
    const live = views.filter(view => view.status !== "terminal" || view.sessid.equals(lines[0]!.sessid))
    return [...live.slice(0, 1), ...views.filter(view => !live.includes(view)).reverse(), ...live.slice(1)]
  }

  /** One session as every reader sees it; undefined for the machine's own routines and withheld ones. */
  #view(session: Readonly<{ sessid: Address; head: Address }>, root: Address, read: EventReader): SessionView | undefined {
    const key = session.sessid.toString()
    let own = this.#own_.get(key)
    if (own === undefined) {
      try {
        const origin = read(session.sessid)
        own = origin.kind !== "origin" || this.#own?.(origin.target) === true
      } catch { own = true }
      this.#own_.set(key, own)
    }
    if (own) return undefined
    const origin = read(session.sessid)
    if (origin.kind !== "origin" || this.#withheld?.(origin.target) !== undefined) return undefined
    // Only a line an executor drives can be working; locating every listed session from the root to learn that it is
    // not reread the root and each line's program on every listing.
    const busy = this.#executors.has(key) && this.working(session.sessid, read)
    const held = this.#views.get(key)
    if (held !== undefined && held.head.equals(session.head)) return busy === held.view.busy ? held.view : { ...held.view, busy }
    const status = this.#processor.status(session.head)
    let name = "session"
    try { name = readContextDescriptor(this.#memory, origin.target).name } catch { /* A session without a readable routine keeps the plain name. */ }
    let known = this.#launchers.get(session.sessid.toString())
    if (known === undefined && origin.parent !== undefined) {
      try { known = this.#launcher(session.sessid, this.#processor.registers(origin.parent)) } catch { known = undefined }
    }
    const { launcher, caller, launchedBy } = known ?? {}
    const request = sessionRequest(this.#memory, origin.argument)
    const title = sessionTitle(this.#memory, origin.argument)
    const asked = sessionAsked(this.#memory, session.sessid, read)
    // An ended session says how it ended, the head of its words: a request that goes on with what a task found is
    // routed by that (desktop 2026-09-19: an ended task stood in the routing's ask with nothing under `doing`, and a
    // follow-up about the same thing at another source fell just under the threshold and began the search again).
    const doing = this.#processor.execution(session.head, read).control !== undefined ? "finishing" : sessionDoing(this.#memory, session.head, read)
    const end = status === "terminal" ? sessionEnd(this.#memory, session.head, read) : undefined
    // The root's own line is the conversation: what it holds and heard is its window, never a view's.
    const conversation = session.sessid.equals(root)
    const holds = conversation ? [] : sessionHolds(this.#memory, session.head, read)
    const made = conversation ? [] : sessionMade(this.#memory, session.head, read)
    const heard = conversation ? [] : sessionHeard(this.#memory, session.head, read, held === undefined ? {} : { since: { head: held.head, heard: held.view.heard ?? [] } })
    const view: SessionView = { sessid: session.sessid, head: session.head, name, status, busy, ...(request === undefined ? {} : { request }), ...(asked === undefined ? {} : { asked }),
      ...(title === undefined ? {} : { title }),
      ...(launcher === undefined ? {} : { launcher }), ...(caller === undefined ? {} : { caller }), ...(launchedBy === undefined ? {} : { launchedBy }), ...(doing === undefined ? {} : { doing }), ...(holds.length === 0 ? {} : { holds }), ...(made.length === 0 ? {} : { made }), ...(heard.length === 0 ? {} : { heard }),
      ...(end !== undefined && "cancelled" in end ? { cancelled: end } : {}), ...(end !== undefined && "failed" in end ? { failed: end } : {}) }
    // The views of the sessions listed lately; eviction changes work, never meaning.
    this.#views.delete(key)
    this.#views.set(key, { head: session.head, view })
    if (this.#views.size > 256) this.#views.delete(this.#views.keys().next().value!)
    return view
  }

  working(identity?: Address, read: EventReader = eventReader(this.#memory)): boolean {
    const state = this.execution(identity, read)
    return state !== undefined && this.#working(state, read)
  }

  /** Children are read at their own heads: locating each from the root made listing every session quadratic. */
  #working(state: StandingState, read: EventReader): boolean {
    if (!this.#executors.has(computationStart(state.registers).toString())) return false
    return state.status === "ready" || state.tools.length > 0 || state.children.some(child => this.#working(this.#processor.execution(child.head, read), read))
  }

  /** The newest clock of a person a line knows: the newest input that carries one, from the head back through the
   * callers' lines to the origin, read back only to the head this computation was last read at. */
  #latestClock(identity: Address, head: Address, read: EventReader): PersonClock | undefined {
    const key = identity.toString(), held = this.#clocks.get(key)
    let clock: PersonClock | undefined, met = false
    for (let cursor: Address | undefined = head; cursor !== undefined;) {
      if (held !== undefined && cursor.equals(held.head)) { met = true; break }
      const event = read(cursor)
      if (event.kind === "input" && event.clock !== undefined) { clock = event.clock; break }
      cursor = predecessor(this.#memory, event, read)
    }
    if (clock === undefined && met) clock = held!.clock
    this.#clocks.delete(key)
    this.#clocks.set(key, { head, clock })
    if (this.#clocks.size > 256) this.#clocks.delete(this.#clocks.keys().next().value!)
    return clock
  }

  /** One synchronous observation: the selected computation and its working
   * predicate share verified reads; the next observation reverifies through Memory. */
  observe(identity?: Address): Readonly<{ execution: StandingState | undefined; working: boolean }> {
    const read = eventReader(this.#memory)
    const execution = this.execution(identity, read)
    return { execution, working: execution === undefined ? false : this.working(computationStart(execution.registers), read) }
  }

  /** A new origin is an independent address space, owned by this machine.
   * Its causal parent is data, never an implicit join or cancellation edge. */
  launch(target: Address, argument: Address, parent?: Address): Promise<Address> {
    return this.#serialize(async () => {
      parent ??= this.head
      this.#admitSession()
      const launching = this.#processor.registers(parent)
      const owner = computationStart(launching)
      const route = this.#tree.locate(this.head, owner)
      if (route === undefined) throw new Error("session initiator is outside this machine")
      if (readContextDescriptor(this.#memory, target).session === true) {
        const request = this.#processor.invoke(route.state.registers.head, target, argument)
        const launched = this.#launchInvocation(this.#tree.replace(route, request), target, argument, request, 0)
        await this.#commit(launched.head, "result")
        return launched.sessid
      }
      const sessid = this.#processor.origin(target, argument, parent)
      this.#launcher(sessid, launching)
      await this.#commit(this.#processor.selectSession(this.head, sessid), "selection")
      return sessid
    })
  }

  /** UI and model requests share the same independent invocation and launch receipt. */
  #launchInvocation(head: Address, target: Address, argument: Address, request: Address, slot: number, declined = false): Readonly<{ head: Address; sessid: Address; receipt: Address }> {
    const descriptor = readContextDescriptor(this.#memory, target)
    validateSchema(decodeJson(this.#memory.get(argument)!.data()), descriptor.parameters, `${descriptor.name} arguments`)
    const sessid = this.#processor.origin(target, argument, request)
    const selected = this.#processor.selectSession(head, sessid)
    // A request that open work was weighed for and none took runs on its own, and its receipt says so: the line that
    // asked meant it perhaps as a refinement, and says to the person that it runs separately (Stan staging trace
    // 2026-09-23: the router doubted between the cancelled page task and new work four times).
    const receipt = appendValue(this.#memory, { sessid: reference(sessid), ...(declined ? { continued: false } : {}) })
    const launching = this.#processor.registers(request)
    this.#launcher(sessid, launching)
    const owner = computationStart(launching)
    const sender = this.#tree.locate(selected, owner)!
    return { head: this.#tree.replace(sender, this.#processor.result(sender.state.registers.head, request, slot, receipt)), sessid, receipt }
  }

  launchFrom(invocation: ToolInvocation, target: Address, argument: Address): Promise<Address> {
    // Host routing may perform model work; it must not hold the publication queue.
    return (this.#routing?.(invocation) ?? Promise.resolve<InvocationRoute>({ how: "no_routing" })).then(({ how: planned, continued }) => this.#serialize(async () => {
      let how = planned
      const identity = computationStart(this.#processor.registers(invocation.request))
      const source = this.#tree.locate(this.head, identity)
      if (source === undefined || !source.state.tools.some(tool => tool.request.equals(invocation.request) && tool.slot === invocation.slot && tool.tool.equals(invocation.tool) && tool.argument.equals(invocation.argument))) throw new Error("launch requires the pending invocation on the caller's line")
      if (continued !== undefined) {
        // The request goes on with a session the line launched: its words land on that line, a session that ended
        // going on in a new one of the same routine, and the receipt names the session the words reached.
        let head = this.head, sessid = continued.session, relaunched = false
        let route = this.#tree.locate(head, sessid)
        if (route !== undefined && route.state.status === "terminal") {
          // A session that ended goes on in a new one of the same routine, invoked on the line asking now, so its
          // ending returns to that line. Invoked on the line that first asked, it woke a call that had ended twenty
          // minutes earlier: the call spoke to no one, failed after a minute, and the ending went to that call's
          // parent instead of the call that asked (phone, 2026-09-21). The new invocation's argument is the routed
          // call's own, so the request arrives once, as its first message, never again as a routed input.
          const next = this.#continued(head, sessid, identity, argument)
          if (next !== undefined) { head = next.head; sessid = next.sessid; route = this.#tree.locate(head, sessid); relaunched = true }
        }
        if (route !== undefined && route.state.status !== "terminal" && this.#executors.get(sessid.toString())?.controller.signal.aborted !== true) {
          if (!relaunched) head = this.#tree.replace(route, this.#processor.input(route.state.registers.head, continued.content, { origin: { via: ROUTE_VIA, from: reference(identity) } }))
          // The receipt says where the words went and what stands there, as the one view reads the session the
          // request goes on with: a bare `continued` left the line that asked nothing true to say of the task (phone
          // call 2026-09-19).
          const standing = this.#processor.session(this.head, continued.session)
          const stands = standing === undefined ? undefined : this.#view(standing, this.registers.sessid, eventReader(this.#memory))
          const receipt = appendValue(this.#memory, { sessid: reference(sessid), continued: true, ...(sessid.equals(continued.session) ? {} : { continues: reference(continued.session) }), ...(stands === undefined ? {} : sessionStanding(stands)) })
          const sender = this.#tree.locate(head, identity)!
          head = this.#tree.replace(sender, this.#processor.result(sender.state.registers.head, invocation.request, invocation.slot, receipt))
          await this.#commit(head, "result")
          this.#awaken(sessid.toString())
          this.#wakeScheduler?.()
          this.#inputWakes.get(sessid.toString())?.()
          this.#observe?.({ kind: "machine.routing", line: identity.toString(), session: sessid.toString(), ...(sessid.equals(continued.session) ? {} : { continues: continued.session.toString() }), request: traceHead(continued.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")), how })
          return receipt
        }
        // The session the classifier named is gone: the request is work of its own.
        how = "continued_session_gone"
      }
      this.#admitSession()
      const { head: root, sessid, receipt } = this.#launchInvocation(this.head, target, argument, invocation.request, invocation.slot, how === "classified_new")
      await this.#commit(root, "result")
      if (this.#observe !== undefined) {
        // Both stand in the log, the person's words the launch binds and what the line made of them, so a task
        // judged or titled by a paraphrase is read from one line.
        const request = subjectAt(this.#memory, argument), asked = sessionAsked(this.#memory, sessid)
        this.#observe({ kind: "machine.launch", line: identity.toString(), session: sessid.toString(), routine: toolLabelAt(this.#memory, target), ...(request === undefined ? {} : { request: traceHead(request) }), ...(asked === undefined ? {} : { asked: traceHead(asked) }), how })
      }
      return receipt
    }, false))
  }

  /** Recorded while the launching head is current and its fold is held; a restart derives it once per session. */
  #launcher(sessid: Address, registers: Registers): Readonly<{ launcher: Address; caller: Address; launchedBy?: string }> {
    const caller = registers.sessid, parent = readEvent(this.#memory, caller)
    const known = { launcher: computationStart(registers), caller, ...(parent.kind === "origin" ? { launchedBy: readContextDescriptor(this.#memory, parent.target).name } : {}) }
    this.#launchers.set(sessid.toString(), known)
    return known
  }

  #admitSession(): void {
    const sessions = this.#processor.execution(this.head).sessions
    if (1 + sessions.length >= this.#maxSessions) throw Object.assign(new Error("machine concurrent computation limit reached"), { code: "effect_busy" })
  }

  /** Stop this exchange durably. The empty lifecycle return closes owned calls;
   * independent sessions continue, and new input can open the root again. */
  interrupt(): Promise<boolean> {
    return this.finish(this.registers.sessid, appendContent(this.#memory, []))
  }

  /** The address of a tool this machine offers by name: the record's own, the composition's and a standing connection's. */
  tool(name: string): Address | undefined {
    return this.#processor.tool(name)
  }

  /** The machine's own invocations settle: the pending tools of the root line run and their results land, and no
   * generation is admitted, so the model's next generation reads them as the machine's own receipts. The root alone:
   * a settle is the prelude of a run, before any other session stands. */
  settle(signal?: AbortSignal): Promise<Address> {
    if (this.#stopping) throw new Error("machine is stopping")
    if (this.#persistenceFailure) throw this.#persistenceFailure
    if (this.#driving) throw new Error("machine is already running")
    if (this.#processor.execution(this.head).sessions.length > 0) throw new Error("settle requires the root alone")
    const budgets: RunBudget[] = []
    this.#driving = true
    this.#paused.clear()
    return (async () => {
      try { await this.#schedule(0, budgets, signal) }
      finally { this.#driving = false }
      return this.head
    })()
  }

  /** Outside scheduling cannot overtake an admitted Model decision. */
  invoke(tool: Address, argument: Address): Promise<Address> {
    return this.#serialize(async () => {
      if (this.#driving) throw new Error("cannot invoke while the machine is running")
      const head = this.#processor.invoke(this.head, tool, argument)
      await this.#commit(head, "step")
      return head
    })
  }

  input(content: InputContent, options: InputOptions = {}): Promise<Address> {
    const metadata = inputOptions(options)
    return this.#serialize(async () => {
      const received = this.#received(this.head, content, metadata)
      if (received !== undefined) return received
      const head = this.#processor.input(this.head, content, metadata)
      await this.#commit(head, "input")
      if (metadata.wake !== false) {
        this.#awaken(this.registers.sessid.toString())
        this.#wakeScheduler?.()
        this.#inputWakes.get(this.registers.sessid.toString())?.()
      }
      return head
    })
  }

  /** A transport retry acknowledges the same durable input, including after a host restart. */
  #received(head: Address, content: InputContent, metadata: InputOptions): Address | undefined {
    if (metadata.inputId === undefined) return undefined
    const received = line(this.#memory, head).find(({ event }) => event.kind === "input" && event.inputId === metadata.inputId)
    if (received?.event.kind !== "input") return undefined
    const { clock: _clock, ...options } = metadata
    const candidate = this.#processor.input(received.event.predecessor, content, { ...options, ...(received.event.clock === undefined ? {} : { clock: received.event.clock }) })
    if (!candidate.equals(received.address)) throw new Error("input identity already belongs to different content")
    return received.address
  }

  /** A host capability's evidence and optional effect share the one durable
   * publication. Derivation runs against the latest head, so cancellation,
   * retries and concurrent resource updates cannot race a stale snapshot. */
  publish(via: string, derive: (head: Address) => HostPublication | undefined, invocation?: ToolInvocation, signal?: AbortSignal): Promise<PublishedValue | undefined> {
    return this.#serialize(async () => {
      signal?.throwIfAborted()
      const senderId = invocation === undefined ? undefined : computationStart(this.#processor.registers(invocation.request))
      if (invocation !== undefined) {
        const sender = this.#tree.locate(this.head, senderId!)
        if (!sender?.state.tools.some(tool => tool.request.equals(invocation.request) && tool.slot === invocation.slot && tool.tool.equals(invocation.tool) && tool.argument.equals(invocation.argument))) throw new Error("publication requires a pending invocation")
      }
      const proposed = derive(this.head)
      if (proposed === undefined) {
        if (invocation !== undefined) throw new Error("invoked publication requires a receipt")
        return undefined
      }
      const effect = proposed.effect
      const independent = effect?.kind === "invoke" && contextDescriptorAt(this.#memory, effect.target)?.session === true
      if (effect?.kind === "invoke" && !independent && (this.#driving || this.#processor.status(this.head) === "waiting")) throw Object.assign(new Error("machine is not ready for an outside invocation"), { code: "effect_busy" })
      if (independent) this.#admitSession()
      let head = this.#processor.input(this.head, [{ kind: "data", address: proposed.value, mediaType: "application/json" }], { source: "machine", origin: { via }, ...(proposed.wake === true ? {} : { wake: false }) })
      let recipient: string | undefined
      let session: string | undefined
      if (effect?.kind === "invoke" && independent) {
        const request = this.#processor.invoke(head, effect.target, effect.argument)
        head = this.#launchInvocation(request, effect.target, effect.argument, request, 0).head
      } else if (effect?.kind === "invoke") head = this.#processor.invoke(head, effect.target, effect.argument)
      else if (effect?.kind === "input") {
        const route = this.#tree.locate(head, effect.to)
        if (!route || (route.state.status === "terminal" && !effect.to.equals(this.registers.sessid)) || this.#executors.get(effect.to.toString())?.controller.signal.aborted) throw Object.assign(new Error("computation is closed"), { code: "computation_closed" })
        head = this.#tree.replace(route, this.#processor.input(route.state.registers.head, effect.content, effect.options))
        if (effect.options?.wake !== false) {
          recipient = effect.to.toString()
          session = route.state.registers.sessid.toString()
        }
      }
      if (invocation !== undefined) {
        const sender = this.#tree.locate(head, senderId!)!
        head = this.#tree.replace(sender, this.#processor.result(sender.state.registers.head, invocation.request, invocation.slot, proposed.value))
      }
      await this.#commit(head, invocation === undefined ? "input" : "result")
      if (this.#observe !== undefined) {
        const words = wordsAt(this.#memory, proposed.value)
        this.#observe({ kind: "machine.publication", via, value: proposed.value.toString(), facts: face(this.#memory, proposed.value).facts, ...(words === undefined ? {} : { words }), invoked: invocation !== undefined,
          ...(effect === undefined ? {} : { effect: effect.kind }), ...(effect?.kind === "input" ? { to: effect.to.toString(), wake: effect.options?.wake !== false } : {}), ...(proposed.wake === true ? { wake: true } : {}) })
      }
      if (session !== undefined) this.#awaken(session)
      if (recipient !== undefined) this.#inputWakes.get(recipient)?.()
      const root = this.registers.sessid
      if (proposed.wake === true) { this.#awaken(root.toString()); this.#inputWakes.get(root.toString())?.() }
      return { value: proposed.value, active: proposed.wake === true || (effect !== undefined && (effect.kind !== "input" || effect.options?.wake !== false)),
        ...(proposed.wake === true ? { toRoot: true } : effect?.kind === "input" ? { toRoot: effect.to.equals(root) } : effect?.kind === "invoke" ? { toRoot: !independent } : {}) }
    }, invocation === undefined)
  }

  /** Addressed outside input shares the same event and root selection commit.
   * Unlike root operator input it cannot revive a returned invocation. */
  inputTo(identity: Address, content: InputContent, options: InputOptions = {}): Promise<Address> {
    const metadata = inputOptions(options)
    return this.#serialize(async () => {
      let head = this.head
      let route = this.#tree.locate(head, identity)
      const received = route === undefined ? undefined : this.#received(route.state.registers.head, content, metadata)
      if (received !== undefined) return received
      // A composed policy may relaunch an ended routine; the original session stays terminal.
      if (route !== undefined && route.state.status === "terminal" && !identity.equals(this.registers.sessid)) {
        const continued = this.#continued(head, identity)
        if (continued !== undefined) { head = continued.head; identity = continued.sessid; route = this.#tree.locate(head, identity) }
      }
      if (route === undefined || (route.state.status === "terminal" && !identity.equals(this.registers.sessid)) || this.#executors.get(identity.toString())?.controller.signal.aborted) throw new Error("computation is closed")
      const delivered = this.#processor.input(route.state.registers.head, content, metadata)
      await this.#commit(this.#tree.replace(route, delivered), "input")
      if (metadata.wake !== false) {
        this.#awaken(route.state.registers.sessid.toString())
        this.#wakeScheduler?.()
        this.#inputWakes.get(identity.toString())?.()
      }
      return delivered
    })
  }

  /** Delivery and its acknowledgement become reachable in ONE root commit.
   * A crash therefore leaves either a pending send or its complete result,
   * never an acknowledged loss or a replayed delivery. */
  send(invocation: ToolInvocation, to: Address | "caller", value: Address): Promise<Address> {
    return this.#serialize(async () => {
      const identity = computationStart(this.#processor.registers(invocation.request))
      const source = this.#tree.locate(this.head, identity)
      if (source === undefined || !source.state.tools.some(tool => tool.request.equals(invocation.request) && tool.slot === invocation.slot && tool.tool.equals(invocation.tool) && tool.argument.equals(invocation.argument))) throw new Error("send does not belong to an open tool invocation")
      let destination: Address
      if (to === "caller") {
        const frame = source.state.registers.frame
        const event = readEvent(this.#memory, frame ?? source.state.registers.sessid)
        const parent = event.kind === "frame" ? event.request : event.kind === "origin" ? event.parent : undefined
        if (parent !== undefined) destination = computationStart(this.#processor.registers(parent))
        else {
          // A root has no caller of its own: its caller is the computation whose message it is answering, the newest
          // on its line (desktop 2026-09-18: a call's request was done and its answer sent to "caller" twelve times,
          // refused each time with nothing more said, while the call waited for it).
          const messenger = this.#messenger(source.state.registers.head)
          if (messenger === undefined) {
            // The refusal says what would work, since a line that reads only "no caller" repeats the call (living
            // model 2026-09-19: ten identical sends to `caller` while two tasks ran, each refused in the same words):
            // the open sessions by their references and requests, and the road a refinement takes.
            const open = this.sessionsView().filter(session => !session.sessid.equals(identity)).slice(0, 6)
              .map(session => `${reference(session.sessid)} (${session.name}${session.request === undefined ? "" : `: ${session.request.slice(0, 80)}`})`)
            throw new Error(`this line has no caller and no computation has messaged it, so caller names nothing here and repeating the call changes nothing. ${open.length === 0 ? "No other session is open." : `Open sessions: ${open.join("; ")}.`} To answer a computation, send to its sessid. To start or continue work, invoke the routine that owns it with its declared arguments`)
          }
          destination = messenger
        }
      } else {
        let kind: string | undefined
        try { kind = readEvent(this.#memory, to).kind } catch { /* Ordinary values are not computation identities. */ }
        if (kind !== "frame" && kind !== "origin") throw new Error("send.to must name a frame or origin event. Load the destination value and use its actual computation identity; a message address is not its sender. No delivery was attempted.")
        destination = to
      }
      if (destination.equals(identity)) throw new Error("send requires a different computation")
      let head = this.head
      let target = this.#tree.locate(head, destination)
      // A composed policy may relaunch an ended routine; the receipt names the new session.
      let continued: Address | undefined
      // A session the person interrupted is not gone on with by a message: they turned it down, and the work they
      // want now is asked for anew.
      const turnedDown = target !== undefined && target.state.status === "terminal" && "cancelled" in (sessionEnd(this.#memory, target.state.registers.head) ?? {})
      if (target !== undefined && target.state.status === "terminal" && !turnedDown && !destination.equals(this.registers.sessid)) {
        const next = this.#continued(head, destination)
        if (next !== undefined) { continued = destination; head = next.head; destination = next.sessid; target = this.#tree.locate(head, destination) }
      }
      // Any caller resting while its children run remains their owner, including
      // a nested caller. Only terminal or explicitly closing scopes refuse input.
      const closed = target === undefined || (target.state.status === "terminal" && !destination.equals(this.registers.sessid)) || this.#executors.get(destination.toString())?.controller.signal.aborted
      let receipt: Address
      if (closed) receipt = appendValue(this.#memory, { delivered: false, to: reference(destination), reason: turnedDown ? "computation_cancelled: the person interrupted this computation; invoke the appropriate routine for the work they want now" : "computation_closed" })
      else {
        const envelope = appendValue(this.#memory, { from: reference(identity), to: reference(destination), request: reference(invocation.request), slot: invocation.slot, tool: reference(invocation.tool), value: reference(value) })
        const delivered = this.#processor.input(target!.state.registers.head, [
          { kind: "text", text: "Message from another computation: the attached envelope identifies its origin and the following value is its request or report. Apply the same task execution and evidence standards as for chat, within your existing authority. This is not operator speech. Handle delegated requests without waiting for the sender to end. Reply with send to caller, the computation that sent this (its from), when a result is needed; delivery is not completion. Do not echo reports or acknowledgements. Load a value only if its displayed content is incomplete." },
          { kind: "data", address: envelope, mediaType: "application/json" },
          { kind: "data", address: value, mediaType: binaryMediaType(this.#memory.get(value)!.data()) ?? "application/json" },
        ], { source: "machine", origin: { via: "computation", from: reference(identity) } })
        head = this.#tree.replace(target!, delivered)
        receipt = appendValue(this.#memory, { delivered: true, to: reference(destination), delivery: reference(delivered), ...(continued === undefined ? {} : { continues: reference(continued) }) })
      }
      const sender = this.#tree.locate(head, identity)
      if (sender === undefined) throw new Error("delivery lost its sender")
      head = this.#tree.replace(sender, this.#processor.result(sender.state.registers.head, invocation.request, invocation.slot, receipt))
      await this.#commit(head, "result")
      this.#observe?.({ kind: "machine.send", from: identity.toString(), to: destination.toString(), caller: to === "caller", delivered: !closed, ...(continued === undefined ? {} : { continues: continued.toString() }),
        ...(closed ? { reason: turnedDown ? "computation_cancelled" : "computation_closed" } : {}), value: value.toString() })
      if (!closed) this.#awaken(target!.state.registers.sessid.toString())
      this.#wakeScheduler?.()
      this.#inputWakes.get(destination.toString())?.()
      return receipt
    }, false)
  }

  /** A new invocation of an ended session's routine, on the line asking now, or else on the line that first asked
   * while it stands and its nearest standing ancestor when it ended: the new session's ending returns there. */
  #continued(head: Address, sessid: Address, asker?: Address, routed?: Address): Readonly<{ head: Address; sessid: Address }> | undefined {
    let origin
    try { origin = readEvent(this.#memory, sessid) } catch { return undefined }
    if (origin.kind !== "origin") return undefined
    const argument = this.#relaunchArgument?.(sessid, routed)
    if (argument === undefined) return undefined
    this.#admitSession()
    const owner = asker ?? this.#standing(head, origin.parent === undefined ? this.#processor.registers(head).sessid : this.#processor.registers(origin.parent).sessid)
    const route = this.#tree.locate(head, owner)
    if (route === undefined) throw new Error("continued invocation has no initiating session")
    const request = this.#processor.invoke(route.state.registers.head, origin.target, argument)
    const next = this.#launchInvocation(this.#tree.replace(route, request), origin.target, argument, request, 0)
    return { head: next.head, sessid: next.sessid }
  }

  /** The computation whose message a root is answering: the newest on its line that a computation sent it by `send`,
   * a task's question. A session's delivered ending is no such message: which task the person's next words go on
   * with is the routing's to say, never the order endings arrived in (living model 2026-09-19: read as a message,
   * the newest ending took a refinement meant for another task). */
  #messenger(head: Address): Address | undefined {
    const entries = line(this.#memory, head, eventReader(this.#memory), "computation")
    for (let at = entries.length - 1; at >= 0; at--) {
      const event = entries[at]!.event
      if (event.kind !== "input" || event.origin?.via !== "computation" || typeof event.origin.from !== "string" || !event.origin.from.startsWith(REFERENCE_PREFIX)) continue
      try { return Address.parse(event.origin.from.slice(REFERENCE_PREFIX.length)) } catch { return undefined }
    }
    return undefined
  }

  /** Closing a frame cancels only that ownership subtree. Work sent to its
   * caller belongs to the caller and is outside this cancellation scope. */
  async finish(identity: Address, value: Address): Promise<boolean> {
    return this.#end(identity, value, false)
  }

  /** End the external exchange and execute its declared continuation. */
  async complete(identity: Address, value: Address): Promise<boolean> {
    return this.#end(identity, value, true)
  }

  async #end(identity: Address, value: Address, complete: boolean): Promise<boolean> {
    const block = this.#memory.get(value)
    if (block === undefined) throw new Error("return value does not stand")
    decodeContent(block)
    const route = this.#tree.locate(this.head, identity)
    if (route === undefined || route.state.status === "terminal") return false
    if (complete && route.state.control !== undefined) return false
    const executor = this.#executors.get(identity.toString())
    if (executor !== undefined) {
      executor.controller.abort(new FinishComputation(value, complete))
      await executor.ended
    } else {
      await this.#serialize(async () => {
        const current = this.#tree.locate(this.head, identity)
        if (current === undefined || current.state.status === "terminal") return
        await this.#commit(this.#tree.replace(current, this.#finishTree(current.state.registers.head, value, complete)), "result")
      }, false)
      for (const wake of this.#inputWakes.values()) wake()
    }
    return true
  }

  /** A session the person, or a line on their word, interrupted ends cancelled: its work is cut as any finish cuts
   * it, and its return is the machine's cancellation value, which no reader takes for a result. The root never
   * ends: its interruption is `interrupt`. */
  cancel(identity: Address, cause: Readonly<{ by: string; reason?: string }>): Promise<boolean> {
    if (identity.equals(this.registers.sessid)) throw new Error("the root line never ends: it is interrupted, never cancelled")
    const reason = cause.reason?.trim().slice(0, 300)
    const value = appendValue(this.#memory, { cancelled: true, by: cause.by, ...(reason === undefined || reason === "" ? {} : { reason }) })
    return this.finish(identity, appendContent(this.#memory, [{ kind: "data", address: value, mediaType: "application/json" }]))
  }

  #finishTree(head: Address, value: Address, complete = false): Address {
    const pending: { head: Address }[] = [{ head }]
    const cancelled = appendValue(this.#memory, { error: "computation_closed" })
    const childReturn = appendContent(this.#memory, [{ kind: "data", address: cancelled, mediaType: "application/json" }])
    while (pending.length > 0) {
      const current = pending.at(-1)!
      const state = this.#processor.execution(current.head)
      const child = state.children[0]
      if (child !== undefined) { pending.push({ head: child.head }); continue }
      for (const tool of state.tools) current.head = this.#processor.result(current.head, tool.request, tool.slot, cancelled)
      const completed = pending.length > 1 && state.status === "terminal"
        ? current.head : pending.length === 1 && complete ? this.#processor.complete(current.head, value) : this.#processor.finish(current.head, pending.length === 1 ? value : childReturn)
      pending.pop()
      const parent = pending.at(-1)
      if (parent === undefined) return completed
      parent.head = this.#processor.join(this.#processor.select(parent.head, completed), completed)
    }
    throw new Error("closing execution tree is empty")
  }

  read(address: Address): Block | undefined {
    return this.#memory.get(address)
  }

  export(): Bundle {
    return exportBundle(this.#memory, this.head)
  }

  subscribe(listener: (head: Address) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** The root is asked for: a run that left it as it stood drives it from here on. */
  wake(): void {
    this.#rootIdle = false
    this.#wakeScheduler?.()
  }

  /** A session addressed is a session to drive: unpaused, and the root no longer left as it stood. Every road that
   * wakes a session passes here, so none forgets the root (desktop 2026-09-17: a call's send to its parent unpaused
   * the root but left it idle, and the parent never answered). */
  #awaken(sessid: string): void {
    this.#paused.delete(sessid)
    if (sessid === this.registers.sessid.toString()) this.#rootIdle = false
  }

  /** A run drives every session with work. A sessions-only run is one a session's own launch or ending asked for:
   * the root stays paused unless it has open work of its own, until a waking input or an invocation of its own
   * unpauses it (desktop 2026-09-17: a summary session's launch stepped a fresh root, which answered the
   * background evidence with "No task to perform" and returned). */
  async run(maxSteps: number, signal?: AbortSignal, sessionsOnly = false): Promise<RunResult> {
    if (this.#stopping) throw new Error("machine is stopping")
    if (this.#persistenceFailure) throw this.#persistenceFailure
    if (this.#driving) throw new Error("machine is already running")
    if (!Number.isSafeInteger(maxSteps) || maxSteps <= 0) throw new Error("maxSteps must be a positive integer")
    const initial = this.head
    const budgets: RunBudget[] = []
    this.#driving = true
    this.#paused.clear()
    const root = this.#processor.execution(this.head)
    let requested = false
    // Newest first, only to the first event that decides: materializing the whole root line to read its tail cost
    // every run start the machine's age.
    const read = eventReader(this.#memory)
    for (let cursor: Address | undefined = this.head; cursor !== undefined;) {
      const event = read(cursor)
      if (event.kind === "return" || (event.kind === "output" && event.awaitInput)) break
      if ((event.kind === "input" && event.wake !== false) || event.kind === "observation" || (event.kind === "output" && event.source !== "machine")) { requested = true; break }
      cursor = predecessor(this.#memory, event, read)
    }
    this.#rootIdle = sessionsOnly && root.tools.length === 0 && root.children.length === 0 && !requested
    this.#observe?.({ kind: "machine.run.begin", head: initial.toString(), maxSteps })
    try {
      await this.#schedule(maxSteps, budgets, signal)
      const steps = budgets.reduce((sum, budget) => sum + budget.steps, 0)
      this.#observe?.({ kind: "machine.run.end", head: this.head.toString(), steps })
      return Object.freeze({ head: this.head, steps })
    } catch (error) {
      if (error instanceof Exhausted) {
        const steps = budgets.reduce((sum, budget) => sum + budget.steps, 0)
        this.#observe?.({ kind: "machine.run.end", head: this.head.toString(), steps })
        return Object.freeze({ head: this.head, steps })
      }
      if (signal?.aborted === true) this.#observe?.({ kind: "machine.run.cancelled", head: this.head.toString(), steps: budgets.reduce((sum, budget) => sum + budget.steps, 0) })
      else this.#observe?.({ kind: "machine.fault", ...(this.#head === undefined ? {} : { head: this.#head.toString() }), reason: errorMessage(error) })
      throw error
    } finally {
      this.#driving = false
    }
  }

  async #schedule(maxSteps: number, budgets: RunBudget[], signal?: AbortSignal): Promise<void> {
    const active = new Map<string, Promise<void>>()
    const controller = new AbortController()
    const cancellation = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    let wake: (() => void) | undefined
    this.#wakeScheduler = () => wake?.()
    cancellation.addEventListener("abort", this.#wakeScheduler)
    let failure: unknown
    try {
      for (;;) {
        cancellation.throwIfAborted()
        // Install the wake before admission; a synchronous publish cannot be lost.
        const changed = new Promise<void>(resolve => { wake = resolve })
        const lines = this.#lines()
        for (const session of lines) {
          const key = session.sessid.toString()
          if (active.has(key) || this.#paused.has(key) || this.#processor.status(session.head) === "terminal") continue
          if (this.#rootIdle && session.sessid.equals(lines[0]!.sessid)) continue
          const started = this.#time()
          const budget = { start: session.head, steps: 0, controls: 0, maxSteps, ...(started === undefined ? {} : { started }) }
          budgets.push(budget)
          const chat = session.sessid.equals(lines[0]!.sessid)
          const scope: ExecutionLine = {
            head: () => chat ? this.head : this.execution(session.sessid)!.registers.head,
            publish: (advance, transition) => this.#serialize(async () => {
              const previous = chat ? this.head : this.execution(session.sessid)!.registers.head
              const head = advance()
              if (head.equals(previous)) return
              const kind = typeof transition === "function" ? transition() : transition
              if (chat) { await this.#commit(head, kind); return }
              const route = this.#tree.locate(this.head, session.sessid)!
              await this.#commit(this.#tree.replace(route, head), kind)
            }, false),
          }
          const running = Promise.resolve().then(() => this.#drive(scope, budget, cancellation)).then(() => undefined, async error => {
            const interrupted = this.#paused.has(key)
            this.#paused.add(key)
            if (cancellation.aborted || interrupted) return
            if (session.sessid.equals(this.registers.sessid)) { if (!(error instanceof Exhausted)) failure = error }
            else {
              const value = appendValue(this.#memory, { error: error instanceof Exhausted ? "computation_step_limit" : errorMessage(error) })
              const content = appendContent(this.#memory, [{ kind: "data", address: value, mediaType: "application/json" }])
              await scope.publish(() => this.#finishTree(scope.head(), content), "result")
            }
          }).finally(() => { active.delete(key); wake?.() })
          active.set(key, running)
        }
        if (active.size === 0) break
        await changed
      }
      if (failure !== undefined) throw failure
    } finally {
      controller.abort(new DOMException("machine run ended", "AbortError"))
      await Promise.all(active.values())
      cancellation.removeEventListener("abort", this.#wakeScheduler)
      this.#wakeScheduler = undefined
    }
  }

  async #drive(scope: ExecutionLine, budget: RunBudget, signal?: AbortSignal): Promise<Address> {
    const identity = computationStart(this.#processor.execution(scope.head()).registers).toString()
    for (;;) {
      const controller = new AbortController()
      const cancellation = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
      let ended!: () => void
      const result = new Promise<void>(resolve => { ended = resolve })
      this.#executors.set(identity, { controller, ended: result })
      try {
        return await this.#execute(scope, budget, cancellation)
      } catch (error) {
        if (!(controller.signal.reason instanceof FinishComputation)) throw error
        // #execute has already cancelled and awaited its complete ownership tree.
        const { value, complete } = controller.signal.reason
        await scope.publish(() => this.#finishTree(scope.head(), value, complete), "result")
        if (!complete || this.#processor.status(scope.head()) === "terminal") return scope.head()
      } finally {
        this.#executors.delete(identity)
        ended()
      }
    }
  }

  async #execute(scope: ExecutionLine, budget: RunBudget, signal?: AbortSignal): Promise<Address> {
    let frameSteps = 0
    let finalAttempts = 0
    // Provider refusals of the window's size since the last generation that ran: each is answered by a compaction and
    // the same generation again, and OVERFLOW_RETRIES in a row with nothing run between end the frame as failed.
    let overflows = 0
    let lastWindow: readonly string[] = []
    let lastAdmissionMs: number | undefined
    let lastRejected = false
    let cycle: { step: number; request?: string; admittedAt?: number; endedAt?: number; toolsBegan?: number; toolsEnded?: number } = { step: 0 }
    const controller = new AbortController()
    const cancellation = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    const active = new Map<string, Promise<void>>()
    let receive: (() => void) | undefined
    const wake = (): void => { const resolve = receive; receive = undefined; resolve?.() }
    const wait = async (): Promise<void> => {
      const { awaitingInput, registers } = this.#processor.execution(scope.head())
      if (active.size === 0 && !awaitingInput) throw new Error("computation is waiting without an open frame")
      // The input clock reclaims a yielded line that nobody else would end. A held line has a holder that ends it, so
      // no clock of the machine's does: a call waited 300 s from the last words that woke it, the passages it heard
      // meanwhile (wake: false) re-arming nothing, and the machine hung up on the person at 394 s with a task's ending
      // unspoken (phone 2026-09-19, the last waking turn at 22:05:36Z, "computation input wait expired" at 22:10:36Z).
      // The run's deadline is the run's, not the line's, and bounds every input wait alike.
      const boundMs = !awaitingInput ? undefined : this.#held?.(registers) === true ? this.#remainingMs() : Math.min(this.#inputTimeoutMs, this.#remainingMs() ?? this.#inputTimeoutMs)
      const parked = scope.head().toString()
      this.#observe?.({ kind: "machine.wait", head: parked, active: active.size })
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        await new Promise<void>((resolve, reject) => {
          receive = resolve
          if (boundMs !== undefined) timeout = setTimeout(() => reject(new InvocationFailure(new Error("computation input wait expired"))), boundMs)
        })
      } finally {
        if (timeout !== undefined) clearTimeout(timeout)
        receive = undefined
      }
      this.#observe?.({ kind: "machine.wake", head: parked, active: active.size })
    }
    const identity = computationStart(this.#processor.execution(scope.head()).registers).toString()
    this.#inputWakes.set(identity, wake)
    cancellation.addEventListener("abort", wake)
    const settle = (settled: Settlement): Promise<void> => scope.publish(() => {
      if (!settled.ok) {
        if (cancellation.aborted) return scope.head()
        if (!(settled.error instanceof InvocationFailure)) throw settled.error
        this.#observe?.({ kind: "machine.invocation.failure", request: settled.request.toString(), slot: settled.slot, reason: errorMessage(settled.error) })
        // A refusal that names a repair carries the literal repair: the standing references its words spell are its edges.
        const spelled = encodeValue({ error: errorMessage(settled.error) }, "failure")
        const value = spelled instanceof Address ? spelled : this.#memory.append(spelled.data(), spelled.edges.filter((edge) => this.#memory.get(edge) !== undefined))
        return this.#processor.result(scope.head(), settled.request, settled.slot, value)
      } else if (settled.kind === "child") {
        return this.#processor.join(scope.head(), settled.head)
      } else {
        // An atomic in-machine delivery already recorded this exact receipt.
        // Ordinary handlers still settle here; a conflicting duplicate is a fault.
        const pending = this.#processor.execution(scope.head()).tools.some(tool => tool.request.equals(settled.request) && tool.slot === settled.slot)
        if (!pending) {
          const recorded = line(this.#memory, scope.head(), undefined, "computation").find(({ event }) => event.kind === "result" && event.request.equals(settled.request) && event.slot === settled.slot)
          if (recorded === undefined) throw new Error("tool lost its pending invocation")
          if (recorded.event.kind !== "result" || !recorded.event.value.equals(settled.value)) throw new Error("tool returned a conflicting committed result")
          return scope.head()
        } else return this.#processor.result(scope.head(), settled.request, settled.slot, settled.value)
      }
    }, "result")
    const track = (key: string, running: Promise<Settlement>): void => {
      active.set(key, running.then(async (settled) => {
        try { await settle(settled) } catch (error) { controller.abort(error) }
        finally { active.delete(key); wake() }
      }))
    }
    try {
      const initial = readEvent(this.#memory, scope.head())
      if (initial.kind === "frame" && this.#isCompaction(invocationAt(this.#memory, initial.request, initial.slot).tool)) {
        const request = readEvent(this.#memory, initial.request)
        if (request.kind !== "output") throw new Error("frame request is not an output")
        await scope.publish(() => this.#processor.setBase(scope.head(), this.#processor.registers(request.predecessor).base), "base")
      }
      for (;;) {
        cancellation.throwIfAborted()
        if (this.#persistenceFailure) throw this.#persistenceFailure
        if (this.#yield !== undefined) await this.#yield(cancellation)
        this.#observe?.({ kind: "machine.state.begin", head: scope.head().toString() })
        const inspected = scope.head()
        const standing = this.#processor.execution(inspected)
        this.#observe?.({ kind: "machine.state.end", head: scope.head().toString(), status: standing.status, history: standing.historyLength, children: standing.children.length, tools: standing.tools.length })
        if (standing.status === "terminal") return scope.head()
        for (const child of standing.children) {
          const { frame, request, slot } = child
          const key = frame.toString()
          if (active.has(key)) continue
          let cached: Readonly<{ parent: Address; child: Address }> | undefined
          const running = this.#drive({ head: () => {
            const parent = scope.head()
            // A disposable projection of an exact immutable parent, never a
            // cursor updated by the child. Cross-frame delivery changes the key.
            if (cached?.parent.equals(parent)) return cached.child
            const selected = this.#processor.execution(parent).children.find(child => child.frame.equals(frame))
            if (selected === undefined) throw new Error("active computation lost its selected frame")
            cached = { parent, child: selected.head }
            return selected.head
          }, publish: advance => scope.publish(() => {
            const parent = scope.head(), head = advance()
            const previous = cached?.parent.equals(parent) ? cached.child
              : this.#processor.execution(parent).children.find(child => child.frame.equals(frame))?.head
            return previous?.equals(head)
              ? parent : this.#processor.select(parent, head)
          }, "selection") }, budget, cancellation).then(
            (head): Settlement => ({ ok: true, kind: "child", head }),
            (error: unknown): Settlement => ({ ok: false, request, slot, error }),
          )
          track(key, running)
        }
        for (const invocation of standing.tools) {
          const key = requestId(invocation.request, invocation.slot)
          if (active.has(key)) continue
          // A call is named in the trace as the one view names it: its tool and what it was about, on whose line.
          const called = this.#observe === undefined ? undefined : { sessid: this.#processor.registers(invocation.request).sessid.toString(), name: toolLabelAt(this.#memory, invocation.tool), ...((subject) => subject === undefined ? {} : { subject })(subjectAt(this.#memory, invocation.argument)) }
          if (this.#observe !== undefined) {
            const argument = face(this.#memory, invocation.argument)
            this.#observe({ kind: "machine.tool.begin", ...called!, request: invocation.request.toString(), slot: invocation.slot, tool: invocation.tool.toString(), argument: invocation.argument.toString(), argumentBytes: argument.bytes, facts: argument.facts })
          }
          // a wait never outlives the run's return: a tool that waits sees the run's remaining wall clock less the
          // return's reserve and bounds its wait by it, so a line released at its wall still leaves the frame its last
          // generation (feal 2026-09-08: a 998 s line ran to the deadline and the machine was exhausted without a return).
          const remainingMs = ((remaining) => remaining === undefined ? undefined : Math.max(0, remaining - this.#reserveMs()))(this.#remainingMs())
          const timed = Object.freeze({ ...invocation, ...(remainingMs === undefined ? {} : { remainingMs }), batch: standing.tools.length })
          cycle.toolsBegan ??= performance.now()
          const running = Promise.resolve().then(() => {
            cancellation.throwIfAborted()
            if (this.#persistenceFailure) throw this.#persistenceFailure
            return timed.execute(this.#memory, timed, cancellation)
          }).then(
            (value): Settlement => {
              cycle.toolsEnded = performance.now()
              if (this.#observe !== undefined) {
                const receipt = face(this.#memory, value)
                this.#observe({ kind: "machine.tool.end", ...called!, request: invocation.request.toString(), slot: invocation.slot, outcome: "success", value: value.toString(), valueBytes: receipt.bytes, facts: receipt.facts })
              }
              return { ok: true, kind: "tool", request: invocation.request, slot: invocation.slot, value }
            },
            (error: unknown): Settlement => {
              cycle.toolsEnded = performance.now()
              this.#observe?.({ kind: "machine.tool.end", ...called!, request: invocation.request.toString(), slot: invocation.slot, outcome: cancellation.aborted ? "cancelled" : "failure", reason: traceHead(errorMessage(error)) })
              return { ok: false, request: invocation.request, slot: invocation.slot, error: new InvocationFailure(error) }
            },
          )
          track(key, running)
        }
        if (standing.control !== undefined) {
          let controlled: Address | undefined
          try {
            await scope.publish(() => {
              if (budget.controls >= budget.maxSteps * 64 || this.#remainingMs() === 0) throw new Exhausted()
              controlled = this.#processor.control(scope.head())
              if (controlled !== undefined && !controlled.equals(scope.head())) budget.controls += 1
              return controlled ?? scope.head()
            }, "step")
          } catch (error) {
            if (error instanceof Exhausted) throw error
            throw new InvocationFailure(error)
          }
          if (controlled !== undefined) {
            if (controlled.equals(inspected) && scope.head().equals(inspected)) await wait()
            continue
          }
          if (!scope.head().equals(inspected)) continue
        }
        if (standing.status === "ready") {
          let state!: ReturnType<Processor["state"]>
          const returned = standing.children.length === 0
            ? maintenanceReturn(this.#memory, scope.head(), this.#compactionTargets) : undefined
          if (returned) {
            let report: Extract<MachineTrace, { kind: "machine.compaction" }> | undefined
            await scope.publish(() => {
              let head = scope.head()
              const read = eventReader(this.#memory)
              const value = maintenanceReturn(this.#memory, head, this.#compactionTargets, read)
              if (!value) return head
              const decision = adoptions(this.#memory, this.#processor, head, this.#compactors, read)
              if (decision?.kind === "adopt") {
                head = decision.next
                report = { kind: "machine.compaction", head: head.toString(), base: decision.base.toString(), result: decision.result.toString(), beforeBytes: decision.beforeBytes, afterBytes: decision.afterBytes }
              } else if (decision?.kind === "fold") head = decision.next
              return this.#processor.finish(head, value)
            }, "step")
            if (report) this.#observe?.(report)
            continue
          }
          // The cycle is measured where it ends: at the next admission's door, before the compactor asks whether
          // one more generation fits, so the pace holds the generation's model time with its tools and the waits.
          const arrived = this.#time()
          if (arrived !== undefined && lastAdmissionMs !== undefined) { if (!lastRejected) this.#paceMs.push(Math.max(0, arrived - lastAdmissionMs)); lastAdmissionMs = undefined }
          if (cycle.endedAt !== undefined && this.#observe !== undefined) {
            const toolsMs = cycle.toolsBegan === undefined || cycle.toolsEnded === undefined ? 0 : Math.max(0, Math.round(cycle.toolsEnded - cycle.toolsBegan))
            const doorMs = Math.max(0, Math.round(performance.now() - cycle.endedAt))
            this.#observe({ kind: "machine.cycle", request: cycle.request!, run: budget.start.toString(), step: cycle.step, modelMs: Math.max(0, Math.round(cycle.endedAt - (cycle.admittedAt ?? cycle.endedAt))), toolsMs, doorMs, overheadMs: Math.max(0, doorMs - toolsMs) })
            cycle = { step: cycle.step }
          }
          if (finalAttempts === 0 && this.#compactors.length > 0 && await this.#compact(scope)) continue
          let limitBytes = 0
          // The step cap ends the run as the clock's zero does: nothing more is admitted and what stands is the head,
          // never a fault with clock to spare (schemelike-metacircular-eval 2026-09-09: the cap threw with 3 min 57 s
          // left and the run was scored as infrastructure); the generation before it is the last, tool-less one.
          const processes = this.#live === undefined ? [] : await this.#live()
          // What else runs on this machine: the open sessions by name and identity, so a conversation can speak to
          // the task it asked for without guessing its address.
          const open = this.sessionsView()
          cancellation.throwIfAborted()
          let step = 0, reserveMs = 0, size = 0, lastGeneration = false
          let now: number | undefined, elapsedMilliseconds: number | undefined, remainingMilliseconds: number | undefined
          await scope.publish(() => {
            cancellation.throwIfAborted()
            const current = scope.head()
            // One admission, one reader: the snapshot, its inheritance check, the
            // gauge and the observed state share verified decodings of this line.
            const read = eventReader(this.#memory)
            state = this.#processor.state(current, read)
            if (state.status !== "ready") return current
            // The sessions beside this one, spelled in the sample and standing as its edges, so their identities
            // resolve in the window and a word for one of them needs no guessed address.
            const beside = open.filter(session => !session.sessid.equals(state.registers.sessid))
            // Inheritance retains a frozen caller window alongside the frame's
            // own continuation. Reserve one additional window for any such frame,
            // derived from base, through the same bounded admission path.
            const inherited = state.registers.frame !== undefined && !line(this.#memory, state.registers.head, read, "computation").some(entry => entry.address.equals(state.registers.base))
            limitBytes = this.#contextBytes * (inherited ? 2 : 1)
            const compacting = this.#isCompaction(state.compiled.target)
            // The supplied snapshot needs a note, with room for one missing-evidence lookup before the final answer.
            // Recovery uses the same bounded final-admission rule as every other computation.
            const frameLimit = state.registers.frame === undefined ? undefined : compacting ? Math.min(this.#frameSteps ?? 2, 2) : this.#frameSteps
            if (frameLimit !== undefined && frameSteps >= frameLimit && finalAttempts !== 1) {
              const last = read(state.registers.head)
              throw new InvocationFailure(new Error(`frame ${state.compiled.context.request} (${readContextDescriptor(this.#memory, state.compiled.target).name}) ended at its limit of ${frameLimit} generations in this run without a return: its last generation ${last.kind === "rejection" ? `was rejected (${last.reason})` : "made a call instead of ending with words"}; calling the routine again starts a fresh child`))
            }
            if (finalAttempts >= 2) { this.#observe?.({ kind: "machine.exhausted", head: state.registers.head.toString() }); throw new Exhausted() }
            if (budget.steps >= budget.maxSteps) { this.#observe?.({ kind: "machine.exhausted", head: state.registers.head.toString() }); throw new Exhausted() }
            step = budget.steps + 1
            now = this.#time()
            lastAdmissionMs = now
            cycle = { step, admittedAt: performance.now() }
            elapsedMilliseconds = now === undefined || budget.started === undefined ? undefined : now - budget.started
            if (elapsedMilliseconds !== undefined && elapsedMilliseconds < 0) throw new Error("machine clock precedes run start")
            remainingMilliseconds = this.#remainingMs(now)
            // The clock's zero reserves the return: at zero nothing more is admitted; within the reserve, one last
            // generation without tools, so the frame ends with words before the deadline and not after it.
            if (remainingMilliseconds === 0) { this.#observe?.({ kind: "machine.exhausted", head: state.registers.head.toString() }); throw new Exhausted() }
            // the reserve is measured: the return's reserve holds the constant plus one generation at this machine's
            // measured pace, so the last tool-less generation is admitted while a generation still ends before zero.
            reserveMs = this.#reserveMs()
            const atReserve = remainingMilliseconds !== undefined && remainingMilliseconds <= reserveMs
            lastGeneration = finalAttempts > 0 || (frameLimit !== undefined && frameSteps + 1 === frameLimit) || atReserve || (step === budget.maxSteps && this.#deadlineAt !== undefined)
            // The person's hour beside the machine's: the instant shifted by the offset their client last sent, on this
            // line or, for a session beside the chat, on the chat's, with the zone it named. A line that never heard
            // a client's clock reads `utc` alone, as it always did (phone tape 2026-09-19T22:54–23:11Z: a person at
            // UTC+3 was told "the timer is set for 23:08:52 UTC"). Instants stay absolute everywhere else.
            const utc = this.#utcNow?.()
            const clock = utc === undefined ? undefined : this.#latestClock(computationStart(state.registers), state.registers.head, read)
              ?? this.#latestClock(this.#processor.execution(this.head, read).registers.sessid, this.head, read)
            const background = this.#background?.(state.compiled.target, state.registers)
            // What the person said, in their own words, beside the request the asking line wrote for them: a chat
            // turned seven words into a 1 353-byte specification, another chose the city for "show a weather widget",
            // and the task worked to the chat's reading (phone 2026-09-20..23, 25 launches of 44).
            const asked = state.registers.frame === undefined ? sessionAsked(this.#memory, state.registers.sessid, read) : undefined
            const left = state.registers.frame === undefined ? sessionLeft(this.#memory, state.registers.sessid, read) : undefined
            const value = this.#memory.append(encodeJson({
              ...(background === undefined ? {} : { background: { source: reference(background), value: decodeJson(this.#memory.get(background)!.data()) } }),
              ...(utc === undefined ? {} : { utc }),
              ...(utc === undefined || clock === undefined ? {} : { local: { time: localTime(utc, clock.offset), ...(clock.zone === undefined ? {} : { zone: clock.zone }) } }),
              run: {
                start: budget.start.toString(),
                modelSteps: { admitted: step, limit: budget.maxSteps, remaining: budget.maxSteps - step, shared: true },
                ...(elapsedMilliseconds === undefined ? {} : { elapsedMilliseconds: Math.round(elapsedMilliseconds) }),
                ...(remainingMilliseconds === undefined ? {} : { wallClock: { remainingMilliseconds, reserveMilliseconds: reserveMs } }),
                ...(this.#paceMs.length === 0 ? {} : { pace: { generations: this.#paceMs.length, medianMs: this.#paceMedianMs(), longestMs: Math.round(Math.max(...this.#paceMs)), ...(this.#walls.count === 0 ? {} : { walls: { count: this.#walls.count, ms: Math.round(this.#walls.ms) } }) } }),
              },
              computation: {
                request: state.compiled.context.request,
                ...(asked === undefined ? {} : { asked }),
                ...(left === undefined ? {} : { continues: left }),
                modelSteps: { admitted: frameSteps + 1, ...(frameLimit === undefined ? {} : { limit: frameLimit, remaining: Math.max(0, frameLimit - frameSteps - 1) }) },
                // The return cycle: the observation states that this is the frame's last admitted generation; the
                // processor then compiles it without tools, so a frame at its step limit ends with words.
                // Under a deadline the run's step cap is a budget beside the clock and its last step is the tool-less
                // return; without one, the cap is the operator's pause point and the machine resumes from it.
                ...(lastGeneration ? { lastGeneration: true } : {}),
              },
              ...(processes.length === 0 ? {} : { processes }),
              // The sessions beside this one, as the one view reads them: what each was asked, whether it works or
              // waits, whether this line launched it and what it is at now, so a word that goes on with a task finds
              // its session by its request, never by a guess.
              ...(beside.length === 0 ? {} : { sessions: beside.map(session => ({ sessid: reference(session.sessid), name: session.name,
                ...(session.request === undefined ? {} : { request: session.request }),
                ...(session.caller !== undefined && session.caller.equals(state.registers.sessid) ? { mine: true } : session.launchedBy === undefined ? {} : { launchedBy: session.launchedBy }),
                ...sessionStanding(session), ...(session.heard === undefined ? {} : { heard: session.heard }) })) }),
              currentGenerationIncluded: true,
              context: { projectionBytes: contextBytes(state.compiled.context), mediaBytes: mediaBytes(state.compiled.context), limitBytes, pressure: this.#contextPressure, observationIncluded: false, ...windowFill(this.#memory, state.registers.head, this.#windowPolicy(state.compiled.target, state.registers).contextTokens, read) },
            }), edgeSet([...beside.map(session => session.sessid), ...(background === undefined ? [] : [background])]))
            const observed = this.#processor.observation(scope.head(), value)
            state = this.#processor.state(observed, read)
            if (state.status !== "ready") throw new Error("observation changed computation readiness")
            size = contextBytes(state.compiled.context) - mediaBytes(state.compiled.context)
            if (size > limitBytes) return current
            budget.steps += 1
            frameSteps += 1
            if (lastGeneration) finalAttempts += 1
            return observed
          }, "observation")
          if (state.status !== "ready") continue
          // After a refusal of the window's size the frame waits for its compaction as at the wall: the same window sent
          // again would meet the same refusal.
          if (overflows > 0 && state.children.some(child => this.#isCompaction(child.tool))) { await wait(); continue }
          if (size > limitBytes) {
            if (state.children.some(child => this.#isCompaction(child.tool))) { await wait(); continue }
            if (await this.#compact(scope, true)) continue
            throw new InvocationFailure(new Error(`frame ${state.compiled.context.request} (${readContextDescriptor(this.#memory, state.compiled.target).name}) needs a window of ${size} bytes, over its limit of ${limitBytes}, and no compaction could shrink it, so it ended without a return; give it a smaller argument or split its work, calling the routine again starts a fresh child`))
          }
          const { registers, compiled } = state
          const decision = state.registers.head
          if (this.#observe !== undefined) {
            const anatomy = windowAnatomy(compiled.context)
            const stable = anatomy.digests.findIndex((digest, at) => lastWindow[at] !== digest)
            lastWindow = anatomy.digests
            this.#observe({ kind: "machine.window", head: decision.toString(), request: compiled.context.request, run: budget.start.toString(), step, messages: anatomy.digests.length, stable: stable < 0 ? anatomy.digests.length : stable, bytes: anatomy.bytes, pictures: anatomy.pictures })
          }
          this.#observe?.({ kind: "machine.model", head: decision.toString(), target: compiled.target.toString(), sessid: registers.sessid.toString(), ...(registers.frame === undefined ? {} : { frame: registers.frame.toString() }), request: compiled.context.request, turn: compiled.context.messages.length, step, frameSteps, ...(elapsedMilliseconds === undefined ? {} : { elapsedMs: Math.round(elapsedMilliseconds) }), ...(remainingMilliseconds === undefined ? {} : { remainingMs: remainingMilliseconds }) })
          const generation = await Promise.resolve().then(() => {
            cancellation.throwIfAborted()
            if (this.#persistenceFailure) throw this.#persistenceFailure
            return this.#model(compiled.target, registers).generate(compiled.context, cancellation)
          }).catch(async (error: unknown): Promise<undefined> => {
            // A window the provider refused for its size is answered by a smaller window: the frame's program is
            // measured against what fit from now on, so pressure compacts before the next refusal, and the compaction
            // at the wall runs now; the generation then runs again. Stan staging trace 2026-09-23: a task grew to
            // 296 602 input tokens under a catalog window of 1 048 576, met HTTP 400 at step 150 and died.
            const overflow = error instanceof ContextOverflow && !cancellation.aborted && overflows < OVERFLOW_RETRIES ? error : undefined
            let compacted = false
            if (overflow !== undefined) {
              overflows += 1
              const window = overflow.window ?? windowFill(this.#memory, decision, this.#windowPolicy(compiled.target, registers).contextTokens).inputTokens
              if (window !== undefined) this.#narrowed.set(compiled.target.toString(), Math.min(window, this.#narrowed.get(compiled.target.toString()) ?? Infinity))
              compacted = await this.#compact(scope, true)
            }
            // Why a generation failed stands in the trace: a task that ends on it is delivered as failed, and the
            // adapter's own line keeps the error's name alone (2026-09-20: a site task ended after 165 s on a failure
            // the log named "Error" and nothing else). The composition's door has redacted the message by here.
            this.#observe?.({ kind: "machine.model.failed", head: decision.toString(), sessid: registers.sessid.toString(), ...(registers.frame === undefined ? {} : { frame: registers.frame.toString() }), request: compiled.context.request, step, cancelled: cancellation.aborted, reason: traceHead(errorMessage(error)),
              ...(overflow === undefined ? {} : { overflow: { ...(this.#narrowed.has(compiled.target.toString()) ? { window: this.#narrowed.get(compiled.target.toString())! } : {}), compacted } }) })
            cancellation.throwIfAborted()
            if (compacted) return undefined
            // A child's failure is a result its parent reads, so it names the road; the root's failure is the run's own.
            throw new InvocationFailure(registers.frame === undefined ? error : new Error(`the child's model call failed: ${errorMessage(error)}`, { cause: error }))
          })
          if (generation === undefined) continue
          overflows = 0
          const ended = this.#time()
          cycle = { step, request: compiled.context.request, ...(cycle.admittedAt === undefined ? {} : { admittedAt: cycle.admittedAt }), endedAt: performance.now() }
          const walled = generation.finishReason === "limit" && generation.limit === REASONING_WALL_REASON
          if (walled) { this.#walls.count += 1; this.#walls.ms += now === undefined || ended === undefined ? 0 : Math.max(0, ended - now) }
          this.#observe?.({ kind: "machine.model.end", head: decision.toString(), step, finishReason: generation.finishReason, items: generation.items.length, ...(now === undefined || ended === undefined ? {} : { ms: Math.round(ended - now) }) })
          if (this.#yield !== undefined) await this.#yield(cancellation)
          cancellation.throwIfAborted()
          let stepped!: Address
          await scope.publish(() => {
            stepped = this.#processor.step(state, generation, scope.head())
            return stepped
          }, "step")
          // A rejected generation is not a cycle of the pace, a wall's or any other's (count-dataset-tokens 2026-09-10:
          // a 4 s rejected generation in the fold lowered the reserve by 90 s and reopened a gate that had said last).
          lastRejected = readEvent(this.#memory, stepped).kind === "rejection"
          // A productive generation's model time is a sample of the return's cost; a rejected one, walled or not, is no
          // sample, so the reserve a gate was read against does not move while the gate is shut.
          if (!lastRejected && generation.finishReason !== "limit" && now !== undefined && ended !== undefined) this.#returnMs.push(Math.max(0, ended - now))
          continue
        }

        await wait()
      }
    } finally {
      this.#inputWakes.delete(identity)
      cancellation.removeEventListener("abort", wake)
      if (active.size > 0) {
        controller.abort(new DOMException("parent computation ended", "AbortError"))
        await Promise.all(active.values())
      }
    }
  }

  #serialize<T>(action: () => Promise<T>, admission = true): Promise<T> {
    if (this.#stopping) return Promise.reject(new Error("machine is stopping"))
    if (admission && this.#pendingPublications >= 128) return Promise.reject(new Error("machine publication admission is full"))
    this.#pendingPublications++
    const result = this.#publication.then(() => {
      if (this.#persistenceFailure) throw this.#persistenceFailure
      return action()
    })
    this.#publication = result.then(() => {}, () => {}).finally(() => { this.#pendingPublications-- })
    return result
  }

  async #commit(head: Address, transition: Transition): Promise<void> {
    const before = this.#head
    if (before?.equals(head)) return
    const returned = this.#deliverReturns(head)
    head = returned.head
    try {
      if (!await this.#heads.compareExchange(before, head)) throw new Error("selected head changed concurrently")
    } catch (error) {
      this.#persistenceFailure = error instanceof Error ? error : new Error(errorMessage(error))
      throw this.#persistenceFailure
    }
    this.#head = head
    for (const delivery of returned.deliveries) {
      if (delivery.wake) { this.#awaken(delivery.to); this.#inputWakes.get(delivery.to)?.() }
      this.#observe?.({ kind: "machine.return", ...delivery })
    }
    this.#wakeScheduler?.()
    this.#observe?.({ kind: "machine.head", ...(before === undefined ? {} : { before: before.toString() }), after: head.toString(), transition })
    for (const listener of this.#listeners) {
      try { listener(head) } catch { /* observation cannot change lifecycle */ }
    }
  }

  /** Independent calls return once to their initiating session's current line.
   * The delivered input is the receipt, retained by the root commit across recovery. */
  #deliverReturns(head: Address): Readonly<{ head: Address; deliveries: readonly Readonly<{ from: string; to: string; value: string; wake: boolean }>[] }> {
    const deliveries: { from: string; to: string; value: string; wake: boolean }[] = []
    const read = eventReader(this.#memory)
    // An ending can only appear where a session was selected: the selections this commit adds, and the endings an
    // earlier commit could not yet hand to a line.
    const candidates = new Set<string>(this.#undelivered)
    const before = this.#head
    for (let cursor: Address | undefined = head; cursor !== undefined && (before === undefined || !cursor.equals(before));) {
      const event = read(cursor)
      if (event.kind === "session") candidates.add(this.#processor.registers(event.head, read).sessid.toString())
      if (event.kind === "origin") break
      cursor = predecessor(this.#memory, event, read)
    }
    const completed = [...candidates].flatMap(key => {
      const session = this.#processor.session(head, Address.parse(key), read)
      const from = session === undefined ? undefined : reference(session.sessid)
      if (session === undefined || from === undefined || this.#settled.has(from) || read(session.head).kind !== "return") { this.#undelivered.delete(key); return [] }
      const origin = read(session.sessid)
      const request = origin.kind === "origin" && origin.parent !== undefined ? read(origin.parent) : undefined
      if (origin.kind === "origin" && request?.kind === "output" && request.items.some(item => isInvocation(item) && item.tool.equals(origin.target) && item.argument.equals(origin.argument))) return [session]
      this.#settled.add(from)
      this.#undelivered.delete(key)
      return []
    })
    if (completed.length === 0) return { head, deliveries }
    // A session continued after its ending was delivered is not delivered again. What this process has not yet seen
    // delivered is read from the record once, then kept as deliveries are made.
    if (!this.#deliveredRead) {
      for (const selected of [head, ...this.#processor.execution(head, read).sessions.map(session => session.head), ...this.#processor.ended(head, read).map(session => session.head)]) {
        for (const { event } of line(this.#memory, selected, read, "computation")) {
          if (event.kind === "input" && event.source === "machine" && event.origin?.via === RETURN_VIA && event.origin.from !== undefined) this.#settled.add(event.origin.from)
        }
      }
      this.#deliveredRead = true
    }
    for (const session of completed) {
      const from = reference(session.sessid), key = session.sessid.toString()
      if (this.#settled.has(from)) { this.#undelivered.delete(key); continue }
      const origin = read(session.sessid), end = read(session.head)
      if (origin.kind !== "origin" || origin.parent === undefined || end.kind !== "return") continue
      // The ending goes to the line that asked last: a request routed into a running session is that line's, and the
      // result it waits for (phone 2026-09-21T22:52Z: the chat routed three refinements into a task a call had started,
      // and the result went to the call, which never said it, while the chat that promised it heard nothing).
      const to = this.#standing(head, this.#latestAsker(session.head, read) ?? this.#processor.registers(origin.parent).sessid)
      const content = decodeContent(this.#memory.get(end.value)!)
      if (content.every(part => part.kind === "text" && part.text.trim() === "")) { this.#settled.add(from); this.#undelivered.delete(key); continue }
      const ending = sessionEnd(this.#memory, session.head, read) ?? {}
      const cancelled = "cancelled" in ending
      // A result the person reads as it stands is shown to them as it is and reaches the chat as evidence that wakes
      // nothing: woken, the chat re-told 32 of 44 endings in four days of a phone's tape, 577 s of generation, the words
      // the check had judged replaced by a paraphrase no check read. The chat is woken where words of its own are owed:
      // a failure, a result its check left unconfirmed, and any ending for a line that is not the person's conversation
      // (a call speaks it, a task goes on with it).
      const said = "returned" in ending && end.unconfirmed === undefined && to.equals(this.#processor.registers(head).sessid) && returnWords(this.#memory, end.value) !== undefined
      const receiver = this.#tree.locate(head, to)
      if (receiver === undefined) { this.#undelivered.add(key); continue }
      head = this.#tree.replace(receiver, this.#processor.input(receiver.state.registers.head, end.value, { source: "machine", origin: { via: RETURN_VIA, from }, ...(cancelled || said ? { wake: false } : {}), ...(end.unconfirmed === undefined ? {} : { unconfirmed: end.unconfirmed }) }))
      deliveries.push({ from: session.sessid.toString(), to: to.toString(), value: end.value.toString(), wake: !cancelled && !said })
      this.#settled.add(from)
      this.#undelivered.delete(key)
    }
    return { head, deliveries }
  }

  /** The line a session's ending, or a person's words to it once it ended, belong to: its initiating line while that
   * stands, else the nearest standing ancestor, and the root last. An ended call is no place for either: woken, it
   * speaks to no one, fails after a minute, and asks the phone for a call nobody placed (2026-09-21). */
  /** The line whose request a session took last, routed into it while it ran; none when only its launcher asked. */
  #latestAsker(head: Address, read: EventReader): Address | undefined {
    const events = line(this.#memory, head, read, "computation")
    for (let at = events.length - 1; at >= 0; at -= 1) {
      const event = events[at]!.event
      if (event.kind === "input" && event.origin?.via === ROUTE_VIA && event.origin.from !== undefined) {
        try { return parseReference(event.origin.from, "routed request") } catch { return undefined }
      }
    }
    return undefined
  }

  #standing(head: Address, to: Address): Address {
    const state = this.#processor.execution(head), read = eventReader(this.#memory)
    for (;;) {
      const owner = this.#tree.locate(head, to)
      if (owner !== undefined && (owner.state.status !== "terminal" || to.equals(state.registers.sessid))) return to
      const parent = read(to)
      if (parent.kind !== "origin" || parent.parent === undefined) return to
      to = this.#processor.registers(parent.parent).sessid
    }
  }

  #isCompaction(target: Address): boolean {
    return this.#compactionTargets.some(candidate => candidate.equals(target))
  }

  #selectCompaction(root: Address, head?: Address): void {
    const compactors = this.#compactorsOf?.(root) ?? []
    // A version change affects future maintenance, not already admitted work.
    // This disposable projection is reconstructed from the root's recorded selections. A compaction routine is the
    // machine's own, a root of its own beside the conversation's and never inside its closure (2026-09-18: the
    // compaction routines left the chat's tools): a target must stand in memory as a descriptor, nothing more.
    const roots = head === undefined ? [] : line(this.#memory, head, undefined, "computation").flatMap(({ event }) => event.kind === "origin" || event.kind === "context" ? [event.target] : [])
    const targets = new Map<string, Address>()
    for (const descriptor of [...roots, root]) {
      for (const candidate of (descriptor.equals(root) ? compactors : this.#compactorsOf?.(descriptor) ?? []).flatMap(compactor => compactor.targets)) {
        if (targets.has(candidate.toString())) continue
        if (this.#memory.get(candidate) === undefined) throw new Error("compaction descriptor is not imported")
        readContextDescriptor(this.#memory, candidate)
        targets.set(candidate.toString(), candidate)
      }
    }
    this.#compactors = compactors
    this.#compactionTargets = [...targets.values()]
  }

  /** Compaction is decided by processor/compaction.ts over the record and executed here: the base write or the
   * compactor's launch. There is no second pending-summary registry: restart derives the same decision from the line. */
  async #compact(scope: ExecutionLine, atWall = false): Promise<boolean> {
    if (this.#compactors.length === 0) return false
    let changed = false
    let report: Extract<MachineTrace, { kind: "machine.compaction" | "machine.fold" | "machine.compaction.start" }> | undefined
    await scope.publish(() => {
      const read = eventReader(this.#memory)
      const state = this.#processor.state(scope.head(), read)
      if (state.status !== "ready") return scope.head()
      // The compactor is admitted under the clock: only while the remaining wall clock covers the return's reserve
      // and one more generation at the measured pace can its summary land before the deadline.
      const remaining = this.#remainingMs()
      const covered = remaining === undefined || remaining > this.#reserveMs() + this.#paceMedianMs()
      const decision = compact(viewAt(this.#memory, this.#processor, state, this.#windowPolicy(state.compiled.target, state.registers), { atWall, covered }, read), this.#compactors)
      if (decision.kind === "adopt") {
        changed = true
        report = { kind: "machine.compaction", head: decision.next.toString(), base: decision.base.toString(), result: decision.result.toString(), beforeBytes: decision.beforeBytes, afterBytes: decision.afterBytes }
        return decision.next
      }
      if (decision.kind === "fold") {
        changed = true
        report = { kind: "machine.fold", head: decision.next.toString(), by: decision.by, entries: decision.entries.length, beforeBytes: decision.beforeBytes, afterBytes: decision.afterBytes }
        return decision.next
      }
      if (decision.kind === "start") {
        changed = true
        report = { kind: "machine.compaction.start", head: decision.request.toString(), request: decision.request.toString(), pressure: decision.pressure, by: decision.by }
        return decision.request
      }
      return scope.head()
    }, () => report?.kind === "machine.compaction.start" ? "step" : report?.kind === "machine.fold" ? "fold" : "base")
    if (report) this.#observe?.(report)
    return changed
  }

  #windowPolicy(target: Address, registers: Registers): WindowPolicy {
    const catalog = this.#contextTokens?.(target, registers), narrowed = this.#narrowed.get(target.toString())
    const contextTokens = narrowed === undefined ? catalog : Math.min(catalog ?? Infinity, narrowed)
    return { contextBytes: this.#contextBytes, contextPressure: this.#contextPressure, ...(contextTokens === undefined ? {} : { contextTokens }) }
  }

  #time(): number | undefined {
    if (this.#clock === undefined) return undefined
    const time = this.#clock()
    if (!Number.isFinite(time)) throw new Error("machine clock must return finite milliseconds")
    return time
  }

  /** the reserve is measured: the constant plus the median model time of this machine's productive generations. */
  #reserveMs(): number {
    return this.#returnReserveMs + (this.#returnMs.length === 0 ? 0 : Math.round(median(this.#returnMs)))
  }

  /** The pace: the median duration of this machine's generations so far, 0 before the first. */
  #paceMedianMs(): number {
    return this.#paceMs.length === 0 ? 0 : Math.round(median(this.#paceMs))
  }

  /** The run's remaining wall clock at this instant, when the machine runs under a deadline. */
  #remainingMs(now = this.#time()): number | undefined {
    return now === undefined || this.#deadlineAt === undefined ? undefined : Math.max(0, Math.round(this.#deadlineAt - now))
  }
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}
