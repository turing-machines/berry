import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { isObservation, resultText } from "./compile.ts"
import { contextBytes, mediaBytes } from "./context-size.ts"
import { toolNameAt } from "./context-descriptor.ts"
import { appendValue } from "./invocation.ts"
import type { Processor, ProcessorState } from "./processor.ts"
import { decodeContent, eventReader, invocationAt, isInvocation, requestId, wakesInput, type EventReader } from "./record.ts"
import { contextInvocation, lastUsage, line, type Line } from "./registers.ts"

/** Compaction is a policy over the record, decided here and executed by Machine: nothing in this file invokes,
 * schedules or publishes. Two pressures, each its own: the model's, the provider's own count of the last
 * generation's tokens over the catalog's context length, pressing at contextPressure of it; and the machine's, the
 * projection's bytes over the admission bound, using the same pressure fraction. Either starts a compactor, and the decision
 * names which; a record without a token count is pressed by bytes alone. The bytes bound itself is the machine's
 * admission wall over what it can see before sending. */
export type WindowPolicy = Readonly<{ contextBytes: number; contextTokens?: number; contextPressure: number }>

export type Fill = Readonly<{ contextTokens?: number; inputTokens?: number; outputTokens?: number; fill?: number }>

/** The fill of a frame's window as the model measured it: the newest generation's tokens over the context length. */
export const windowFill = (memory: Memory, head: Address, contextTokens: number | undefined, read: EventReader = eventReader(memory)): Fill => {
  const usage = lastUsage(memory, head, read)
  if (contextTokens === undefined || usage === undefined) return {}
  // A usage measured before the base moved measured another window: after a compaction the fill is unknown until
  // the next generation (path-tracing 2026-09-09: "75 % full" spoken of a window a tenth full).
  let at = head
  for (let steps = 0; steps < 64; steps += 1) {
    const event = read(at)
    if (event.kind === "base") return { contextTokens }
    if (event.kind === "output" || event.kind === "origin" || event.kind === "frame") break
    if (!("predecessor" in event)) break
    at = event.predecessor
  }
  return { contextTokens, inputTokens: usage.input, outputTokens: usage.output, fill: Math.round(((usage.input + usage.output) / contextTokens) * 1000) / 1000 }
}

/** Two walls, one pressure: the model's own count of its window and the machine's count of the projection's bytes
 * each press on their own, whichever first. The bytes that press are the ones no scroll can shed, the text and the
 * data that is not a picture: pictures scroll on their own bound (compile.ts), and counting them here made a window
 * at its picture budget compact its text (video-processing 2026-09-09: two compactions in nine generations with the
 * picture budget equal to the byte wall). */
export const pressure = (fill: Fill, projectionBytes: number, policy: WindowPolicy): Pressure | undefined =>
  fill.fill !== undefined && fill.fill >= policy.contextPressure ? "tokens" : projectionBytes > policy.contextBytes * policy.contextPressure ? "bytes" : undefined

/** What pressed: the model's token count, the projection's bytes, or the admission wall itself. */
export type Pressure = "tokens" | "bytes" | "wall"

export type FoldEntry = Readonly<{ request: Address; slot: number; head: number }>

/** What a compactor proposes: a delivered summary to adopt (the base moves), a fold to write (the projection
 * changes), a frame to start (a summary or classifications), or nothing; `by` names the mechanism, kept in the record. */
export type Compaction =
  | Readonly<{ kind: "adopt"; next: Address; base: Address; result: Address; beforeBytes: number; afterBytes: number }>
  | Readonly<{ kind: "fold"; next: Address; entries: readonly FoldEntry[]; by: string; beforeBytes: number; afterBytes: number }>
  | Readonly<{ kind: "start"; request: Address; pressure: Pressure; by: string }>
  | Readonly<{ kind: "none" }>

/** What the machine says of the moment the decision is made at. atWall: the frame cannot be admitted as it stands.
 * covered: the run's remaining clock covers the return's reserve and one more generation, so a compactor started
 * now can return before the deadline; under a clock that does not, no compactor starts, since its summary would
 * land after the run's end and the generations it costs are the frame's closing stretch (a run with no clock is
 * covered). An adoption is never withheld: a summary that stands shrinks the window at no cost. */
export type Admission = Readonly<{ atWall: boolean; covered: boolean }>

type Ready = Extract<ProcessorState, { status: "ready" }>

/** Whether a delivered compactor result may move the base: the result of a compactor started from this base, with
 * words, and a window that shrinks by more than the result's own message. */
