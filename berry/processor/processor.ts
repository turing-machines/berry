import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeHex } from "./hex.ts"
import type { Context, FinishReason, Generation, GenerationItem } from "./model.ts"
import { compile as compileContext, type Compiled } from "./compile.ts"
import { appendEvent, instructionAt, instructionId, isInstruction, readEvent, type Content, type Event, type Instruction, type OutputItem } from "./record.ts"
import { line, predecessor, registers, type Line, type Registers } from "./registers.ts"
import { encodeJson, isJsonObject, type Json } from "./json.ts"
import { mediaType } from "./media.ts"
import { readContextDescriptor } from "./context-descriptor.ts"

export type ProcessorTrace =
  | Readonly<{ kind: "processor.origin"; head: string; target: string; argument: string }>
  | Readonly<{ kind: "processor.input"; before: string; after: string }>
  | Readonly<{ kind: "processor.step.begin"; head: string; base: string; tag: string; frame?: string }>
  | Readonly<{ kind: "processor.context"; head: string; messages: number; visibleAddresses: number }>
  | Readonly<{ kind: "processor.output"; address: string; itemKinds: readonly string[]; finishReason: FinishReason }>
  | Readonly<{ kind: "processor.result"; instruction: "load" | "store"; request: string; slot: number; value: string }>
  | Readonly<{ kind: "processor.fork"; request: string; slot: number; target: string; base: "head" | "base" | string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.select"; caller: string; child: string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.step.end"; before: string; after: string }>
  | Readonly<{ kind: "processor.join"; caller: string; child: string; frame: string; result: string }>
  | Readonly<{ kind: "processor.fault"; transition: "step" | "select" | "join"; head: string; reason: string }>

export type ProcessorObserver = (event: ProcessorTrace) => void

export type InputContent = readonly (
  | Content[number]
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }>
)[]

type StandingState = Readonly<{ history: Line; registers: Registers }>

export type ProcessorState = StandingState & (
  | Readonly<{ status: "terminal" }>
  | Readonly<{ status: "waiting"; children: readonly Child[] }>
  | Readonly<{ status: "ready"; compiled: Compiled }>
)

export type Child = Readonly<{ frame: Address; head: Address }>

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
  if (!context.addresses.includes(address.toString())) throw new Error(`${name} is not visible: ${address}`)
  return address
}

const instruction = (memory: Memory, item: Extract<GenerationItem, { kind: "call" }>, compiled: Compiled): Instruction => {
  const context = compiled.context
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
    exactKeys(args, ["target", "argument"], ["base"])
    const base = args["base"] ?? "head"
    const resolvedBase = base === "head" || base === "base" ? base : visibleAddress(context, base, "call.base")
    return {
      kind: "call",
      target: visibleAddress(context, args["target"], "call.target"),
      base: resolvedBase,
      argument: visibleAddress(context, args["argument"], "call.argument"),
    }
  }
  const target = compiled.bindings.find((binding) => binding.definition.name === item.tool)?.target
  if (target !== undefined) return { kind: "call", target, base: "head", argument: memory.append(encodeJson(args), []) }
  throw new Error(`unknown instruction: ${item.tool}`)
}

const stopped = (event: Event): boolean => event.kind === "output" && event.finishReason === "stop"

const segment = (history: Line, state: Registers) => {
  const anchor = state.frame ?? state.tag
  const start = history.findIndex(({ address }) => address.equals(anchor))
  if (start < 0) throw new Error("computation anchor is not on its line")
  return history.slice(start + 1)
}

