import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeHex } from "./hex.ts"
import { decodeText } from "./text.ts"
import type { Context, FinishReason, Generation, GenerationItem } from "./model.ts"
import { compile as compileContext } from "./compile.ts"
import { appendEvent, instructionId, isInstruction, readEvent, type Content, type Event, type Instruction, type OutputItem } from "./record.ts"
import { invocation, line, registers } from "./registers.ts"
import { isJsonObject, type Json } from "./json.ts"
import { mediaType } from "./media.ts"

export type ProcessorTrace =
  | Readonly<{ kind: "processor.boot"; head: string; system: string; argument: boolean }>
  | Readonly<{ kind: "processor.input"; before: string; after: string }>
  | Readonly<{ kind: "processor.step.begin"; head: string; base: string; tag: string; frame?: string }>
  | Readonly<{ kind: "processor.context"; head: string; messages: number; visibleAddresses: number }>
  | Readonly<{ kind: "processor.output"; address: string; itemKinds: readonly string[]; finishReason: FinishReason }>
  | Readonly<{ kind: "processor.result"; instruction: "load" | "store"; request: string; slot: number; value: string }>
  | Readonly<{ kind: "processor.fork"; request: string; slot: number; system: string; base: "head" | "base" | string; frame: string; receipt: string }>
  | Readonly<{ kind: "processor.step.end"; before: string; after: string }>
  | Readonly<{ kind: "processor.join"; caller: string; child: string; frame: string; result: string }>
  | Readonly<{ kind: "processor.fault"; transition: "step" | "join"; head: string; reason: string }>

export type ProcessorObserver = (event: ProcessorTrace) => void

export type InputContent = readonly (
  | Content[number]
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }>
)[]

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

const exactKeys = (value: Readonly<Record<string, Json>>, required: readonly string[], optional: readonly string[] = []): void => {
  const admitted = new Set([...required, ...optional])
  for (const name of required) if (value[name] === undefined) throw new Error(`missing argument: ${name}`)
  for (const name of Object.keys(value)) if (!admitted.has(name)) throw new Error(`unknown argument: ${name}`)
}

const jsonObject = (value: Json, name: string): Readonly<Record<string, Json>> => {
  if (!isJsonObject(value)) throw new Error(`${name} arguments are not a JSON object`)
  return value
}

const addressOf = (value: Json | undefined): Address | undefined => {
  if (typeof value !== "string") return undefined
  try { return Address.parse(value) } catch { return undefined }
}

const visibleAddress = (context: Context, value: Json | undefined, name: string): Address => {
  const address = addressOf(value)
  if (address === undefined) throw new Error(`${name} is not an address`)
  if (!context.addresses.has(address.toString())) throw new Error(`${name} is not visible: ${address}`)
  return address
}

const instruction = (item: Extract<GenerationItem, { kind: "call" }>, context: Context): Instruction => {
  const args = jsonObject(item.arguments, item.tool)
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
    exactKeys(args, ["system"], ["base", "argument"])
    const base = args["base"] ?? "head"
    const resolvedBase = base === "head" || base === "base" ? base : visibleAddress(context, base, "call.base")
    return {
      kind: "call",
      system: visibleAddress(context, args["system"], "call.system"),
      base: resolvedBase,
      ...(args["argument"] === undefined ? {} : { argument: args["argument"] }),
    }
  }
  throw new Error(`unknown instruction: ${item.tool}`)
}

const stopped = (event: Event): boolean => event.kind === "output" && event.finishReason === "stop"

const segment = (memory: Memory, history: ReturnType<typeof line>) => {
  const state = registers(memory, history)
  const anchor = state.frame ?? state.tag
  const start = history.findIndex(({ address }) => address.equals(anchor))
  if (start < 0) throw new Error("computation anchor is not on its line")
  return history.slice(start + 1)
}