const adoption = (memory: Memory, processor: Processor, state: Pick<Ready, "registers"> & { compiled: Pick<Ready["compiled"], "context"> }, targets: readonly Address[], history: Line, recent: Line, beforeBytes: number, read: EventReader): Compaction | undefined => {
  for (const { event } of recent.toReversed()) {
    if (event.kind !== "result" || !targets.some(target => invocationAt(memory, event.request, event.slot, read).tool.equals(target))) continue
    const request = read(event.request)
    if (request.kind !== "output") throw new Error("result request is not an output")
    const sourceBase = processor.registers(request.predecessor, read).base
    if (!sourceBase.equals(state.registers.base)) continue
    const selected = history.findLast(({ event: held }) => {
      if (held.kind !== "selection") return false
      const returned = read(held.head)
      if (returned.kind !== "return" || !returned.value.equals(event.value)) return false
      const frame = line(memory, held.head, read, "computation")[0]?.event
      return frame?.kind === "frame" && frame.request.equals(event.request) && frame.slot === event.slot
    })?.event
    if (selected?.kind !== "selection" || !processor.registers(selected.head, read).base.equals(sourceBase)) continue
    const block = memory.get(event.value)!
    try {
      if (!decodeContent(block).some(part => part.kind === "data" || part.text.trim() !== "")) continue
    } catch (error) {
      const failure = decodeJson(block.data())
      if (isJsonObject(failure) && typeof failure.error === "string") continue
      throw error
    }
    // The base moves to the launching call batch: it, its receipts and every later message stay, the summary in its
    // chronological place; only the earlier prefix the compactor read leaves the window.
    const next = processor.setBase(state.registers.head, event.request)
    const afterBytes = contextBytes(processor.compile(next, read))
    const returnedBytes = contextBytes({ system: "", tools: [], messages: state.compiled.context.messages.filter(message => message.role === "user" && "call" in message && message.call === requestId(event.request, event.slot)) })
    if (beforeBytes - afterBytes <= returnedBytes) continue
    return { kind: "adopt", next, base: event.request, result: event.value, beforeBytes, afterBytes }
  }
  return undefined
}

/** The decision at a ready boundary of a frame that is not itself the compactor: adopt a delivered summary, start
 * a compactor, or nothing. */
export const completedCompaction = (memory: Memory, processor: Processor, head: Address, targets: readonly Address[], read: EventReader = eventReader(memory)): Compaction | undefined => {
  const history = line(memory, head, read, "computation")
  const context = processor.compile(head, read)
  return adoption(memory, processor, { registers: processor.registers(head, read), compiled: { context } }, targets,
    history, history.slice(history.findLastIndex(({ event }) => event.kind === "base") + 1), contextBytes(context), read)
}

export const compaction = (memory: Memory, processor: Processor, state: Ready, target: Address, policy: WindowPolicy, { atWall, covered }: Admission, targets: readonly Address[] = [target], read: EventReader = eventReader(memory)): Compaction => {
  if (targets.some(candidate => state.compiled.target.equals(candidate))) return { kind: "none" }
  const head = state.registers.head
  const history = line(memory, head, read, "computation")
  const lastBase = history.findLastIndex(({ event }) => event.kind === "base")
  const recent = history.slice(lastBase + 1)
  const beforeBytes = contextBytes(state.compiled.context)
  const adopted = adoption(memory, processor, state, targets, history, recent, beforeBytes, read)
  if (adopted !== undefined) return adopted
  if (state.children.some(child => targets.some(candidate => child.tool.equals(candidate)))) return { kind: "none" }
  // One attempt per base, one more at the wall: below the hard bound a failed or unhelpful result stays ordinary
  // evidence and the same base is not compacted again, so no retry loop starts. At the hard bound, where the
  // alternative is refusing admission, one more attempt follows each stretch of the frame's own work since the
  // last attempt: an input, or a generation that invoked something other than the compactor. Words alone are
  // not work, so a failure is never retried on the window that failed.
  const lastAttempt = recent.findLastIndex(({ event }) => event.kind === "output" && event.items.some(item => isInvocation(item) && item.tool.equals(target)))
  const work = ({ event }: Line[number]): boolean => event.kind === "input"
    || (event.kind === "output" && event.source !== "machine" && event.items.some(item => isInvocation(item) && !item.tool.equals(target)))
  if (lastAttempt >= 0) {
    if (!atWall || !recent.slice(lastAttempt + 1).some(work)) return { kind: "none" }
  } else if (lastBase >= 0 && !recent.some(({ event }) => event.kind === "input" || event.kind === "output" || event.kind === "return")) return { kind: "none" }
  const pressing = atWall ? "wall" : pressure(windowFill(memory, head, policy.contextTokens, read), beforeBytes - mediaBytes(state.compiled.context), policy)
  if (pressing === undefined) return { kind: "none" }
  if (!covered) return { kind: "none" }
  return { kind: "start", request: processor.invoke(head, target, appendValue(memory, {})), pressure: pressing, by: "summary" }
}

