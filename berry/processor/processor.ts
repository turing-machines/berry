import { decodeUtf8, encodeUtf8 } from "../utils/utf8.ts"
import { errorMessage } from "../utils/errors.cjs"
import { observeSafely } from "../utils/observation.ts"
import { decodeJson, isJsonObject, jsonObject, jsonText } from "../utils/json.ts"
import { validateSchema, withSchemaDefaults, withSchemaShapes } from "../utils/schema.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Json } from "../utils/json.ts"
import { mediaType } from "../utils/media.ts"
import { Address } from "../memory/address.ts"
import { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, Generation, Usage, GenerationItem } from "../model.ts"
import { REASONING_WALL_REASON, REASONING_WALL_CAUSE, EMPTY_STOP_CAUSE, CUT_WORDS_CAUSE, bareContent } from "../model.ts"
import { compile as compileContext, MEDIA_WINDOW_BYTES, type Compiled } from "./compile.ts"
import { appendContent, appendEvent, contentBlock, decodeContent, eventReader, readEvent, inputOptions, invocationAt, isInvocation, isOutputContent, requestId, wakesInput, type Content, type Data, type EventReader, type InputOptions, type Invocation, type OutputItem } from "./record.ts"
import { contextInvocation, line, predecessor, registers, type Line, type Registers } from "./registers.ts"
import { ExecutionIndex, standingReturn, type Child, type Session, type PendingTool, type ProcessorStatus } from "./execution.ts"
import { contextDescriptorAt, readContextDescriptor } from "./context-descriptor.ts"
import { historyEvents } from "./history.ts"
import { argumentObject, decodeInvocation, CALL_NAME, materialize, visibleAddress, ToolSet, type Tool, type ToolInvocation, singleIntent } from "./invocation.ts"
import { canonicalized, parseReference, reference, spokenReferences } from "./references.ts"
import { CONTINUATION_RESUMES, UNCHECKED, continuationAt, continuationJson, continuationMatches, continuationValue, unmetConditions, type ContinuationValue } from "./continuation.ts"
import { processorTools, toolName, PROCESSOR_TOOL_NAMES } from "./tools.ts"
import { inspectionReader, DEFAULT_INSPECTION_LIMITS, type InspectionLimits } from "./inspection.ts"
import { sessionCalls, stopLinks, stopSources, type SessionCall } from "./session-view.ts"

/** The empty generation: a generation that carried nothing, no text, no data, no call, is not a decision, whether
 * the output limit cut it or hidden reasoning ended it. It is the reasoning spiral the effort governor reads. */
export const EMPTY_GENERATION_REASON = "the generation ended before any text or tool call; reply with the next tool call or the answer directly: put the working into words, a store note or one cheap observation and decide from what it shows"
/** The cut words: a generation the output limit ended before any call is incomplete by construction whatever words it
 * carried; the words are not a decision either, and they never enter the window. The same spiral at a higher price. */
export const CUT_WORDS_REASON = "the output limit cut the words before any tool call, so nothing was delivered; an answer is short, an artifact is a file written with write_file in parts; reply with the next tool call or the answer directly"
/** A rejection that carries what the record keeps of the refused generation: the words that streamed before a cut,
 * as a content Block, and the usage the provider counted, so a cut is a fact in the record and never a loss. */
class Rejected extends Error {
  readonly record: Readonly<{ cause?: string; value?: Address; usage?: Usage }>
  constructor(reason: string, cause: string | undefined, value: Address | undefined, usage: Usage | undefined) {
    super(reason)
    this.record = { ...(cause === undefined ? {} : { cause }), ...(value === undefined ? {} : { value }), ...(usage === undefined ? {} : { usage }) }
  }
}
/** A declared check that could not answer: its call failed, or its classifier left a question unanswered. */
class Unchecked extends Error {}
export const LAST_GENERATION_CALL_REASON = "this is the frame's last admitted generation: no call is accepted, the words that end the turn are its return; answer from what the receipts already say"
/** The contract's word: a frame under a result schema returns that JSON value; the refusal names the contract, not
 * only the parser's token (WebArena 2026-09-16: three narrations before the JSON were refused as "Unexpected token 'I'").
 * Words before the value are its notes, kept beside the return; a value that is not the JSON asked for, or none, is refused. */
export const RESULT_SCHEMA_REASON = "this frame returns one JSON value matching its result schema: the value ends the turn, alone or after the words that led to it, and nothing follows it"
/** Words that announce an act and stop: the road is the act in the same generation, not the words again (WebArena 290,
 * 2026-09-16: eight generations in a row said "let me extract the data" and made no call). The refusal states
 * RESULT_SCHEMA_REASON once before it (desktop 2026-09-23: the reason read that sentence twice). */
const WORDS_WITHOUT_VALUE = "these words end with no JSON value: to act, put the tool call in this same generation after the words; to answer, end with the JSON"

/** The JSON value the words end with: the text whole, or its tail from the first opening brace or bracket whose suffix
 * parses, a closing fence stripped; the words before it are the notes. The reader is total here as everywhere: a
 * value the schema accepts is the return whatever was said before it, and a generation is never spent again on
 * words the record can set aside (WebArena 2026-09-16: 22 of 693 generations were refused for the words before a
 * valid value, each refusal a generation more). Undefined when no tail parses. */