const openFrames = (memory: Memory, history: ReturnType<typeof line>): readonly Address[] => {
  const current = segment(memory, history)
  const settled = new Set(current.flatMap(({ event }) => event.kind === "result" ? [instructionId(event.request, event.slot)] : []))
  return Object.freeze(current.flatMap(({ event }) => {
    if (event.kind !== "receipt") return []
    const frame = readEvent(memory, event.frame)
    if (frame.kind !== "frame") throw new Error("receipt does not name a frame")
    return settled.has(instructionId(frame.request, frame.slot)) ? [] : [event.frame]
  }))
}

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #observe: ProcessorObserver | undefined

  constructor(memory: Memory, observe?: ProcessorObserver) {
    this.#memory = memory
    this.#observe = observe
  }

  boot(system: Address, argument?: Json): Address {
    const block = this.#memory.get(system)
    if (block === undefined) throw new Error(`system does not stand: ${system}`)
    decodeText(block)
    const head = appendEvent(this.#memory, { kind: "boot", system, ...(argument === undefined ? {} : { argument }) })
    this.#observe?.({ kind: "processor.boot", head: head.toString(), system: system.toString(), argument: argument !== undefined })
    return head
  }

  input(head: Address, content: InputContent): Address {
    registers(this.#memory, line(this.#memory, head))
    const recorded: Content = content.map((part) => {
      if (part.kind !== "data" || "address" in part) return part
      return { kind: "data", address: this.#memory.append(part.data, []), mediaType: mediaType(part.mediaType) }
    })
    const after = appendEvent(this.#memory, { kind: "input", predecessor: head, content: recorded })
    this.#observe?.({ kind: "processor.input", before: head.toString(), after: after.toString() })
    return after
  }

  registers(head: Address) {
    return registers(this.#memory, line(this.#memory, head))
  }

  system(head: Address): Address {
    const history = line(this.#memory, head)
    return invocation(this.#memory, registers(this.#memory, history)).system
  }

  compile(head: Address): Context {
    const history = line(this.#memory, head)
    const state = registers(this.#memory, history)
    const context = compileContext(this.#memory, history, state)
    this.#observe?.({ kind: "processor.context", head: state.head.toString(), messages: context.messages.length, visibleAddresses: context.addresses.size })
    return context
  }

  terminal(head: Address): boolean {
    const history = line(this.#memory, head)
    return stopped(history.at(-1)!.event) && openFrames(this.#memory, history).length === 0
  }

  /** Frames whose recorded call has no result on the selected line. */
  openFrames(head: Address): readonly Address[] {
    return openFrames(this.#memory, line(this.#memory, head))
  }

  step(headAt: Address, generation: Generation): Address {
    try {
      return this.#step(headAt, generation)
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", transition: "step", head: headAt.toString(), reason: reason(error) })
      throw error
    }
  }

  #step(headAt: Address, generation: Generation): Address {
    const history = line(this.#memory, headAt)
    const before = registers(this.#memory, history)
    if (stopped(history.at(-1)!.event)) return before.head
    this.#observe?.({ kind: "processor.step.begin", head: before.head.toString(), base: before.base.toString(), tag: before.tag.toString(), ...(before.frame === undefined ? {} : { frame: before.frame.toString() }) })
    const context = compileContext(this.#memory, history, before)
    const items: OutputItem[] = generation.items.map((item) => {
      if (item.kind === "text") return item
      if (item.kind === "data") {
        return { kind: "data", address: this.#memory.append(item.data, []), mediaType: mediaType(item.mediaType) }
      }
      return instruction(item, context)
    })
    const output = appendEvent(this.#memory, { kind: "output", predecessor: before.head, items, finishReason: generation.finishReason })
    this.#observe?.({ kind: "processor.output", address: output.toString(), itemKinds: items.map((item) => item.kind), finishReason: generation.finishReason })
    let head = output
    let slot = 0
    for (const item of items) {
      if (!isInstruction(item)) continue
      if (item.kind === "load") {
        const block = this.#memory.get(item.from)
        if (block === undefined) throw new Error(`load source does not stand: ${item.from}`)
        head = appendEvent(this.#memory, { kind: "result", predecessor: head, request: output, slot, value: item.from })
        this.#observe?.({ kind: "processor.result", instruction: "load", request: output.toString(), slot, value: item.from.toString() })
      } else if (item.kind === "store") {
        const stored = this.#memory.append(decodeHex(item.data), item.edges)
        head = appendEvent(this.#memory, { kind: "result", predecessor: head, request: output, slot, value: stored })
        this.#observe?.({ kind: "processor.result", instruction: "store", request: output.toString(), slot, value: stored.toString() })
      } else if (item.kind === "call") {
        const target = this.#memory.get(item.system)
        if (target === undefined) throw new Error(`call system does not stand: ${item.system}`)
        decodeText(target)
        if (item.base instanceof Address && !history.some(({ address }) => address.equals(item.base as Address))) throw new Error(`call base is not on the selected line: ${item.base}`)
        const frame = appendEvent(this.#memory, { kind: "frame", request: output, slot })
        head = appendEvent(this.#memory, { kind: "receipt", predecessor: head, frame })
        this.#observe?.({ kind: "processor.fork", request: output.toString(), slot, system: item.system.toString(), base: item.base instanceof Address ? item.base.toString() : item.base, frame: frame.toString(), receipt: head.toString() })
      }
      slot += 1
    }
    this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: head.toString() })
    return head
  }

  join(caller: Address, child: Address): Address {
    try {
      return this.#join(caller, child)
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", transition: "join", head: caller.toString(), reason: reason(error) })
      throw error
    }
  }

  #join(caller: Address, child: Address): Address {
    const childLine = line(this.#memory, child)
    const state = registers(this.#memory, childLine)
    if (state.frame === undefined) throw new Error("returned head has no frame")
    if (!stopped(childLine.at(-1)!.event) || openFrames(this.#memory, childLine).length > 0) throw new Error("returned head is not terminal")
    const frame = readEvent(this.#memory, state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const callerLine = line(this.#memory, caller)
    const current = segment(this.#memory, callerLine)
    if (!current.some(({ address }) => address.equals(frame.request))) throw new Error("caller segment does not contain the frame request")
    if (!current.some(({ event }) => event.kind === "receipt" && event.frame.equals(state.frame as Address))) throw new Error("caller segment does not contain the frame receipt")
    if (current.some(({ event }) => event.kind === "result" && event.request.equals(frame.request) && event.slot === frame.slot)) throw new Error("call already has a result")
    const result = appendEvent(this.#memory, { kind: "result", predecessor: caller, request: frame.request, slot: frame.slot, value: child })
    this.#observe?.({ kind: "processor.join", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), result: result.toString() })
    return result
  }
}