/** Maintenance can settle after the answer. Preserve that answer without
 * admitting another Model generation; recorded results retain their ordinary
 * semantics, including histories produced before this scheduling policy. */
export const maintenanceReturn = (memory: Memory, head: Address, targets: readonly Address[], read: EventReader = eventReader(memory)): Address | undefined => {
  let at = head
  let maintenance = false
  for (;;) {
    const event = read(at)
    if (event.kind === "return") return maintenance ? event.value : undefined
    if (event.kind === "result") {
      const request = read(event.request)
      if (request.kind !== "output" || request.source !== "machine" || !targets.some(candidate => invocationAt(memory, event.request, event.slot, read).tool.equals(candidate))) return undefined
      maintenance = true
    } else if (!["selection", "session", "base", "fold", "context", "observation"].includes(event.kind) && !(event.kind === "input" && !wakesInput(event))) return undefined
    if (!("predecessor" in event)) return undefined
    at = event.predecessor
  }
}

/** Compaction is an abstract mechanism with three bodies, composed in an order and tried as a ladder: a change of
 * the window's projection that shrinks it without rewriting the record. A summary moves the base behind a note the
 * model wrote (lossy, the model's); a fold names results that stand as their heads and addresses from here on, decided
 * by a rule (free, blind) or by a classifier asked the seed's questions (cheap, sighted); load brings any folded
 * result back whole. The laws are one: a compactor never compacts its own frame, a running compactor is waited for, a
 * delivered outcome is adopted whether or not the window presses, each mechanism has one attempt per base and one
 * more at the wall after work, and a frame is started only under a clock that covers it. */
export interface Compactor {
  readonly name: string
  /** The frames this compactor launches, by their target descriptor: the machine bounds and recognizes them. */
  readonly targets: readonly Address[]
  /** A delivered outcome to adopt, pressing or not. */
  adopt(view: View): Compaction | undefined
  /** The index in view.recent of this mechanism's last attempt since the base, -1 for none. */
  attempted(view: View): number
  /** Under pressure, this mechanism's proposal: a fold written, a frame started, or nothing it can do. */
  propose(view: View, pressing: Pressure): Compaction | undefined
}

/** The record as the compactors read it at one head: the state, the line, the stretch since the base, the window's
 * size and the walls. Built once per decision, read by every mechanism. */
/** What the compactors read of the state: the registers, the compiled window with its target and task, the children. */
export type Standing = Readonly<{ registers: Ready["registers"]; compiled: Pick<Ready["compiled"], "context" | "target" | "task">; children: readonly Readonly<{ tool: Address }>[] }>

export type View = Readonly<{
  memory: Memory
  processor: Processor
  read: EventReader
  state: Standing
  history: Line
  recent: Line
  lastBase: number
  beforeBytes: number
  policy: WindowPolicy
  admission: Admission
}>

export const viewAt = (memory: Memory, processor: Processor, state: Ready, policy: WindowPolicy, admission: Admission, read: EventReader = eventReader(memory)): View => {
  const history = line(memory, state.registers.head, read, "computation")
  const lastBase = history.findLastIndex(({ event }) => event.kind === "base")
  return { memory, processor, read, state, history, recent: history.slice(lastBase + 1), lastBase, beforeBytes: contextBytes(state.compiled.context), policy, admission }
}

const isWork = ({ event }: Line[number], targets: readonly Address[]): boolean => event.kind === "input"
  || (event.kind === "output" && event.source !== "machine" && event.items.some(item => isInvocation(item) && !targets.some(target => item.tool.equals(target))))