const children = (memory: Memory, history: Line, state: Registers): readonly Child[] => {
  const current = segment(history, state)
  const requests = new Set<string>()
  const open = new Map<string, Child>()
  const selected = new Map<string, string>()
  const settled = new Set<string>()
  for (const { address, event } of current) {
    if (event.kind === "output") requests.add(address.toString())
    if (event.kind === "selection") {
      let cursor: Address | undefined = event.head
      let prior: Child | undefined
      let frameAddress: Address | undefined
      while (cursor !== undefined) {
        const id = selected.get(cursor.toString())
        if (id !== undefined) {
          prior = open.get(id)
          if (prior === undefined) throw new Error("selected child is not open")
          frameAddress = prior.frame
          break
        }
        const held = readEvent(memory, cursor)
        if (held.kind === "frame") {
          frameAddress = cursor
          break
        }
        cursor = predecessor(memory, held)
      }
      if (frameAddress === undefined) throw new Error("selection head has no frame")
      const frame = readEvent(memory, frameAddress)
      if (frame.kind !== "frame") throw new Error("selection frame is invalid")
      if (!requests.has(frame.request.toString())) throw new Error("selection frame request is not earlier on the caller segment")
      const call = instructionAt(memory, frame.request, frame.slot)
      if (call.kind !== "call") throw new Error("selection frame slot is not a call")
      const id = instructionId(frame.request, frame.slot)
      if (settled.has(id)) throw new Error("selection follows its result")
      if (prior === undefined) {
        if (!event.head.equals(frameAddress)) throw new Error("first selection does not name its frame")
        if (open.has(id)) throw new Error("selection does not advance its child line")
      } else {
        selected.delete(prior.head.toString())
      }
      open.set(id, Object.freeze({ frame: frameAddress, head: event.head }))
      selected.set(event.head.toString(), id)
    }
    if (event.kind === "result") {
      const id = instructionId(event.request, event.slot)
      const prior = open.get(id)
      if (prior !== undefined) selected.delete(prior.head.toString())
      open.delete(id)
      settled.add(id)
    }
  }
  return Object.freeze([...open.values()])
}

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #observe: ProcessorObserver | undefined

  constructor(memory: Memory, observe?: ProcessorObserver) {
    this.#memory = memory
    this.#observe = observe
  }

  origin(target: Address, argument: Address): Address {
    readContextDescriptor(this.#memory, target)
    const head = appendEvent(this.#memory, { kind: "origin", target, argument })
    this.#observe?.({ kind: "processor.origin", head: head.toString(), target: target.toString(), argument: argument.toString() })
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

  state(head: Address): ProcessorState {
    const history = line(this.#memory, head)
    const current = registers(this.#memory, history)
    const open = children(this.#memory, history, current)
    if (stopped(history.at(-1)!.event) && open.length === 0) return Object.freeze({ history, registers: current, status: "terminal" })
    if (open.length > 0) return Object.freeze({ history, registers: current, status: "waiting", children: open })
    const compiled = compileContext(this.#memory, history, current)
    this.#observe?.({ kind: "processor.context", head: current.head.toString(), messages: compiled.context.messages.length, visibleAddresses: compiled.context.addresses.length })
    return Object.freeze({ history, registers: current, status: "ready", compiled })
  }

  compile(head: Address): Context {
    const history = line(this.#memory, head)
    const state = registers(this.#memory, history)
    const context = compileContext(this.#memory, history, state).context
    this.#observe?.({ kind: "processor.context", head: state.head.toString(), messages: context.messages.length, visibleAddresses: context.addresses.length })
    return context
  }

  terminal(head: Address): boolean {
    const history = line(this.#memory, head)
    return stopped(history.at(-1)!.event) && children(this.#memory, history, registers(this.#memory, history)).length === 0
  }

  step(state: ProcessorState, generation: Generation): Address {
    if (state.status !== "ready") throw new Error(`processor state is ${state.status}`)
    try {
      return this.#step(state, generation)
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", transition: "step", head: state.registers.head.toString(), reason: reason(error) })
      throw error
    }
  }

  #step(state: Extract<ProcessorState, { status: "ready" }>, generation: Generation): Address {
    const { history, registers: before, compiled } = state
    this.#observe?.({ kind: "processor.step.begin", head: before.head.toString(), base: before.base.toString(), tag: before.tag.toString(), ...(before.frame === undefined ? {} : { frame: before.frame.toString() }) })
    const items: OutputItem[] = generation.items.map((item) => {
      if (item.kind === "text") return item
      if (item.kind === "data") {
        return { kind: "data", address: this.#memory.append(item.data, []), mediaType: mediaType(item.mediaType) }
      }
      if (item.kind === "reference") return { kind: "reference", address: visibleAddress(compiled.context, item.address, "reference.address") }
      return instruction(this.#memory, item, compiled)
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
        readContextDescriptor(this.#memory, item.target)
        if (item.base instanceof Address && !history.some(({ address }) => address.equals(item.base as Address))) throw new Error(`call base is not on the selected line: ${item.base}`)
        const frame = appendEvent(this.#memory, { kind: "frame", request: output, slot })
        head = appendEvent(this.#memory, { kind: "selection", predecessor: head, head: frame })
        this.#observe?.({ kind: "processor.fork", request: output.toString(), slot, target: item.target.toString(), base: item.base instanceof Address ? item.base.toString() : item.base, frame: frame.toString(), selection: head.toString() })
      }
      slot += 1
    }
    this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: head.toString() })
    return head
  }

  select(caller: Address, child: Address): Address {
    try {
      const callerLine = line(this.#memory, caller)
      const open = children(this.#memory, callerLine, registers(this.#memory, callerLine))
      const childLine = line(this.#memory, child)
      const state = registers(this.#memory, childLine)
      if (state.frame === undefined) throw new Error("selected head has no frame")
      const standing = open.find(({ frame }) => frame.equals(state.frame as Address))
      if (standing === undefined) throw new Error("selected frame is not open on the caller line")
      if (standing.head.equals(child)) return caller
      if (!childLine.some(({ address }) => address.equals(standing.head))) throw new Error("selected head does not advance its child line")
      const selection = appendEvent(this.#memory, { kind: "selection", predecessor: caller, head: child })
      this.#observe?.({ kind: "processor.select", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), selection: selection.toString() })
      return selection
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", transition: "select", head: caller.toString(), reason: reason(error) })
      throw error
    }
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
    if (!stopped(childLine.at(-1)!.event) || children(this.#memory, childLine, state).length > 0) throw new Error("returned head is not terminal")
    const frame = readEvent(this.#memory, state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const callerLine = line(this.#memory, caller)
    const callerRegisters = registers(this.#memory, callerLine)
    const current = segment(callerLine, callerRegisters)
    if (!current.some(({ address }) => address.equals(frame.request))) throw new Error("caller segment does not contain the frame request")
    const selected = children(this.#memory, callerLine, callerRegisters).find(({ frame: held }) => held.equals(state.frame as Address))
    if (selected === undefined) throw new Error("caller does not have the frame open")
    if (!selected.head.equals(child)) throw new Error("caller has not selected the returned head")
    if (current.some(({ event }) => event.kind === "result" && event.request.equals(frame.request) && event.slot === frame.slot)) throw new Error("call already has a result")
    const result = appendEvent(this.#memory, { kind: "result", predecessor: caller, request: frame.request, slot: frame.slot, value: child })
    this.#observe?.({ kind: "processor.join", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), result: result.toString() })
    return result
  }
}
