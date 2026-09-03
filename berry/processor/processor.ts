import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeBytes } from "./bytes.ts"
import { renderText } from "./text.ts"
import type { Context, Model, ModelItem } from "./port.ts"
import { project } from "./projector.ts"
import { appendEvent, isOperation, readEvent, type Content, type Event, type Operation, type OutputItem } from "./record.ts"
import { line, registers } from "./registers.ts"
import { isRecord, type Value } from "./value.ts"

export type ProcessorTrace =
  | Readonly<{ kind: "processor.boot"; head: string; system: string; argument: boolean }>
  | Readonly<{ kind: "processor.input"; before: string; after: string }>
  | Readonly<{ kind: "processor.cycle.begin"; head: string; base: string; tag: string; frame?: string }>
  | Readonly<{ kind: "processor.context"; head: string; messages: number; visibleAddresses: number }>
  | Readonly<{ kind: "processor.output"; request: string; items: readonly string[]; reason: "stop" | "tool" | "limit" }>
  | Readonly<{ kind: "processor.result"; operation: "load" | "store"; request: string; slot: number; value: string }>
  | Readonly<{ kind: "processor.fork"; request: string; slot: number; system: string; base: "head" | "base" | string; frame: string; receipt: string }>
  | Readonly<{ kind: "processor.cycle.end"; before: string; after: string }>
  | Readonly<{ kind: "processor.join"; caller: string; child: string; frame: string; result: string }>
  | Readonly<{ kind: "processor.fault"; operation: "cycle" | "join"; head: string; reason: string }>

export type ProcessorObserver = (event: ProcessorTrace) => void

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

const exactKeys = (value: Readonly<Record<string, Value>>, required: readonly string[], optional: readonly string[] = []): void => {
  const admitted = new Set([...required, ...optional])
  for (const name of required) if (value[name] === undefined) throw new Error(`missing argument: ${name}`)
  for (const name of Object.keys(value)) if (!admitted.has(name)) throw new Error(`unknown argument: ${name}`)
}

const record = (value: Value, name: string): Readonly<Record<string, Value>> => {
  if (!isRecord(value)) throw new Error(`${name} arguments are not a record`)
  return value
}

const addressOf = (value: Value | undefined): Address | undefined => {
  if (typeof value !== "string") return undefined
  try { return Address.parse(value) } catch { return undefined }
}

const visibleAddress = (context: Context, value: Value | undefined, name: string): Address => {
  const address = addressOf(value)
  if (address === undefined) throw new Error(`${name} is not an address`)
  if (!context.addresses.has(address.toString())) throw new Error(`${name} is not visible: ${address}`)
  return address
}

const operation = (item: Extract<ModelItem, { kind: "call" }>, context: Context): Operation => {
  const args = record(item.arguments, item.tool)
  if (item.tool === "load") {
    exactKeys(args, ["from"])
    return { kind: "load", from: visibleAddress(context, args["from"], "load.from") }
  }
  if (item.tool === "store") {
    exactKeys(args, ["data", "edges"])
    if (typeof args["data"] !== "string") throw new Error("store.data is not a string")
    const named = args["edges"]
    if (!Array.isArray(named)) throw new Error("store.edges is not an array")
    const edges = named.map((held) => visibleAddress(context, held, "store edge"))
    return { kind: "store", data: args["data"], edges: edgeSet(edges) }
  }
  if (item.tool === "call") {
    exactKeys(args, ["system", "base"], ["argument"])
    const base = args["base"]
    if (base !== "head" && base !== "base" && addressOf(base) === undefined) throw new Error("call.base is neither head, base nor an address")
    return {
      kind: "call",
      system: visibleAddress(context, args["system"], "call.system"),
      base: base === "head" || base === "base" ? base : visibleAddress(context, base, "call.base"),
      ...(args["argument"] === undefined ? {} : { argument: args["argument"] }),
    }
  }
  throw new Error(`unknown instruction: ${item.tool}`)
}