/** The ladder: adoptions first, then, under pressure, each mechanism in its order until one proposes. */
export const compact = (view: View, compactors: readonly Compactor[]): Compaction => {
  const targets = compactors.flatMap(compactor => compactor.targets)
  if (targets.some(candidate => view.state.compiled.target.equals(candidate))) return { kind: "none" }
  for (const compactor of compactors) {
    const adopted = compactor.adopt(view)
    if (adopted !== undefined) return adopted
  }
  if (view.state.children.some(child => targets.some(candidate => child.tool.equals(candidate)))) return { kind: "none" }
  const { atWall, covered } = view.admission
  const pressing = atWall ? "wall" : pressure(windowFill(view.memory, view.state.registers.head, view.policy.contextTokens, view.read), view.beforeBytes - mediaBytes(view.state.compiled.context), view.policy)
  if (pressing === undefined) return { kind: "none" }
  // After a base moved, nothing is compacted again until the frame did something on the new window.
  if (view.lastBase >= 0 && !view.recent.some(({ event }) => event.kind === "input" || event.kind === "output" || event.kind === "return")) return { kind: "none" }
  for (const compactor of compactors) {
    const last = compactor.attempted(view)
    if (last >= 0 && (!atWall || !view.recent.slice(last + 1).some(entry => isWork(entry, targets)))) continue
    const proposal = compactor.propose(view, pressing)
    if (proposal === undefined) continue
    if (proposal.kind === "start" && !covered) continue
    return proposal
  }
  return { kind: "none" }
}

/** A delivered outcome at a head, for the maintenance path: the frame returned, its compactors' results land. */
export const adoptions = (memory: Memory, processor: Processor, head: Address, compactors: readonly Compactor[], read: EventReader = eventReader(memory)): Compaction | undefined => {
  const history = line(memory, head, read, "computation")
  const lastBase = history.findLastIndex(({ event }) => event.kind === "base")
  const context = processor.compile(head, read)
  const registers = processor.registers(head, read)
  const state: Standing = { registers, compiled: { context, target: contextInvocation(memory, registers, read).target }, children: [] }
  const view: View = { memory, processor, read, state, history, recent: history.slice(lastBase + 1), lastBase, beforeBytes: contextBytes(context), policy: { contextBytes: Infinity, contextPressure: 1 }, admission: { atWall: false, covered: true } }
  for (const compactor of compactors) {
    const adopted = compactor.adopt(view)
    if (adopted !== undefined) return adopted
  }
  return undefined
}

/** The summary: the seed's compact-summary routine writes a note over the frozen window and the base moves behind it.
 * As the last resort of a ladder (`onlyAtWall`) it proposes only at the wall, where the alternative is refusing
 * admission, and leaves the pressure below it to the folds. */