const CANDIDATES = 512
const trailingJson = (text: string): Readonly<{ value: Json; text: string; notes?: string }> | undefined => {
  const parse = (candidate: string): Json | undefined => { try { return parseJson(candidate, { repair: false }) as Json } catch { return undefined } }
  const whole = parse(text)
  if (whole !== undefined) return { value: whole, text }
  let seen = 0
  for (const match of text.matchAll(/[{[]/g)) {
    if (++seen > CANDIDATES) break
    let tail = text.slice(match.index).trimEnd()
    if (tail.endsWith("```")) tail = tail.slice(0, -3).trimEnd()
    const value = parse(tail)
    if (value === undefined) continue
    const notes = text.slice(0, match.index).replace(/```(?:json)?\s*$/, "").trim()
    return { value, text: tail, ...(notes === "" ? {} : { notes }) }
  }
  return undefined
}

export type ProcessorTrace =
  | Readonly<{ kind: "processor.origin"; head: string; target: string; argument: string }>
  | Readonly<{ kind: "processor.input"; before: string; after: string }>
  | Readonly<{ kind: "processor.step.begin"; head: string; sessid: string; frame?: string }>
  | Readonly<{ kind: "processor.context"; head: string; messages: number; visibleAddresses: number }>
  | Readonly<{ kind: "processor.output"; address: string; kinds: readonly string[]; invocations: readonly Readonly<{ tool: string; argument: string; name: string }>[] }>
  | Readonly<{ kind: "processor.branch"; head: string; sessid: string; frame?: string; path: readonly string[]; tested: string; matches: Json; selected: "then" | "else" }>
  | Readonly<{ kind: "processor.return"; address: string; value: string; sessid?: string; frame?: string; source?: "machine"; words?: string; characters?: number; made?: number; unconfirmed?: number }>
  | Readonly<{ kind: "processor.rejection"; before: string; after: string; reason: string; sessid: string; frame?: string; cause?: string }>
  | Readonly<{ kind: "processor.result"; request: string; slot: number; tool: string; name: string; value: string }>
  | Readonly<{ kind: "processor.fork"; request: string; slot: number; target: string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.select"; caller: string; child: string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.step.end"; before: string; after: string }>
  | Readonly<{ kind: "processor.join"; caller: string; child: string; frame: string; result: string }>
  | Readonly<{ kind: "processor.fault"; transition: "step" | "select" | "result" | "join"; head: string; reason: string }>

export type ProcessorObserver = (event: ProcessorTrace) => void

export type ProcessorOptions = Readonly<{
  resultBytes: number
  inspection?: InspectionLimits
  /** The pictures scroll: the bytes of pictures a window shows, newest first; default MEDIA_WINDOW_BYTES. */
  mediaBytes?: number
  tools?: readonly Tool[]
  /** The tools the machine's standing connections bring, read as they stand. */
  connected?: () => readonly Tool[]
  /** The launch a program declared a session takes when invoked: the machine's own, lent to the tool set. */
  launch?: (invocation: ToolInvocation, target: Address, argument: Address) => Promise<Address>
  /** A program whose organ this machine lacks is withheld from the surface: not offered by name, refused by address
   * with the words returned here, as a computer's tools are absent without the computer. */
  withheld?: (program: Address) => string | undefined
  observe?: ProcessorObserver
}>

export type InputContent = readonly (
  | Content[number]
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string; name?: string }>
)[]

/** `sessions` are the live ones; an ended session is found by identity or listed through `Processor.ended`. */
export type StandingState = Readonly<{ historyLength: number; registers: Registers; status: ProcessorStatus; awaitingInput: boolean; control?: Address; children: readonly Child[]; sessions: readonly Session[]; tools: readonly PendingTool[] }>

export type ProcessorState = StandingState & (
  | Readonly<{ status: "terminal" }>
  | Readonly<{ status: "waiting" }>
  | Readonly<{ status: "ready"; compiled: Compiled }>
)

export type ExecutionTrace = Readonly<{ registers: Registers; events: Line }>



/** The road back to a tool a skill offered earlier in this frame: the descriptor whose reading brought it, named
 * with its address, since a reading below the base is out of the window and its tools with it (desktop 2026-09-16:
 * after the fold the model called stdin, read "unknown tool" with the shell's own list and answered with the fold's
 * summary instead of loading computer-work again). */
const reloadRoad = (memory: Memory, tools: ToolSet, head: Address, name: string): string => {
  for (const { event } of line(memory, head, undefined, "computation").slice().reverse()) {
    if (event.kind !== "result") continue
    let from: Address | undefined
    try {
      const held = invocationAt(memory, event.request, event.slot)
      if (tools.addressed(held.tool)?.definition.name !== "load") continue
      const args = decodeJson(memory.get(held.argument)!.data())
      const spelled = isJsonObject(args) && typeof args["from"] === "string" ? args["from"] : undefined
      from = spelled === undefined ? undefined : Address.parse(spelled.replace(/^sha256:/, ""))
    } catch { continue }
    if (from === undefined) continue
    const descriptor = contextDescriptorAt(memory, from)
    if (descriptor?.tools.some(tool => (tools.addressed(tool)?.definition ?? contextDescriptorAt(memory, tool))?.name === name) === true) {
      return `; ${name} is offered by ${descriptor.name}, whose reading stands below the base, out of this window: load {"from":"${reference(from)}"} offers it again`
    }
  }
  return ""
}

/** The tool list is the surface: a call names a tool the window offers, by the list the model was given. */
const invocation = (memory: Memory, tools: ToolSet, item: Extract<GenerationItem, { kind: "call" }>, compiled: Compiled, head?: Address, withheld?: ProcessorOptions["withheld"]): Invocation => {
  if (compiled.effects === "none") throw new Error("This computation permits no tool calls; return the result from the supplied input")
  const context = compiled.context
  if (!context.tools.some((tool) => tool.name === item.tool)) {
    throw new Error(context.tools.length === 0
      ? `unknown tool: ${item.tool}; no tool is offered to this generation, the frame's last: end with the words that are its return`
      : `unknown tool: ${item.tool}; the tools offered to this invocation are ${context.tools.map((tool) => tool.name).join(", ")}${head === undefined ? "" : reloadRoad(memory, tools, head, item.tool)}${item.tool.startsWith("browser_") ? "; browser_* tools are offered once browser {action:\"open\"} connects the page's automation in this frame" : ""}`)
  }
  const definition = context.tools.find((tool) => tool.name === item.tool)!
  const routine = compiled.contexts.find(binding => binding.definition.name === item.tool)
  const target = routine?.address ?? tools.named(item.tool)?.address
  const supplied = jsonObject(item.arguments, `${item.tool} arguments`)
  // Routine contracts validate the supplied value identically for named and addressed calls. Default filling
  // and wrapper repair belong to the connected-tool boundary, whose foreign schemas and emissions need them.
  const isRoutine = target !== undefined && contextDescriptorAt(memory, target) !== undefined
  const args = isRoutine ? supplied : withSchemaDefaults(withSchemaShapes(singleIntent(supplied, definition), definition.parameters), definition.parameters) as Readonly<Record<string, Json>>
  const held: Invocation = item.tool === CALL_NAME ? decodeInvocation(memory, context, tools, args)
    : { kind: "invoke", tool: routine?.address ?? tools.named(item.tool)!.address, argument: materialize(memory, context, args, `${item.tool} arguments`) }
  const connected = tools.addressed(held.tool)
  if (compiled.effects === "memory" && (connected === undefined || !PROCESSOR_TOOL_NAMES.has(connected.definition.name))) throw new Error("This computation permits Memory operations only")
  if (connected === undefined) {
    const descriptor = readContextDescriptor(memory, held.tool)
    const absent = withheld?.(held.tool)
    if (absent !== undefined) throw new Error(`${descriptor.name} is withheld on this machine: ${absent}`)
    validateSchema(parseJson(decodeUtf8(memory.get(held.argument)!.data()), { repair: false }) as Json, descriptor.parameters, `${descriptor.name} arguments`)
  } else {
    // One law for every call, at the one door: a connected tool's arguments, the machine's own or a connection's
    // (an MCP server's), are read against the schema its definition carries before the generation is admitted, as a
    // program's are. A call that lacks a required field, carries one the tool does not take or a value of the wrong
    // type is refused here, in words that name the field, and nothing of the generation is recorded or run; no tool
    // checks its fields again by hand and no provider dialect guesses at what a schema already says (desktop
    // 2026-09-19: browser_take_screenshot came as {} ten times over, a dialect calling it "argument text that did
    // not arrive whole" where the schema said which field was missing). The arguments are read as the tool will
    // read them, a text parameter given as a reference read through to its words.
    validateSchema(argumentObject(memory, held.argument, connected.definition) as Json, connected.definition.parameters, `${connected.definition.name} arguments`)
  }
  return held
}

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #tools: ToolSet
  readonly #withheld: ProcessorOptions["withheld"]
  readonly #inspection: InspectionLimits
  readonly #resultBytes: number
  readonly #mediaBytes: number
  readonly #observe: ProcessorObserver | undefined
  readonly #execution: ExecutionIndex
  /** The frozen view of a projection at its head. A projection advances in place, so
   * the view is keyed by both; observation still reverifies the head every time. */
  readonly #standing = new WeakMap<object, StandingState>()

  constructor(memory: Memory, options: ProcessorOptions) {
    if (!Number.isSafeInteger(options.resultBytes) || options.resultBytes <= 0) throw new Error("resultBytes must be a positive integer")
    this.#memory = memory
    this.#inspection = options.inspection ?? DEFAULT_INSPECTION_LIMITS
    this.#resultBytes = options.resultBytes
    this.#mediaBytes = options.mediaBytes ?? MEDIA_WINDOW_BYTES
    if (!Number.isSafeInteger(this.#mediaBytes) || this.#mediaBytes < 0) throw new Error("mediaBytes must be a non-negative integer")
    this.#tools = new ToolSet(memory, [...processorTools(options.resultBytes, options.inspection), ...(options.tools ?? [])], options.connected, options.launch)
    this.#withheld = options.withheld
    this.#execution = new ExecutionIndex(memory, this.#tools)
    this.#observe = observeSafely(options.observe)
  }

  origin(target: Address, argument: Address, parent?: Address): Address {
    readContextDescriptor(this.#memory, target)
    if (parent !== undefined) this.registers(parent)
    const head = appendEvent(this.#memory, { kind: "origin", target, argument, ...(parent === undefined ? {} : { parent }) })
    this.#observe?.({ kind: "processor.origin", head: head.toString(), target: target.toString(), argument: argument.toString() })
    return head
  }

  selectSession(root: Address, head: Address): Address {
    if (this.registers(head).frame !== undefined) throw new Error("session selection requires a session head, not a nested frame")
    const selected = appendEvent(this.#memory, { kind: "session", predecessor: root, head })
    this.execution(selected)
    return selected
  }

  /** Selecting instructions is not input, a return, or a change of computation identity. */
  context(head: Address, target: Address): Address {
    readContextDescriptor(this.#memory, target)
    const current = this.registers(head)
    if (contextInvocation(this.#memory, current).target.equals(target)) return head
    const selected = appendEvent(this.#memory, { kind: "context", predecessor: head, target })
    this.execution(selected)
    return selected
  }

  input(head: Address, content: InputContent | Address, options: InputOptions = {}): Address {
    const metadata = inputOptions(options)
    // The head must stand as a computation; the index answers from what it holds, never by folding the whole line
    // again, which cost every host publication the machine's age (a synthetic 8 000-event root: 0.1-0.4 s each).
    this.registers(head)
    const recorded: Content = content instanceof Address ? decodeContent(this.#memory.get(content)!) : content.map((part) => {
      if (part.kind !== "data" || "address" in part) return part
      return { kind: "data", address: this.#memory.append(part.data, []), mediaType: mediaType(part.mediaType), ...(part.name === undefined ? {} : { name: part.name }) }
    })
    const after = appendEvent(this.#memory, { kind: "input", predecessor: head, content: recorded, ...(content instanceof Address ? { contentAddress: content } : {}), ...metadata })
    this.#observe?.({ kind: "processor.input", before: head.toString(), after: after.toString() })
    return after
  }

  observation(head: Address, value: Address): Address {
    if (this.status(head) !== "ready") throw new Error("observation requires a ready computation")
    return appendEvent(this.#memory, { kind: "observation", predecessor: head, value })
  }

  /** Lifecycle return after the owning scheduler has settled every executor. */
  finish(head: Address, value: Address): Address {
    return this.#return(head, value, "machine")
  }

  #return(head: Address, value: Address, source?: "machine", unconfirmed: readonly string[] = []): Address {
    const state = this.execution(head)
    if (state.children.length > 0 || state.tools.length > 0) throw new Error("finish requires settled invocations")
    const block = this.#memory.get(value)
    if (block === undefined) throw new Error("return value does not stand")
    const content = decodeContent(block)
    const words = content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")
    const missed = [...new Set(unconfirmed)]
    const completed = appendEvent(this.#memory, { kind: "return", predecessor: head, value, ...(source === undefined ? {} : { source }), ...(missed.length === 0 ? {} : { unconfirmed: missed }) })
    this.#observe?.({ kind: "processor.return", address: completed.toString(), value: value.toString(), sessid: state.registers.sessid.toString(), ...(state.registers.frame === undefined ? {} : { frame: state.registers.frame.toString() }), ...(source === undefined ? {} : { source }), words: words.slice(0, 300), characters: words.length, ...(missed.length === 0 ? {} : { unconfirmed: missed.length }) })
    return completed
  }

  /** The stops of this invocation its declared continuation sent back to work since the input that last woke it: a
   * resume whose stop stands after that input. A resume an arrival forced is the arrival's, never a refusal. */
  #resumed(head: Address, read: EventReader): number {
    const stops = new Set<string>(), resumes: string[] = []
    for (let cursor: Address | undefined = head; cursor !== undefined;) {
      const event = read(cursor)
      if (wakesInput(event) || event.kind === "frame" || event.kind === "origin") break
      if (event.kind === "control" && event.path === null) resumes.push(event.at.toString())
      if (event.kind === "output") stops.add(cursor.toString())
      cursor = predecessor(this.#memory, event, read)
    }
    return resumes.filter(at => stops.has(at)).length
  }

  /** A host-completed model exchange follows the same declared continuation as a provider stop.
   * Cancellation uses finish(), which terminates ownership and does not run success continuations. */
  complete(head: Address, value: Address): Address {
    const state = this.execution(head)
    if (state.children.length > 0 || state.tools.length > 0) throw new Error("completion requires settled invocations")
    const descriptor = readContextDescriptor(this.#memory, contextInvocation(this.#memory, state.registers).target)
    if (descriptor.returns !== undefined) validateSchema(this.#controlValue(value, true), descriptor.returns, "result")
    if (descriptor.on_stop === undefined) return this.#return(head, value)
    if (state.control !== undefined) throw new Error("external completion requires an active model exchange")
    const output = this.#output(head, decodeContent(this.#memory.get(value)!), {})
    return appendEvent(this.#memory, { kind: "control", predecessor: output, path: [], at: output })
  }

  /** A window move changes visibility, never invocation ownership or execution.
   * Admission against a prior snapshot cannot cross this recorded transition. */
  setBase(head: Address, base: Address): Address {
    if (this.status(head) === "waiting") throw new Error("base change requires a ready computation or a returned computation")
    const next = appendEvent(this.#memory, { kind: "base", predecessor: head, value: base })
    this.compile(next)
    return next
  }

  /** A fold of the window: the named results stand as their heads and addresses from here on. A projection change,
   * like a base move: it changes what the window shows, never what the record holds or who owns an invocation. */
  fold(head: Address, entries: readonly Readonly<{ request: Address; slot: number; head: number }>[], by: string): Address {
    if (this.status(head) === "waiting") throw new Error("a fold requires a ready computation or a returned computation")
    if (entries.length === 0) throw new Error("a fold names at least one result")
    const next = appendEvent(this.#memory, { kind: "fold", predecessor: head, entries, by })
    this.compile(next)
    return next
  }

  /** Host scheduling uses the same invocation lowering as a Model response,
   * with its actual authorship retained in the execution record. */
  invoke(head: Address, tool: Address, argument: Address): Address {
    return this.invokeBatch(head, [{ tool, argument }])
  }

  /** Several host invocations in one output, launched together as a model's batch is. */
  invokeBatch(head: Address, calls: readonly Readonly<{ tool: Address; argument: Address }>[]): Address {
    const state = this.execution(head)
    if (state.status === "terminal" && state.registers.frame !== undefined) throw new Error("invocation requires an open computation or a returned root")
    if (calls.length === 0) throw new Error("an invocation batch names at least one call")
    for (const call of calls) if (this.#tools.addressed(call.tool) === undefined) readContextDescriptor(this.#memory, call.tool)
    return this.#output(head, calls.map(call => ({ kind: "invoke" as const, tool: call.tool, argument: call.argument })), {}, "machine")
  }

  registers(head: Address, read: EventReader = eventReader(this.#memory)) {
    return this.#execution.registers(head, read)
  }

  /** The address of a tool this processor offers by name: the record's own, the machine's and a standing connection's. */
  tool(name: string): Address | undefined {
    return this.#tools.named(name)?.address
  }

  trace(head: Address): ExecutionTrace {
    const read = eventReader(this.#memory)
    const root = line(this.#memory, head, read)
    const seen = new Set<string>()
    const events: Line[number][] = []
    const visit = (history: Line): void => {
      for (const entry of history) {
        if (seen.has(entry.address.toString())) continue
        seen.add(entry.address.toString())
        events.push(entry)
        if (entry.event.kind === "selection" || entry.event.kind === "session") visit(line(this.#memory, entry.event.head, read))
      }
    }
    visit(root)
    return Object.freeze({ registers: registers(this.#memory, root, read), events: Object.freeze(events) })
  }

  execution(head: Address, read: EventReader = eventReader(this.#memory)): StandingState {
    const projection = this.#execution.observe(head, read)
    const held = this.#standing.get(projection)
    if (held !== undefined && held.registers === projection.current && held.historyLength === projection.length && held.status === projection.status) return held
    const { current, length: historyLength, status } = projection
    const standing: StandingState = Object.freeze({ historyLength, registers: current, status, awaitingInput: projection.awaitingInput, ...(projection.control === undefined ? {} : { control: projection.control }), children: Object.freeze([...projection.children.values()]), sessions: Object.freeze([...projection.live.values()]), tools: Object.freeze([...projection.tools.values()]) })
    this.#standing.set(projection, standing)
    return standing
  }

  /** One admission may share its reader with the decisions taken on the same
   * synchronous snapshot; the reader retains verified decodings, never heads. */
  state(head: Address, read: EventReader = eventReader(this.#memory)): ProcessorState {
    const standing = this.execution(head, read)
    const { status, registers: current } = standing
    if (status !== "ready") return Object.freeze({ ...standing, status })
    const history = line(this.#memory, head, read, "computation")
    const compiled = compileContext(this.#memory, history, current, this.#tools, this.#resultBytes, read, this.#mediaBytes, this.#withheld)
    this.#observe?.({ kind: "processor.context", head: current.head.toString(), messages: compiled.context.messages.length, visibleAddresses: compiled.context.addresses.length })
    return Object.freeze({ ...standing, status: "ready", compiled })
  }

  compile(head: Address, read: EventReader = eventReader(this.#memory)): Context {
    const history = line(this.#memory, head, read)
    const state = registers(this.#memory, history, read)
    const context = compileContext(this.#memory, history, state, this.#tools, this.#resultBytes, read, this.#mediaBytes, this.#withheld).context
    this.#observe?.({ kind: "processor.context", head: state.head.toString(), messages: context.messages.length, visibleAddresses: context.addresses.length })
    return context
  }

  /** A session selected at a root head, by identity, whether it still works or ended. */
  session(head: Address, identity: Address, read: EventReader = eventReader(this.#memory)): Session | undefined {
    return this.#execution.session(head, identity, read)
  }

  /** The sessions ended at a root head, the latest ending first; `execution().sessions` lists the live ones. */
  ended(head: Address, read: EventReader = eventReader(this.#memory)): readonly Session[] {
    return this.#execution.ended(head, read)
  }

  status(head: Address): ProcessorStatus {
    return this.#execution.observe(head, eventReader(this.#memory)).status
  }

  #controlValue(value: Address, structured: boolean, memory: Pick<Memory, "get"> = this.#memory): Json {
    const block = memory.get(value)!
    let content: Content
    try { content = decodeContent(block) } catch { return decodeJson(block.data()) }
    if (content.length === 1 && content[0]?.kind === "data" && content[0].mediaType === "application/json") return decodeJson(memory.get(content[0].address)!.data())
    if (content.every(item => item.kind === "text")) {
      const text = content.map(item => item.kind === "text" ? item.text : "").join("\n")
      return structured ? parseJson(text, { repair: false }) as Json : text
    }
    return content.map(item => item.kind === "text" ? { text: item.text } : { data: reference(item.address), mediaType: item.mediaType })
  }

  /** Calls suspend expression evaluation at a durable request; restoration consumes its receipt once. */
  control(head: Address): Address | undefined {
    const state = this.execution(head)
    const invocation = contextInvocation(this.#memory, state.registers)
    const descriptor = readContextDescriptor(this.#memory, invocation.target)
    const continuation = descriptor.on_stop
    if (continuation === undefined || state.control === undefined || state.status === "terminal") return undefined
    const read = eventReader(this.#memory)
    const held = read(state.control)
    if (held.kind !== "control" || held.path === null) throw new Error("invalid active continuation")
    const stop = read(held.at)
    if (stop.kind !== "output" || stop.items.some(isInvocation)) throw new Error("continuation snapshot is not a model stop")
    const snapshot = this.execution(held.at).registers
    const registersAtStop: Readonly<Record<string, Address | undefined>> = { ...snapshot, argument: invocation.argument }
    const expressionAt = held.path.findIndex(key => key !== "then" && key !== "else")
    const branchPath = expressionAt < 0 ? held.path : held.path.slice(0, expressionAt)
    const node = continuationAt(continuation, branchPath)
    const checkpoint = (path: readonly string[] | null, request?: Address, predecessor = head): Address =>
      appendEvent(this.#memory, { kind: "control", predecessor, path, at: held.at, ...(request === undefined ? {} : { request }) })
    const since: Line[number][] = []
    for (let cursor = head; !cursor.equals(held.at);) {
      const event = read(cursor)
      since.push({ address: cursor, event })
      const before = predecessor(this.#memory, event, read)
      if (before === undefined || event.kind === "frame") throw new Error("continuation snapshot is not on this invocation")
      cursor = before
    }
    const compiled = this.state(head)
    if (compiled.status !== "ready") return head
    const visible = new Set([...compiled.compiled.context.addresses, ...Object.values(registersAtStop).flatMap(value => value === undefined ? [] : [value.toString()])])
    const retain = (address: Address): void => {
      visible.add(address.toString())
      this.#memory.get(address)!.edges.forEach(edge => visible.add(edge.toString()))
    }
    retain(invocation.argument)
    const addressOf = (value: Json): Address => {
      if (typeof value !== "string") throw new Error("Memory expression requires an address")
      const address = parseReference(value, "Memory expression")
      if (!visible.has(address.toString())) throw new Error(`Memory expression address is not visible: ${value}`)
      return address
    }
    const forwarded = new Map<string, Address>()
    const key = (path: readonly string[]): string => JSON.stringify(path)
    const bounded = inspectionReader(this.#memory, this.#inspection)
    // Projections carry their omissions, never pretend that a bounded view is the whole record.
    const projection = (items: readonly Json[], bytes: number): Json => {
      const selected: Json[] = []
      let used = 0
      for (const item of items) {
        const size = encodeUtf8(jsonText(item)).length
        if (used + size > bytes) continue
        selected.push(item); used += size
      }
      return { items: selected, omitted: items.length - selected.length }
    }
    let pending: { target: string; args: Json; path: readonly string[] } | undefined
    const suspended = Symbol("pending call")
    const evaluate = (expression: Json, path: readonly string[]): ContinuationValue => continuationValue(expression, {
      register: name => {
        const address = registersAtStop[name]
        if (address === undefined) throw new Error(`continuation register is unavailable: ${name}`)
        return reference(address)
      },
      read: value => {
        const address = addressOf(value)
        retain(address)
        return bounded.get(address)!
      },
      calls: value => {
        const head = addressOf(value), calls = sessionCalls(bounded, head, address => readEvent(bounded, address), { items: Number.MAX_SAFE_INTEGER, reach: Number.MAX_SAFE_INTEGER })
        for (const call of calls) if (call.result !== undefined) retain(parseReference(call.result.address, "call result"))
        // First what the stop's own links delivered, the machine's acts at its door, and the web links it names that
        // no read of the line opened; then the acts still open, pending or failed with nothing later past them; then
        // failures a later call of their tool went past, kept in view and marked; then the successes, newest first.
        const rank = (call: SessionCall): number => call.outcome === "pending" || (call.outcome === "failed" && call.superseded !== true) ? 0 : call.outcome === "failed" ? 1 : 2
        const stopped = (address: Address) => readEvent(bounded, address)
        return projection([...stopLinks(bounded, head, stopped), ...stopSources(bounded, head, stopped), ...[0, 1, 2].flatMap(order => calls.filter(call => rank(call) === order))], 24_576)
      },
      inputs: value => {
        const inputs: Json[] = []
        for (let cursor: Address | undefined = addressOf(value); cursor !== undefined;) {
          const event = readEvent(bounded, cursor)
          if (event.kind === "origin" || event.kind === "frame") break
          if (event.kind === "input" && event.source !== "machine") {
            retain(cursor)
            const text = event.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")
            inputs.push({ address: reference(cursor), text: text.slice(0, 2048), omittedCharacters: Math.max(0, text.length - 2048), ...(event.origin === undefined ? {} : { source: event.origin.via }) })
          }
          cursor = event.predecessor
        }
        return projection(inputs, 8192)
      },
      history: (value, from) => historyEvents(bounded, addressOf(value), from === undefined ? undefined : addressOf(from), { retain, toolName: tool => toolName(this.#memory, this.#tools, tool) }),
      call: (target, args, at) => {
        const recorded = since.find(({ event }) => event.kind === "control" && event.request !== undefined && key(event.path ?? []) === key(at))
        if (recorded?.event.kind === "control") {
          const request = recorded.event.request!
          const receipt = since.find(({ event }) => event.kind === "result" && event.request.equals(request) && event.slot === 0)?.event
          if (receipt?.kind !== "result") throw suspended
          retain(receipt.value)
          const contract = contextDescriptorAt(this.#memory, parseReference(target, "continuation call"))
          let value: Json
          try { value = this.#controlValue(receipt.value, contract?.returns !== undefined || contract?.questions !== undefined) }
          catch (error) { throw new Unchecked(`continuation call failed: ${errorMessage(error)}`) }
          try { decodeContent(this.#memory.get(receipt.value)!).forEach(part => { if (part.kind === "data") retain(part.address) }) } catch { /* Ordinary JSON already carries its bindings. */ }
          if (isJsonObject(value) && typeof value["error"] === "string") {
            const selected = since.find(({ event }) => event.kind === "selection" && contextInvocation(this.#memory, this.execution(event.head).registers).request === requestId(request, 0))?.event
            const ending = selected?.kind === "selection" ? read(selected.head) : undefined
            if (contract === undefined || ending?.kind !== "return" || ending.source === "machine") throw new Unchecked(`continuation call failed: ${value["error"]}`)
          }
          // A classifier answers every question it asks, or it did not answer: a receipt with a question missing is
          // the check's fault, never a refusal the resume bound would carry an answer past unconfirmed.
          const silent = contract?.questions === undefined ? [] : Object.keys(contract.questions).filter(name => !isJsonObject(value) || !isJsonObject(value[name]))
          if (silent.length > 0) throw new Unchecked(`continuation call failed: ${contract!.name} gave no answer to ${silent.join(", ")}`)
          forwarded.set(key(at), receipt.value)
          return value
        }
        pending = { target, args, path: at }
        throw suspended
      },
    }, path)
    if (state.children.length > 0 || state.tools.length > 0) return head
    try {
      if ("if" in node) {
        // A check refused by a bounded resume is advisory: when it cannot answer, the stop is admitted by the accepting
        // branch as its spent bound admits it, UNCHECKED; a check whose refusal is anything else stays a gate that fails.
        let tested: Json
        try { tested = continuationJson(evaluate(node.if, [...branchPath, "if"])) }
        catch (error) {
          if (!(error instanceof Unchecked) || !("resume" in node.else)) throw error
          this.#observe?.({ kind: "processor.branch", head: head.toString(), sessid: snapshot.sessid.toString(), ...(snapshot.frame === undefined ? {} : { frame: snapshot.frame.toString() }), path: branchPath, tested: error.message.slice(0, 1000), matches: node.matches, selected: "then" })
          return checkpoint([...branchPath, "then"])
        }
        const selected = continuationMatches(tested, node.matches) ? "then" : "else"
        this.#observe?.({ kind: "processor.branch", head: head.toString(), sessid: snapshot.sessid.toString(), ...(snapshot.frame === undefined ? {} : { frame: snapshot.frame.toString() }), path: branchPath, tested: jsonText(tested).slice(0, 1000), matches: node.matches, selected })
        return checkpoint([...branchPath, selected])
      }
      if (since.some(({ event }) => wakesInput(event))) return checkpoint(null)
      if ("resume" in node) {
        // The bound: past CONTINUATION_RESUMES refusals since the last waking input, the stop is admitted by its
        // accepting branch, the `then` of the nearest condition it failed; a bare resume admits the stop's own words.
        if (this.#resumed(head, read) < CONTINUATION_RESUMES) return checkpoint(null)
        const failed = branchPath.lastIndexOf("else")
        if (failed >= 0) {
          this.#observe?.({ kind: "processor.branch", head: head.toString(), sessid: snapshot.sessid.toString(), ...(snapshot.frame === undefined ? {} : { frame: snapshot.frame.toString() }), path: branchPath.slice(0, failed), tested: `resume bound ${CONTINUATION_RESUMES} reached`, matches: null, selected: "then" })
          return checkpoint([...branchPath.slice(0, failed), "then"])
        }
        return this.#return(head, stop.contentAddress ?? appendContent(this.#memory, []), undefined, ["condition"])
      }
      // What the admitted stop still missed: every condition on its path taken as accepted that its tested value
      // does not meet, which only the bound above does. The return keeps their names for the ending to say.
      const unconfirmed = branchPath.flatMap((selected, index) => {
        const condition = continuationAt(continuation, branchPath.slice(0, index))
        if (selected !== "then" || !("if" in condition)) return []
        try { return unmetConditions(continuationJson(evaluate(condition.if, [...branchPath.slice(0, index), "if"])), condition.matches) }
        catch (error) { if (error instanceof Unchecked) return [UNCHECKED]; throw error }
      })
      const at = [...branchPath, "return"]
      const evaluated = evaluate(node.return, at)
      if (evaluated instanceof Block) {
        decodeContent(evaluated)
        if (descriptor.returns !== undefined) validateSchema(this.#controlValue(evaluated.address, true, bounded), descriptor.returns, "continuation return")
        return this.#return(head, evaluated.address, undefined, unconfirmed)
      }
      const value = continuationJson(evaluated)
      if (descriptor.returns !== undefined) validateSchema(value, descriptor.returns, "continuation return")
      const original = forwarded.get(key(at))
      if (original !== undefined) {
        let content = false
        try { decodeContent(this.#memory.get(original)!); content = true } catch { /* A JSON Block needs a Content envelope. */ }
        if (content) return this.#return(head, original, undefined, unconfirmed)
      }
      return this.#return(head, appendContent(this.#memory, [{ kind: "text", text: typeof value === "string" && descriptor.returns === undefined ? value : jsonText(value) }]), undefined, unconfirmed)
    } catch (error) {
      if (error !== suspended) throw error
      if (pending === undefined || state.status !== "ready") return head
      const { target, args, path } = pending
      const tool = parseReference(target, "continuation call")
      const connected = this.#tools.addressed(tool)
      const definition = contextDescriptorAt(this.#memory, tool) ?? connected?.definition
      if (definition === undefined) throw new Error(`continuation callable is unavailable: ${target}`)
      const absent = this.#withheld?.(tool)
      if (absent !== undefined) throw new Error(`${definition.name} is withheld on this machine: ${absent}`)
      if (compiled.compiled.effects === "none") throw new Error("This computation permits no tool calls; return the result from the supplied input")
      if (compiled.compiled.effects === "memory" && (connected === undefined || !PROCESSOR_TOOL_NAMES.has(connected.definition.name))) throw new Error("This computation permits Memory operations only")
      validateSchema(args, definition.parameters, `${definition.name} arguments`)
      const argument = materialize(this.#memory, { ...compiled.compiled.context, addresses: [...visible] }, args, `${definition.name} arguments`)
      const after = this.invoke(head, tool, argument)
      const request = line(this.#memory, after, undefined, "computation").findLast(({ event }) => event.kind === "output")!.address
      return checkpoint(path, request, after)
    }
  }
  step(state: ProcessorState, generation: Generation, head: Address = state.registers.head): Address {
    if (state.status !== "ready") throw new Error(`processor state is ${state.status}`)
    if (state.control !== undefined) throw new Error("a model decision cannot overtake its continuation")
    return this.#transition("step", head, () => {
      // The model's authority is its original snapshot. Only outside input and
      // child progress may arrive before that decision is committed.
      const read = eventReader(this.#memory)
      let cursor: Address | undefined = head
      let unread = false
      while (cursor !== undefined && !cursor.equals(state.registers.head)) {
        const event = read(cursor)
        if (event.kind !== "selection" && event.kind !== "session" && event.kind !== "input" && event.kind !== "result" && !(event.kind === "output" && event.source === "machine" && event.items.every(isInvocation))) throw new Error("generation cannot overtake another decision")
        unread ||= wakesInput(event) || event.kind === "result"
        cursor = predecessor(this.#memory, event, read)
      }
      if (cursor === undefined) throw new Error("generation head does not extend its snapshot")
      return this.#step(state, generation, head, unread)
    })
  }

  #step(state: Extract<ProcessorState, { status: "ready" }>, generation: Generation, head: Address, unread: boolean): Address {
    const { registers: before, compiled } = state
    this.#observe?.({ kind: "processor.step.begin", head: before.head.toString(), sessid: before.sessid.toString(), ...(before.frame === undefined ? {} : { frame: before.frame.toString() }) })
    let items: OutputItem[]
    let continuation: Readonly<{ continuation?: Data }> = {}
    let notes: Address | undefined
    const draft = generation.draft === undefined ? undefined : this.#memory.append(generation.draft, [])
    const visible = generation.made === undefined ? compiled.context : { ...compiled.context, addresses: [...compiled.context.addresses, ...generation.made] }
    // The words' margin is the whole generation's, not each part's: the first words lose what precedes them and the
    // last what follows them, while a break between two parts ("…in a different order.\n" then a JSON value) stays.
    const spoken = generation.items.flatMap((item, at) => item.kind === "text" && bareContent(item.text).trim() !== "" ? [at] : [])
    const wordsAt = (at: number): string | undefined => {
      const item = generation.items[at]
      if (item?.kind !== "text" || !spoken.includes(at)) return undefined
      const text = bareContent(item.text)
      return at === spoken[0] && at === spoken.at(-1) ? text.trim() : at === spoken[0] ? text.trimStart() : at === spoken.at(-1) ? text.trimEnd() : text
    }
    try {
      if (generation.finishReason === "yield" && (generation.limit !== undefined || generation.draft !== undefined || compiled.lastGeneration)) throw new Error("yield requires an open invocation with no incomplete generation")
      if (draft !== undefined && (generation.limit === undefined || generation.finishReason === "stop")) throw new Error("incomplete draft requires a cut generation, never an accepted answer")
      // The cut is named before its words are read: a generation the output limit ended with no call is no decision,
      // so its words are kept as said, never resolved, and the limit is the refusal's cause (Stan staging trace
      // 2026-09-23: a cut working note spelled an invented `sha256:7c83c25fa89c`, was refused for that reference with
      // no cause, and the limit that ended it after 40 s went unnamed).
      if (generation.finishReason === "limit" && !generation.items.some(item => item.kind === "call")) {
        throw this.#cut(generation, draft, generation.items.flatMap((item, at): Content[number][] => {
          if (item.kind === "text") { const text = wordsAt(at); return text === undefined ? [] : [{ kind: "text", text }] }
          return item.kind === "data" ? [{ kind: "data", address: this.#memory.append(item.data, []), mediaType: mediaType(item.mediaType), ...(item.name === undefined ? {} : { name: item.name }) }] : []
        }))
      }
      items = generation.items.flatMap((item, at): OutputItem[] => {
        if (item.kind === "text") {
          // The window's notation the model echoed around its words is stripped: the words are the content, the
          // record spells their address itself; words that were nothing but notation are no words. Words stand
          // canonical, without the blank lines around them: the window shows a model its own words as the record
          // holds them, and a margin it once emitted is imitated and grown (Stan staging trace 2026-09-23: the
          // chat's replies opened with 0, then 1, then up to 25 newlines over 30 turns).
          const text = wordsAt(at)
          if (text === undefined) return []
          // Every accepted message now stands as Content with bound references, including words beside a call.
          // Reject invented references before appending that Content, so a proposal cannot fault the machine. What
          // the machine itself made of these words before their admission stands beside the window.
          for (const token of spokenReferences(text)) visibleAddress(visible, token, "content", (address) => this.#memory.get(address) !== undefined)
          return [{ kind: "text", text: canonicalized(visible.addresses, text) }]
        }
        if (item.kind === "data") {
          const type = mediaType(item.mediaType)
          const address = type === "application/json" && item.name === undefined ? materialize(this.#memory, visible, decodeJson(item.data), "JSON result") : this.#memory.append(item.data, [])
          return [{ kind: "data", address, mediaType: type, ...(item.name === undefined ? {} : { name: item.name }) }]
        }
        return [invocation(this.#memory, this.#tools, item, compiled, head, this.#withheld)]
      })
      const invocations = items.filter(isInvocation)
      const waitingForChildren = items.length === 0 && state.children.length > 0 && !compiled.lastGeneration
      // An empty generation under a schema keeps the empty generation's own reason and road, below.
      if (generation.finishReason === "stop" && invocations.length === 0 && items.length > 0 && !waitingForChildren && compiled.context.responseSchema !== undefined && (!unread || compiled.lastGeneration)) {
        let found: ReturnType<typeof trailingJson>
        try {
          if (items.some(item => item.kind !== "text")) throw new Error("structured result must contain JSON text only")
          found = trailingJson(items.map(item => item.kind === "text" ? item.text : "").join(""))
          if (found === undefined) throw new Error(WORDS_WITHOUT_VALUE)
          validateSchema(found.value, compiled.context.responseSchema, "result")
        } catch (error) { throw new Error(`${RESULT_SCHEMA_REASON}; ${errorMessage(error)}; expected schema: ${jsonText(compiled.context.responseSchema)}`) }
        // The notes rest beside the return: the words before the value are the frame's working, kept as data the
        // return names, and the value alone is what the caller reads.
        if (found.notes !== undefined) {
          notes = this.#memory.append(encodeUtf8(found.notes), [])
          items = [{ kind: "text", text: found.text }]
        }
      }
      // the return cycle keeps the prefix: the tools stay declared at the last generation; a call made anyway is refused.
      if (compiled.lastGeneration && invocations.length > 0) throw new Error(LAST_GENERATION_CALL_REASON)
      // Ending the turn empty is the wait gesture only while an invocation is pending or something arrived since
      // the snapshot. On an idle line, or at the frame's last admitted generation, it is a lapse, whatever ended
      // it: a return carries words.
      const idle = !unread && state.children.length === 0 && state.tools.length === 0
      if (invocations.length === 0 && generation.finishReason === "stop" && items.length === 0 && (idle || compiled.lastGeneration)) throw this.#cut(generation, draft, [])
      if (generation.finishReason === "tool" && invocations.length === 0) {
        throw new Error("model finish reason tool has no invocation")
      } else if (generation.finishReason !== "tool" && invocations.length !== 0) {
        throw new Error(`model finish reason ${generation.finishReason} has an invocation`)
      }
      if (generation.continuation !== undefined) {
        const type = mediaType(generation.continuation.mediaType)
        continuation = { continuation: { kind: "data", address: this.#memory.append(generation.continuation.data, []), mediaType: type } }
      }
    } catch (error) {
      const why = errorMessage(error)
      // The cut rests, and so does the refusal: the words of a rejected generation stand as data the rejection
      // names, for the return cycle and for the audit (bn-fit-modify 2026-09-09: what the model concluded one
      // generation before a refused reference was not in the record).
      const words = generation.items.filter((item): item is Readonly<{ kind: "text"; text: string }> => item.kind === "text")
      // Plain text, not content: a refusal may be about a reference these very words hold, so they are kept as they
      // were said and read as data, never resolved.
      const record = error instanceof Rejected ? error.record : words.length === 0 ? (draft === undefined ? {} : { value: draft }) : { value: draft === undefined ? this.#memory.append(encodeUtf8(words.map((item) => item.text).join("\n")), []) : appendContent(this.#memory, [...words, { kind: "data", address: draft, mediaType: "application/json" }]), ...(generation.usage === undefined ? {} : { usage: generation.usage }) }
      const rejected = appendEvent(this.#memory, { kind: "rejection", predecessor: head, reason: why, ...record })
      // The rejection names its line and its cause in the trace as it does in the record: which session was refused and
      // by which law is read from one line (2026-09-20: the trace held the reason's words alone).
      this.#observe?.({ kind: "processor.rejection", before: before.head.toString(), after: rejected.toString(), reason: why, sessid: before.sessid.toString(), ...(before.frame === undefined ? {} : { frame: before.frame.toString() }), ...(record.cause === undefined ? {} : { cause: record.cause }) })
      this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: rejected.toString() })
      return rejected
    }

    const content = items.filter(isOutputContent)
    // The return cycle: at the frame's last admitted generation the words are the return whatever arrived meanwhile;
    // the frame is not asked again, so the arrival is recorded before the return as evidence.
    if (generation.finishReason === "stop" && (!unread || compiled.lastGeneration)) {
      const value = appendContent(this.#memory, content)
      if (readContextDescriptor(this.#memory, compiled.target).on_stop !== undefined) {
        const output = this.#output(head, content, continuation, undefined, generation.usage)
        return appendEvent(this.#memory, { kind: "control", predecessor: output, path: [], at: output })
      }
      const completed = appendEvent(this.#memory, { kind: "return", predecessor: head, value, ...continuation, ...(notes === undefined ? {} : { notes }), ...(generation.usage === undefined ? {} : { usage: generation.usage }) })
      if (this.#observe !== undefined) {
        // An admitted return in the trace: whose, the head of its words and what it made.
        const words = content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")
        this.#observe({ kind: "processor.return", address: completed.toString(), value: value.toString(), sessid: before.sessid.toString(), ...(before.frame === undefined ? {} : { frame: before.frame.toString() }),
          words: words.slice(0, 300), characters: words.length, made: generation.made?.length ?? 0 })
      }
      this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: completed.toString() })
      return completed
    }

    // A limit that ended the generation after complete calls: the calls are made and the loss rides the output.
    const after = this.#output(head, items, continuation, undefined, generation.usage, generation.finishReason === "tool" ? generation.limit : undefined, draft, generation.finishReason === "yield" && !unread)
    this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: after.toString() })
    return after
  }

  /** The refusal of a generation that decided nothing, a cut or an empty stop. The cut rests: its words are no
   * decision and stand in the record as data the rejection names, unresolved, so a return cycle may reuse them instead
   * of generating them again (circuit-fibsqrt 2026-09-08: 576 s of cut generations regenerated whole); at the
   * reasoning wall the hidden reasoning that streamed stands instead. The cause always rides as data: the adapter's
   * code, the wall's, or the cut's or empty stop's own. */
  #cut(generation: Generation, draft: Address | undefined, words: Content): Rejected {
    const held: Content[number][] = [...words, ...(draft === undefined ? [] : [{ kind: "data" as const, address: draft, mediaType: "application/json" }])]
    const block = held.length === 0 ? undefined : contentBlock(held, false)
    const kept = block !== undefined ? this.#memory.append(block.data(), block.edges) : generation.hidden === undefined || generation.hidden === "" ? undefined : this.#memory.append(encodeUtf8(generation.hidden), [])
    const said = words.length > 0
    const cause = generation.cause ?? (generation.limit === REASONING_WALL_REASON ? REASONING_WALL_CAUSE : generation.limit === undefined && !said ? EMPTY_STOP_CAUSE : CUT_WORDS_CAUSE)
    return new Rejected(generation.limit ?? (said ? CUT_WORDS_REASON : EMPTY_GENERATION_REASON), cause, kept, generation.usage)
  }

  #output(head: Address, items: readonly OutputItem[], continuation: Readonly<{ continuation?: Data }>, source?: "machine", usage?: Usage, limit?: string, draft?: Address, awaitInput = false): Address {
    const output = appendEvent(this.#memory, { kind: "output", predecessor: head, items, ...continuation, ...(source === undefined ? {} : { source }), ...(usage === undefined ? {} : { usage }), ...(limit === undefined ? {} : { limit }), ...(draft === undefined ? {} : { draft }), ...(awaitInput ? { awaitInput: true as const } : {}) })
    this.#observe?.({
      kind: "processor.output",
      address: output.toString(),
      kinds: items.map((item) => item.kind),
      invocations: items.filter(isInvocation).map((held) => ({ tool: held.tool.toString(), argument: held.argument.toString(), name: toolName(this.#memory, this.#tools, held.tool) })),
    })
    head = output
    items.filter(isInvocation).forEach((item, slot) => {
      if (this.#tools.addressed(item.tool) !== undefined) return
      const frame = appendEvent(this.#memory, { kind: "frame", request: output, slot })
      head = appendEvent(this.#memory, { kind: "selection", predecessor: head, head: frame })
      this.#observe?.({ kind: "processor.fork", request: output.toString(), slot, target: item.tool.toString(), frame: frame.toString(), selection: head.toString() })
    })
    return head
  }

  result(caller: Address, request: Address, slot: number, value: Address): Address {
    return this.#transition("result", caller, () => {
      const read = eventReader(this.#memory)
      const invocation = this.#execution.observe(caller, read).unresolved.get(requestId(request, slot))
      if (invocation === undefined) throw new Error("invocation is not pending on the caller line")
      return this.#result(caller, invocation, value)
    })
  }

  /** The calls a line holds open that nothing can answer, each with the name its definition gives; see
   * ExecutionIndex.orphans. */
  orphans(head: Address): readonly Readonly<{ invocation: ToolInvocation; name: string }>[] {
    // The tool's definition stands in the record though no binding offers it: its name is read off the block.
    return this.#execution.orphans(head, eventReader(this.#memory)).map(invocation => ({ invocation, name: toolName(this.#memory, this.#tools, invocation.tool) }))
  }

  /** The machine's own answer to such a call: a result on the record that says the call was not made, so the line
   * reads on and nothing disappears. */
  settle(caller: Address, invocation: ToolInvocation, value: Address): Address {
    return this.#transition("result", caller, () => {
      const orphan = this.#execution.orphans(caller, eventReader(this.#memory)).find(held => held.request.equals(invocation.request) && held.slot === invocation.slot)
      if (orphan === undefined) throw new Error("invocation is not an unanswerable call on the caller line")
      return this.#result(caller, orphan, value)
    })
  }

  #result(caller: Address, invocation: ToolInvocation, value: Address): Address {
    const { request, slot } = invocation
    if (this.#memory.get(value) === undefined) throw new Error(`result value does not stand: ${value}`)
    const result = appendEvent(this.#memory, { kind: "result", predecessor: caller, request, slot, value })
    this.#observe?.({ kind: "processor.result", request: request.toString(), slot, tool: invocation.tool.toString(), name: toolName(this.#memory, this.#tools, invocation.tool), value: value.toString() })
    return result
  }

  select(caller: Address, child: Address): Address {
    return this.#transition("select", caller, () => {
      const read = eventReader(this.#memory)
      const state = this.#execution.observe(child, read).current
      if (state.frame === undefined) throw new Error("selected head has no frame")
      const frame = read(state.frame)
      if (frame.kind !== "frame") throw new Error("selected frame is invalid")
      const standing = this.#execution.observe(caller, read).children.get(requestId(frame.request, frame.slot))
      if (standing === undefined) throw new Error("selected frame is not open on the caller line")
      if (standing.head.equals(child)) return caller
      let cursor: Address | undefined = child
      while (cursor !== undefined && !cursor.equals(standing.head)) cursor = predecessor(this.#memory, read(cursor), read)
      if (cursor === undefined) throw new Error("selected head does not advance its child line")
      const selection = appendEvent(this.#memory, { kind: "selection", predecessor: caller, head: child })
      this.#observe?.({ kind: "processor.select", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), selection: selection.toString() })
      return selection
    })
  }

  join(caller: Address, child: Address): Address {
    return this.#transition("join", caller, () => this.#join(caller, child))
  }

  #join(caller: Address, child: Address): Address {
    const read = eventReader(this.#memory)
    const childExecution = this.#execution.observe(child, read)
    const state = childExecution.current
    if (state.frame === undefined) throw new Error("returned head has no frame")
    if (childExecution.status !== "terminal") throw new Error("returned head is not terminal")
    const frame = read(state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const selected = this.#execution.observe(caller, read).children.get(requestId(frame.request, frame.slot))
    if (selected === undefined) throw new Error("caller does not have the frame open")
    if (!selected.head.equals(child)) throw new Error("caller has not selected the returned head")
    const returned = standingReturn(this.#memory, child, read)
    if (returned === undefined) throw new Error("terminal child has no standing return")
    // This synchronous join already proved the invocation pending at caller;
    // reuse that proof instead of folding the same growing parent line twice.
    const result = this.#result(caller, selected, returned.value)
    this.#observe?.({ kind: "processor.join", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), result: result.toString() })
    return result
  }

  #transition(transition: Extract<ProcessorTrace, { kind: "processor.fault" }>["transition"], head: Address, run: () => Address): Address {
    try {
      return run()
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", transition, head: head.toString(), reason: errorMessage(error) })
      throw error
    }
  }
}
