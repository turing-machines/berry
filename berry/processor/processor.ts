import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, FinishReason, Generation, GenerationItem } from "./model.ts"
import { compile as compileContext, type Compiled } from "./compile.ts"
import { appendEvent, invocationAt, isInvocation, readEvent, requestId, type Content, type Event, type Invocation, type OutputItem } from "./record.ts"
import { line, predecessor, registers, type Line, type Registers } from "./registers.ts"
import { encodeJson, isJsonObject, type Json } from "./json.ts"
import { mediaType } from "./media.ts"
import { readContextDescriptor } from "./context-descriptor.ts"
import { exactArguments, ToolSet, type Tool, type ToolInvocation } from "./tool.ts"
import { processorTools } from "./tools.ts"

export type ProcessorTrace =
  | Readonly<{ kind: "processor.origin"; head: string; target: string; argument: string }>
  | Readonly<{ kind: "processor.input"; before: string; after: string }>
  | Readonly<{ kind: "processor.step.begin"; head: string; base: string; tag: string; frame?: string }>
  | Readonly<{ kind: "processor.context"; head: string; messages: number; visibleAddresses: number }>
  | Readonly<{ kind: "processor.output"; address: string; kinds: readonly string[]; invocations: readonly Readonly<{ tool: string; argument: string; name: string }>[]; finishReason: FinishReason }>
  | Readonly<{ kind: "processor.result"; request: string; slot: number; tool: string; name: string; value: string }>
  | Readonly<{ kind: "processor.fork"; request: string; slot: number; target: string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.select"; caller: string; child: string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.step.end"; before: string; after: string }>
  | Readonly<{ kind: "processor.join"; caller: string; child: string; frame: string; result: string }>
  | Readonly<{ kind: "processor.fault"; transition: "step" | "select" | "resolve" | "join"; head: string; reason: string }>

export type ProcessorObserver = (event: ProcessorTrace) => void

export type InputContent = readonly (
  | Content[number]
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }>
)[]

type StandingState = Readonly<{ history: Line; registers: Registers }>

export type ProcessorState = StandingState & (
  | Readonly<{ status: "terminal" }>
  | Readonly<{ status: "waiting"; children: readonly Child[]; tools: readonly PendingTool[] }>
  | Readonly<{ status: "ready"; compiled: Compiled }>
)

export type Child = Readonly<{ frame: Address; head: Address }>
export type PendingTool = ToolInvocation & Readonly<{ handler: Tool }>

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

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

const invocation = (memory: Memory, tools: ToolSet, item: Extract<GenerationItem, { kind: "call" }>, compiled: Compiled): Invocation => {
  const context = compiled.context
  const args = jsonObject(item.arguments, item.tool)
  if (item.tool === "call") {
    exactArguments(args, ["target", "argument"])
    return { kind: "invoke", tool: visibleAddress(context, args["target"], "call.target"), argument: visibleAddress(context, args["argument"], "call.argument") }
  }
  const target = compiled.contexts.find((binding) => binding.definition.name === item.tool)?.target
  if (target !== undefined) return { kind: "invoke", tool: target, argument: memory.append(encodeJson(args), []) }
  const binding = tools.named(item.tool)
  if (binding !== undefined) return { kind: "invoke", tool: binding.address, argument: binding.tool.encode(memory, context, args) }
  throw new Error(`unknown tool: ${item.tool}`)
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
      invocationAt(memory, frame.request, frame.slot)
      const id = requestId(frame.request, frame.slot)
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
      const id = requestId(event.request, event.slot)
      const prior = open.get(id)
      if (prior !== undefined) selected.delete(prior.head.toString())
      open.delete(id)
      settled.add(id)
    }
  }
  return Object.freeze([...open.values()])
}

const pendingTools = (history: Line, state: Registers, tools: ToolSet): readonly PendingTool[] => {
  const pending = new Map<string, PendingTool>()
  for (const { address, event } of segment(history, state)) {
    if (event.kind === "output") {
      event.items.filter(isInvocation).forEach((held, slot) => {
        const binding = tools.addressed(held.tool)
        if (binding === undefined) return
        const id = requestId(address, slot)
        pending.set(id, Object.freeze({ request: address, slot, tool: held.tool, argument: held.argument, handler: binding.tool }))
      })
    }
    if (event.kind === "result") pending.delete(requestId(event.request, event.slot))
  }
  return Object.freeze([...pending.values()])
}