const halted = (event: Event): boolean => event.kind === "output" && event.reason === "stop"

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #model: Model
  readonly #observe: ProcessorObserver | undefined

  constructor(memory: Memory, model: Model, observe?: ProcessorObserver) {
    this.#memory = memory
    this.#model = model
    this.#observe = observe
  }

  boot(system: Address, argument?: Value): Address {
    const block = this.#memory.get(system)
    if (block === undefined) throw new Error(`system does not stand: ${system}`)
    renderText(block)
    const head = appendEvent(this.#memory, { kind: "boot", system, ...(argument === undefined ? {} : { argument }) })
    this.#observe?.({ kind: "processor.boot", head: head.toString(), system: system.toString(), argument: argument !== undefined })
    return head
  }

  input(head: Address, content: Content): Address {
    registers(this.#memory, line(this.#memory, head))
    const after = appendEvent(this.#memory, { kind: "input", predecessor: head, content })
    this.#observe?.({ kind: "processor.input", before: head.toString(), after: after.toString() })
    return after
  }

  async cycle(headAt: Address, signal?: AbortSignal): Promise<Address> {
    try {
      return await this.#cycle(headAt, signal)
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", operation: "cycle", head: headAt.toString(), reason: reason(error) })
      throw error
    }
  }

  async #cycle(headAt: Address, signal?: AbortSignal): Promise<Address> {
    const history = line(this.#memory, headAt)
    const before = registers(this.#memory, history)
    if (halted(history.at(-1)!.event)) return before.head
    this.#observe?.({ kind: "processor.cycle.begin", head: before.head.toString(), base: before.base.toString(), tag: before.tag.toString(), ...(before.frame === undefined ? {} : { frame: before.frame.toString() }) })
    const context = project(this.#memory, history, before)
    this.#observe?.({ kind: "processor.context", head: before.head.toString(), messages: context.messages.length, visibleAddresses: context.addresses.size })
    const response = await this.#model.respond(context, signal)
    const items: OutputItem[] = response.items.map((item) => item.kind === "text" ? { kind: "text", text: item.text } : operation(item, context))
    const output = appendEvent(this.#memory, { kind: "output", predecessor: before.head, items, reason: response.reason })
    this.#observe?.({ kind: "processor.output", request: output.toString(), items: items.map((item) => item.kind), reason: response.reason })
    let head = output
    let slot = 0
    for (const item of items) {
      if (!isOperation(item)) continue
      if (item.kind === "load") {
        const block = this.#memory.get(item.from)
        if (block === undefined) throw new Error(`load source does not stand: ${item.from}`)
        head = appendEvent(this.#memory, { kind: "result", predecessor: head, request: output, slot, value: item.from })
        this.#observe?.({ kind: "processor.result", operation: "load", request: output.toString(), slot, value: item.from.toString() })
      } else if (item.kind === "store") {
        const stored = this.#memory.append(decodeBytes(item.data), item.edges)
        head = appendEvent(this.#memory, { kind: "result", predecessor: head, request: output, slot, value: stored })
        this.#observe?.({ kind: "processor.result", operation: "store", request: output.toString(), slot, value: stored.toString() })
      } else if (item.kind === "call") {
        const target = this.#memory.get(item.system)
        if (target === undefined) throw new Error(`call system does not stand: ${item.system}`)
        renderText(target)
        if (item.base instanceof Address && !history.some(({ address }) => address.equals(item.base as Address))) throw new Error(`call base is not on the selected line: ${item.base}`)
        const frame = appendEvent(this.#memory, { kind: "frame", request: output, slot })
        head = appendEvent(this.#memory, { kind: "receipt", predecessor: head, frame })
        this.#observe?.({ kind: "processor.fork", request: output.toString(), slot, system: item.system.toString(), base: item.base instanceof Address ? item.base.toString() : item.base, frame: frame.toString(), receipt: head.toString() })
      }
      slot += 1
    }
    this.#observe?.({ kind: "processor.cycle.end", before: before.head.toString(), after: head.toString() })
    return head
  }

  join(caller: Address, child: Address): Address {
    try {
      return this.#join(caller, child)
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", operation: "join", head: caller.toString(), reason: reason(error) })
      throw error
    }
  }

  #join(caller: Address, child: Address): Address {
    const childLine = line(this.#memory, child)
    const state = registers(this.#memory, childLine)
    if (state.frame === undefined) throw new Error("returned head has no frame")
    if (!halted(childLine.at(-1)!.event)) throw new Error("returned head is not terminal")
    const frame = readEvent(this.#memory, state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const callerLine = line(this.#memory, caller)
    if (!callerLine.some(({ address }) => address.equals(frame.request))) throw new Error("caller does not contain the frame request")
    if (!callerLine.some(({ event }) => event.kind === "receipt" && event.frame.equals(state.frame as Address))) throw new Error("caller does not contain the frame receipt")
    if (callerLine.some(({ event }) => event.kind === "result" && event.request.equals(frame.request) && event.slot === frame.slot)) throw new Error("call already has a result")
    const request = readEvent(this.#memory, frame.request)
    if (request.kind !== "output") throw new Error("frame request is not an output")
    const joined = new Set(callerLine.flatMap(({ event }) => event.kind === "result" && event.request.equals(frame.request) ? [event.slot] : []))
    const pending = request.items.filter(isOperation).map((item, slot) => ({ item, slot })).find(({ item, slot }) => item.kind === "call" && !joined.has(slot))
    if (pending === undefined) throw new Error("call request has no pending result")
    if (pending.slot !== frame.slot) throw new Error(`call result is out of order: expected slot ${pending.slot}, received ${frame.slot}`)
    const result = appendEvent(this.#memory, { kind: "result", predecessor: caller, request: frame.request, slot: frame.slot, value: child })
    this.#observe?.({ kind: "processor.join", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), result: result.toString() })
    return result
  }
}
