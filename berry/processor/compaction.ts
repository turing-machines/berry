import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { contextBytes, mediaBytes } from "./context-size.ts"
import { appendValue } from "./invocation.ts"
import type { Processor, ProcessorState } from "./processor.ts"
import { decodeContent, eventReader, invocationAt, isInvocation, requestId, wakesInput, type EventReader } from "./record.ts"
import { lastUsage, line, type Line } from "./registers.ts"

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

export type Compaction =
  | Readonly<{ kind: "adopt"; next: Address; base: Address; result: Address; beforeBytes: number; afterBytes: number }>
  | Readonly<{ kind: "start"; request: Address; pressure: Pressure }>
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
  return { kind: "start", request: processor.invoke(head, target, appendValue(memory, {})), pressure: pressing }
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
    } else if (!["selection", "session", "base", "context", "observation"].includes(event.kind) && !(event.kind === "input" && !wakesInput(event))) return undefined
    if (!("predecessor" in event)) return undefined
    at = event.predecessor
  }
}