export class SummaryCompaction implements Compactor {
  readonly name = "summary"
  readonly targets: readonly Address[]
  readonly #target: Address
  readonly #onlyAtWall: boolean
  constructor(target: Address, options: Readonly<{ onlyAtWall?: boolean }> = {}) { this.#target = target; this.targets = Object.freeze([target]); this.#onlyAtWall = options.onlyAtWall === true }
  adopt(view: View): Compaction | undefined {
    return adoption(view.memory, view.processor, view.state, this.targets, view.history, view.recent, view.beforeBytes, view.read)
  }
  attempted(view: View): number {
    return view.recent.findLastIndex(({ event }) => event.kind === "output" && event.items.some(item => isInvocation(item) && item.tool.equals(this.#target)))
  }
  propose(view: View, pressing: Pressure): Compaction | undefined {
    if (this.#onlyAtWall && pressing !== "wall") return undefined
    return { kind: "start", request: view.processor.invoke(view.state.registers.head, this.#target, appendValue(view.memory, {})), pressure: pressing, by: this.name }
  }
}

/** The rule of a fold: results older than the newest `keepRecent` generations, of at least `minBytes`, fold to their
 * first `head` characters. */
export type FoldRule = Readonly<{ keepRecent: number; minBytes: number; head: number }>

type Candidate = Readonly<{ at: number; request: Address; slot: number; value: Address; bytes: number; age: number; tool: Address; argument: Address }>

/** The results a fold may name: those since the base that are not folded, not a compactor's own, old enough and big
 * enough, the biggest first. */
const candidates = (view: View, rule: FoldRule, exclude: readonly Address[]): readonly Candidate[] => {
  const folded = new Set<string>()
  for (const { event } of view.recent) if (event.kind === "fold") for (const entry of event.entries) folded.add(requestId(entry.request, entry.slot))
  const found: Candidate[] = []
  view.recent.forEach(({ event }, at) => {
    if (event.kind !== "result" || folded.has(requestId(event.request, event.slot))) return
    const invocation = invocationAt(view.memory, event.request, event.slot, view.read)
    if (exclude.some(target => invocation.tool.equals(target))) return
    const { bytes } = resultText(view.memory, event.value, 0)
    if (bytes < rule.minBytes) return
    const age = view.recent.slice(at + 1).filter(({ event: later }) => later.kind === "output" && later.source !== "machine").length
    if (age < rule.keepRecent) return
    found.push({ at, request: event.request, slot: event.slot, value: event.value, bytes, age, tool: invocation.tool, argument: invocation.argument })
  })
  return found.sort((left, right) => right.bytes - left.bytes)
}

/** A fold's attempt stands only while no result arrived after it: a fold is not a frame that may fail, and every new
 * result is new matter for the rule or the classifier, so the attempt is spent by the results it saw, not by the base. */
const sinceResults = (view: View, last: number): number => last >= 0 && view.recent.slice(last + 1).some(({ event }) => event.kind === "result") ? -1 : last

/** The candidates a program that folds was asked about since the base, by their call id: what it kept stands. */
const askedSince = (view: View, targets: readonly Address[]): ReadonlySet<string> => {
  const asked = new Set<string>()
  for (const { event } of view.recent) {
    if (event.kind !== "output" || event.source !== "machine") continue
    for (const item of event.items) {
      if (!isInvocation(item) || !targets.some(target => item.tool.equals(target))) continue
      const block = view.memory.get(item.argument)
      if (block === undefined) continue
      try { const value = decodeJson(block.data()); if (isJsonObject(value) && isJsonObject(value["candidate"]) && typeof value["candidate"]["call"] === "string") asked.add(value["candidate"]["call"]) } catch { /* not this program's argument */ }
    }
  }
  return asked
}

const written = (view: View, entries: readonly FoldEntry[], by: string): Extract<Compaction, { kind: "fold" }> => {
  const next = view.processor.fold(view.state.registers.head, entries, by)
  return { kind: "fold", next, entries, by, beforeBytes: view.beforeBytes, afterBytes: contextBytes(view.processor.compile(next, view.read)) }
}

/** The rule alone: free, instant, blind. Every candidate folds to its head; the rule is data in the event's `by`. It
 * does not overrule a sighted judgment: a result a classifier program (`respect`) was asked about and kept stands, and
 * the summary, the model's own, is the rung that may let it go. */
export class AlgorithmicCompaction implements Compactor {
  readonly name = "algorithm"
  readonly targets: readonly Address[] = Object.freeze([])
  readonly #rule: FoldRule
  readonly #exclude: readonly Address[]
  readonly #respect: readonly Address[]
  constructor(rule: FoldRule, exclude: readonly Address[] = [], respect: readonly Address[] = []) { this.#rule = rule; this.#exclude = exclude; this.#respect = respect }
  adopt(): undefined { return undefined }
  attempted(view: View): number { return sinceResults(view, view.recent.findLastIndex(({ event }) => event.kind === "fold" && event.by === this.name)) }
  propose(view: View): Compaction | undefined {
    const kept = askedSince(view, this.#respect)
    const found = candidates(view, this.#rule, [...this.#exclude, ...this.#respect]).filter(candidate => !kept.has(requestId(candidate.request, candidate.slot)))
    if (found.length === 0) return undefined
    const proposal = written(view, found.map(candidate => ({ request: candidate.request, slot: candidate.slot, head: this.#rule.head })), this.name)
    return proposal.afterBytes < proposal.beforeBytes ? proposal : undefined
  }
}

export type ClassifierRule = FoldRule & Readonly<{ batch: number; threshold: number }>

const clip = (text: string, length: number): string => text.length <= length ? text : `${text.slice(0, length)}…`
const textOf = (memory: Memory, address: Address, length: number): string => clip(resultText(memory, address, length + 1).text, length)

/** A classifier asked the seed's questions, one frame per candidate, launched as one batch: does the call still
 * matter, does its result still need to stand verbatim. The answers land as results and are adopted as one fold that
 * names what folds and folds the answers themselves, so the window keeps none of the bookkeeping. */
export class ClassifierCompaction implements Compactor {
  readonly name = "classifier"
  readonly targets: readonly Address[]
  readonly #target: Address
  readonly #rule: ClassifierRule
  readonly #exclude: readonly Address[]
  constructor(target: Address, rule: ClassifierRule, exclude: readonly Address[] = []) { this.#target = target; this.#rule = rule; this.targets = Object.freeze([target]); this.#exclude = exclude }

  attempted(view: View): number {
    return sinceResults(view, view.recent.findLastIndex(({ event }) => (event.kind === "fold" && event.by === this.name) || (event.kind === "output" && event.source === "machine" && event.items.some(item => isInvocation(item) && item.tool.equals(this.#target)))))
  }

  propose(view: View, pressing: Pressure): Compaction | undefined {
    // A candidate already asked about since the base is not asked again: the answer that kept it stands in the record.
    const asked = askedSince(view, this.targets)
    const found = candidates(view, this.#rule, [...this.#exclude, ...this.targets]).filter(candidate => !asked.has(requestId(candidate.request, candidate.slot))).slice(0, this.#rule.batch)
    if (found.length === 0) return undefined
    const { memory } = view
    const messages = view.state.compiled.context.messages.filter(message => !isObservation(message))
    // The candidate's head and the recent words ride the argument, which the launch notice spells in the window too,
    // so they are short: a classifier reads a glimpse, the record holds the whole.
    const recent = messages.slice(-Math.max(1, Math.min(this.#rule.keepRecent, 4))).map(message => ({ role: message.role, text: clip(message.content.map(part => part.kind === "text" ? part.text : `[${part.mediaType}]`).join("\n"), 160) }))
    const goal = clip(view.state.compiled.task ?? "", 300)
    const calls = found.map(candidate => ({ tool: this.#target, argument: appendValue(memory, {
      goal, recent,
      candidate: { request: candidate.request.toString(), slot: candidate.slot, call: requestId(candidate.request, candidate.slot), tool: toolNameAt(memory, candidate.tool), argument: textOf(memory, candidate.argument, 240),
        result: { head: textOf(memory, candidate.value, 240), bytes: candidate.bytes }, age: candidate.age },
    }) }))
    return { kind: "start", request: view.processor.invokeBatch(view.state.registers.head, calls), pressure: pressing, by: this.name }
  }

  adopt(view: View): Compaction | undefined {
    const folded = new Set<string>()
    for (const { event } of view.recent) if (event.kind === "fold") for (const entry of event.entries) folded.add(requestId(entry.request, entry.slot))
    const entries: FoldEntry[] = []
    for (const { event } of view.recent) {
      if (event.kind !== "result" || folded.has(requestId(event.request, event.slot))) continue
      const invocation = invocationAt(view.memory, event.request, event.slot, view.read)
      if (!invocation.tool.equals(this.#target)) continue
      // The answer folds itself whatever it says: the bookkeeping never stands in the window.
      entries.push({ request: event.request, slot: event.slot, head: 0 })
      const decided = this.#decided(view, event.value, invocation.argument)
      if (decided !== undefined && !folded.has(requestId(decided.request, decided.slot))) entries.push(decided)
    }
    if (entries.length === 0) return undefined
    return written(view, entries, this.name)
  }

  /** The candidate the answer speaks of and what it says: kept whole when its verbatim text still matters, its head
   * when only the call matters, its address alone otherwise; an answer that is not the contract's folds nothing. */
  #decided(view: View, value: Address, argument: Address): FoldEntry | undefined {
    let answers: unknown, asked: unknown
    try {
      const block = view.memory.get(value)
      const argued = view.memory.get(argument)
      if (block === undefined || argued === undefined) return undefined
      // The answers stand as the frame returned them: words that spell a JSON value, or the value itself.
      try { answers = parseJson(decodeContent(block).map(part => part.kind === "text" ? part.text : "").join(""), { repair: false }) } catch { answers = decodeJson(block.data()) }
      asked = decodeJson(argued.data())
    } catch { return undefined }
    if (!isJsonObject(answers) || !isJsonObject(asked) || !isJsonObject(asked["candidate"])) return undefined
    const candidate = asked["candidate"]
    if (typeof candidate["request"] !== "string" || !Number.isSafeInteger(candidate["slot"])) return undefined
    const noul = (name: string): number | undefined => { const held = answers[name]; return isJsonObject(held) && typeof held["noul"] === "number" ? held["noul"] : undefined }
    const verbatim = noul("result_verbatim"), matters = noul("call_matters")
    if (verbatim === undefined || matters === undefined) return undefined
    if (verbatim >= this.#rule.threshold) return undefined
    let request: Address
    try { request = Address.parse(candidate["request"]) } catch { return undefined }
    return { request, slot: candidate["slot"] as number, head: matters >= this.#rule.threshold ? this.#rule.head : 0 }
  }
}

/** The questions a program that folds asks, by name: the seed's fold routine answers these two. */
export const FOLD_QUESTIONS = Object.freeze(["call_matters", "result_verbatim"] as const)