const invocationName = (memory: Memory, tools: ToolSet, held: Invocation): string => tools.addressed(held.tool)?.tool.definition.name ?? readContextDescriptor(memory, held.tool).name

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #tools: ToolSet
  readonly #observe: ProcessorObserver | undefined

  constructor(memory: Memory, tools?: readonly Tool[], observe?: ProcessorObserver) {
    this.#memory = memory
    this.#tools = new ToolSet(memory, [...processorTools(), ...(tools ?? [])])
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
    const tools = pendingTools(history, current, this.#tools)
    if (stopped(history.at(-1)!.event) && open.length === 0 && tools.length === 0) return Object.freeze({ history, registers: current, status: "terminal" })
    if (open.length > 0 || tools.length > 0) return Object.freeze({ history, registers: current, status: "waiting", children: open, tools })
    const compiled = compileContext(this.#memory, history, current, this.#tools)
    this.#observe?.({ kind: "processor.context", head: current.head.toString(), messages: compiled.context.messages.length, visibleAddresses: compiled.context.addresses.length })
    return Object.freeze({ history, registers: current, status: "ready", compiled })
  }

  compile(head: Address): Context {
    const history = line(this.#memory, head)
    const state = registers(this.#memory, history)
    const context = compileContext(this.#memory, history, state, this.#tools).context
    this.#observe?.({ kind: "processor.context", head: state.head.toString(), messages: context.messages.length, visibleAddresses: context.addresses.length })
    return context
  }

  terminal(head: Address): boolean {
    const history = line(this.#memory, head)
    const state = registers(this.#memory, history)
    return stopped(history.at(-1)!.event) && children(this.#memory, history, state).length === 0 && pendingTools(history, state, this.#tools).length === 0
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
    const { registers: before, compiled } = state
    this.#observe?.({ kind: "processor.step.begin", head: before.head.toString(), base: before.base.toString(), tag: before.tag.toString(), ...(before.frame === undefined ? {} : { frame: before.frame.toString() }) })
    const items: OutputItem[] = generation.items.map((item) => {
      if (item.kind === "text") return item
      if (item.kind === "data") {
        return { kind: "data", address: this.#memory.append(item.data, []), mediaType: mediaType(item.mediaType) }
      }
      if (item.kind === "reference") return { kind: "reference", address: visibleAddress(compiled.context, item.address, "reference.address") }
      return invocation(this.#memory, this.#tools, item, compiled)
    })
    const output = appendEvent(this.#memory, { kind: "output", predecessor: before.head, items, finishReason: generation.finishReason })
    this.#observe?.({
      kind: "processor.output",
      address: output.toString(),
      kinds: items.map((item) => item.kind),
      invocations: items.filter(isInvocation).map((held) => ({ tool: held.tool.toString(), argument: held.argument.toString(), name: invocationName(this.#memory, this.#tools, held) })),
      finishReason: generation.finishReason,
    })
    let head = output
    items.filter(isInvocation).forEach((item, slot) => {
      if (this.#tools.addressed(item.tool) !== undefined) return
      readContextDescriptor(this.#memory, item.tool)
      const frame = appendEvent(this.#memory, { kind: "frame", request: output, slot })
      head = appendEvent(this.#memory, { kind: "selection", predecessor: head, head: frame })
      this.#observe?.({ kind: "processor.fork", request: output.toString(), slot, target: item.tool.toString(), frame: frame.toString(), selection: head.toString() })
    })
    this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: head.toString() })
    return head
  }

  resolve(caller: Address, request: Address, slot: number, value: Address): Address {
    try {
      const history = line(this.#memory, caller)
      const state = registers(this.#memory, history)
      const pending = pendingTools(history, state, this.#tools).find((held) => held.request.equals(request) && held.slot === slot)
      if (pending === undefined) throw new Error("tool invocation is not pending on the caller line")
      if (this.#memory.get(value) === undefined) throw new Error(`tool result does not stand: ${value}`)
      const result = appendEvent(this.#memory, { kind: "result", predecessor: caller, request, slot, value })
      this.#observe?.({ kind: "processor.result", request: request.toString(), slot, tool: pending.tool.toString(), name: pending.handler.definition.name, value: value.toString() })
      return result
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", transition: "resolve", head: caller.toString(), reason: reason(error) })
      throw error
    }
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
    if (!stopped(childLine.at(-1)!.event) || children(this.#memory, childLine, state).length > 0 || pendingTools(childLine, state, this.#tools).length > 0) throw new Error("returned head is not terminal")
    const frame = readEvent(this.#memory, state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const callerLine = line(this.#memory, caller)
    const callerRegisters = registers(this.#memory, callerLine)
    const current = segment(callerLine, callerRegisters)
    if (!current.some(({ address }) => address.equals(frame.request))) throw new Error("caller segment does not contain the frame request")
    const selected = children(this.#memory, callerLine, callerRegisters).find(({ frame: held }) => held.equals(state.frame as Address))
    if (selected === undefined) throw new Error("caller does not have the frame open")
    if (!selected.head.equals(child)) throw new Error("caller has not selected the returned head")
    if (current.some(({ event }) => event.kind === "result" && event.request.equals(frame.request) && event.slot === frame.slot)) throw new Error("invocation already has a result")
    const result = appendEvent(this.#memory, { kind: "result", predecessor: caller, request: frame.request, slot: frame.slot, value: child })
    this.#observe?.({ kind: "processor.join", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), result: result.toString() })
    return result
  }
}
