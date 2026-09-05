import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, Generation, GenerationItem } from "./model.ts"
import { compile as compileContext, type Compiled } from "./compile.ts"
import { appendContent, appendEvent, isInvocation, readEvent, requestId, type Content, type Event, type Invocation, type OutputItem } from "./record.ts"
import { line, predecessor, registers, type Line, type Registers } from "./registers.ts"
import { jsonObject } from "./json.ts"
import { mediaType } from "./media.ts"
import { readContextDescriptor } from "./context-descriptor.ts"
import { decodeInvocation, decodeReturn, invocationDefinition, materialize, returnDefinition, ToolSet, type Tool, type ToolInvocation } from "./invocation.ts"
import { processorTools } from "./tools.ts"

export type ProcessorTrace =
  | Readonly<{ kind: "processor.origin"; head: string; target: string; argument: string }>
  | Readonly<{ kind: "processor.input"; before: string; after: string }>
  | Readonly<{ kind: "processor.step.begin"; head: string; base: string; tag: string; frame?: string }>
  | Readonly<{ kind: "processor.context"; head: string; messages: number; visibleAddresses: number }>
  | Readonly<{ kind: "processor.output"; address: string; kinds: readonly string[]; invocations: readonly Readonly<{ tool: string; argument: string; name: string }>[] }>
  | Readonly<{ kind: "processor.return"; address: string; value: string; explicit: boolean }>
  | Readonly<{ kind: "processor.rejection"; before: string; after: string; reason: string }>
  | Readonly<{ kind: "processor.result"; request: string; slot: number; tool: string; name: string; value: string }>
  | Readonly<{ kind: "processor.fork"; request: string; slot: number; target: string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.select"; caller: string; child: string; frame: string; selection: string }>
  | Readonly<{ kind: "processor.step.end"; before: string; after: string }>
  | Readonly<{ kind: "processor.join"; caller: string; child: string; frame: string; result: string }>
  | Readonly<{ kind: "processor.fault"; transition: "step" | "select" | "result" | "join"; head: string; reason: string }>

export type ProcessorObserver = (event: ProcessorTrace) => void

export type ProcessorOptions = Readonly<{
  resultBytes: number
  tools?: readonly Tool[]
  observe?: ProcessorObserver
}>

export type InputContent = readonly (
  | Content[number]
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }>
)[]

type StandingState = Readonly<{ history: Line; registers: Registers }>

export type ProcessorStatus = "terminal" | "waiting" | "ready"

export type ProcessorState = StandingState & (
  | Readonly<{ status: "terminal" }>
  | Readonly<{ status: "waiting"; children: readonly Child[]; tools: readonly PendingTool[] }>
  | Readonly<{ status: "ready"; compiled: Compiled }>
)

export type ExecutionTrace = Readonly<{ registers: Registers; events: Line }>

export type Child = ToolInvocation & Readonly<{ frame: Address; head: Address }>
export type PendingTool = ToolInvocation & Readonly<{ execute: Tool["execute"] }>

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

const invocation = (memory: Memory, tools: ToolSet, item: Extract<GenerationItem, { kind: "call" }>, compiled: Compiled): Invocation => {
  const context = compiled.context
  const args = jsonObject(item.arguments, `${item.tool} arguments`)
  if (item.tool === invocationDefinition.name) return decodeInvocation(memory, context, tools, args)
  const target = compiled.contexts.find((binding) => binding.definition.name === item.tool)?.address
  if (target !== undefined) return { kind: "invoke", tool: target, argument: materialize(memory, context, args, `${item.tool} arguments`) }
  const binding = tools.named(item.tool)
  if (binding !== undefined) return { kind: "invoke", tool: binding.address, argument: materialize(memory, context, args, `${item.tool} arguments`) }
  throw new Error(`unknown tool: ${item.tool}`)
}

const stopped = (event: Event): boolean => event.kind === "return"

const segment = (history: Line, state: Registers) => {
  const anchor = state.frame ?? state.tag
  const start = history.findIndex(({ address }) => address.equals(anchor))
  if (start < 0) throw new Error("computation anchor is not on its line")
  return history.slice(start + 1)
}

const pending = (memory: Memory, history: Line, state: Registers, tools: ToolSet): Readonly<{ children: readonly Child[]; tools: readonly PendingTool[] }> => {
  const unresolved = new Map<string, ToolInvocation>()
  const open = new Map<string, Child>()
  const selected = new Map<string, string>()
  for (const { address, event } of segment(history, state)) {
    if (event.kind === "output") {
      event.items.filter(isInvocation).forEach((held, slot) => {
        const id = requestId(address, slot)
        unresolved.set(id, Object.freeze({ request: address, slot, tool: held.tool, argument: held.argument }))
      })
    }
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
      const id = requestId(frame.request, frame.slot)
      const invocation = unresolved.get(id)
      if (invocation === undefined) throw new Error("selection does not belong to an unresolved invocation on the caller segment")
      if (prior === undefined) {
        if (!event.head.equals(frameAddress)) throw new Error("first selection does not name its frame")
        if (open.has(id)) throw new Error("selection does not advance its child line")
      } else {
        if (event.head.equals(prior.head)) throw new Error("selection does not advance its child line")
        selected.delete(prior.head.toString())
      }
      open.set(id, Object.freeze({ ...invocation, frame: frameAddress, head: event.head }))
      selected.set(event.head.toString(), id)
    }
    if (event.kind === "result") {
      const id = requestId(event.request, event.slot)
      if (!unresolved.delete(id)) throw new Error("result does not belong to an unresolved invocation on the caller segment")
      const prior = open.get(id)
      if (prior !== undefined) selected.delete(prior.head.toString())
      open.delete(id)
    }
  }
  const pendingTools: PendingTool[] = []
  for (const [id, invocation] of unresolved) {
    const binding = tools.addressed(invocation.tool)
    const child = open.get(id)
    if (binding === undefined) {
      if (child === undefined) throw new Error(`unresolved invocation ${id} has neither a connected handler nor a selected context frame`)
      readContextDescriptor(memory, invocation.tool)
    } else {
      if (child !== undefined) throw new Error(`unresolved invocation ${id} has both a connected handler and a selected context frame`)
      pendingTools.push(Object.freeze({ ...invocation, execute: binding.execute }))
    }
  }
  return Object.freeze({ children: Object.freeze([...open.values()]), tools: Object.freeze(pendingTools) })
}

const execution = (memory: Memory, head: Address, tools: ToolSet) => {
  const history = line(memory, head)
  const current = registers(memory, history)
  const unresolved = pending(memory, history, current, tools)
  const status: ProcessorStatus = stopped(history.at(-1)!.event) && unresolved.children.length === 0 && unresolved.tools.length === 0
    ? "terminal"
    : unresolved.children.length > 0 || unresolved.tools.length > 0
      ? "waiting"
      : "ready"
  return { history, current, unresolved, status }
}

const invocationName = (memory: Memory, tools: ToolSet, held: Pick<Invocation, "tool">): string => tools.addressed(held.tool)?.definition.name ?? readContextDescriptor(memory, held.tool).name

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #tools: ToolSet
  readonly #resultBytes: number
  readonly #observe: ProcessorObserver | undefined

  constructor(memory: Memory, options: ProcessorOptions) {
    if (!Number.isSafeInteger(options.resultBytes) || options.resultBytes <= 0) throw new Error("resultBytes must be a positive integer")
    this.#memory = memory
    this.#resultBytes = options.resultBytes
    this.#tools = new ToolSet(memory, [...processorTools(options.resultBytes), ...(options.tools ?? [])])
    this.#observe = options.observe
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

  trace(head: Address): ExecutionTrace {
    const root = line(this.#memory, head)
    const seen = new Set<string>()
    const events: Line[number][] = []
    const visit = (history: Line): void => {
      for (const entry of history) {
        if (seen.has(entry.address.toString())) continue
        seen.add(entry.address.toString())
        events.push(entry)
        if (entry.event.kind === "selection") visit(line(this.#memory, entry.event.head))
      }
    }
    visit(root)
    return Object.freeze({ registers: registers(this.#memory, root), events: Object.freeze(events) })
  }

  state(head: Address): ProcessorState {
    const { history, current, unresolved, status } = execution(this.#memory, head, this.#tools)
    if (status === "terminal") return Object.freeze({ history, registers: current, status })
    if (status === "waiting") return Object.freeze({ history, registers: current, status, ...unresolved })
    const compiled = compileContext(this.#memory, history, current, this.#tools, this.#resultBytes)
    this.#observe?.({ kind: "processor.context", head: current.head.toString(), messages: compiled.context.messages.length, visibleAddresses: compiled.context.addresses.length })
    return Object.freeze({ history, registers: current, status: "ready", compiled })
  }

  compile(head: Address): Context {
    const history = line(this.#memory, head)
    const state = registers(this.#memory, history)
    const context = compileContext(this.#memory, history, state, this.#tools, this.#resultBytes).context
    this.#observe?.({ kind: "processor.context", head: state.head.toString(), messages: context.messages.length, visibleAddresses: context.addresses.length })
    return context
  }

  status(head: Address): ProcessorStatus {
    return execution(this.#memory, head, this.#tools).status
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
    let items: OutputItem[]
    let returned: Address | undefined
    try {
      items = generation.items.flatMap((item): OutputItem[] => {
        if (item.kind === "text") return [item]
        if (item.kind === "data") {
          return [{ kind: "data", address: this.#memory.append(item.data, []), mediaType: mediaType(item.mediaType) }]
        }
        if (item.tool === returnDefinition.name) {
          if (returned !== undefined) throw new Error("generation has more than one return")
          returned = decodeReturn(this.#memory, compiled.context, jsonObject(item.arguments, `${item.tool} arguments`))
          return []
        }
        return [invocation(this.#memory, this.#tools, item, compiled)]
      })
      const invocations = items.filter(isInvocation)
      if (returned !== undefined) {
        if (generation.finishReason !== "tool") throw new Error(`return has model finish reason ${generation.finishReason}`)
        if (invocations.length !== 0) throw new Error("return cannot accompany an invocation")
      } else if (generation.finishReason === "tool" && invocations.length === 0) {
        throw new Error("model finish reason tool has no invocation")
      } else if (generation.finishReason !== "tool" && invocations.length !== 0) {
        throw new Error(`model finish reason ${generation.finishReason} has an invocation`)
      }
    } catch (error) {
      const why = reason(error)
      const rejected = appendEvent(this.#memory, { kind: "rejection", predecessor: before.head, reason: why })
      this.#observe?.({ kind: "processor.rejection", before: before.head.toString(), after: rejected.toString(), reason: why })
      this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: rejected.toString() })
      return rejected
    }

    const content = items.filter((item) => !isInvocation(item))
    if (returned !== undefined || generation.finishReason === "stop") {
      const value = returned ?? appendContent(this.#memory, content)
      const completed = appendEvent(this.#memory, { kind: "return", predecessor: before.head, content, value })
      this.#observe?.({ kind: "processor.return", address: completed.toString(), value: value.toString(), explicit: returned !== undefined })
      this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: completed.toString() })
      return completed
    }

    const output = appendEvent(this.#memory, { kind: "output", predecessor: before.head, items })
    this.#observe?.({
      kind: "processor.output",
      address: output.toString(),
      kinds: items.map((item) => item.kind),
      invocations: items.filter(isInvocation).map((held) => ({ tool: held.tool.toString(), argument: held.argument.toString(), name: invocationName(this.#memory, this.#tools, held) })),
    })
    let head = output
    items.filter(isInvocation).forEach((item, slot) => {
      if (this.#tools.addressed(item.tool) !== undefined) return
      const frame = appendEvent(this.#memory, { kind: "frame", request: output, slot })
      head = appendEvent(this.#memory, { kind: "selection", predecessor: head, head: frame })
      this.#observe?.({ kind: "processor.fork", request: output.toString(), slot, target: item.tool.toString(), frame: frame.toString(), selection: head.toString() })
    })
    this.#observe?.({ kind: "processor.step.end", before: before.head.toString(), after: head.toString() })
    return head
  }

  result(caller: Address, request: Address, slot: number, value: Address): Address {
    try {
      return this.#result(caller, request, slot, value)
    } catch (error) {
      this.#observe?.({ kind: "processor.fault", transition: "result", head: caller.toString(), reason: reason(error) })
      throw error
    }
  }

  #result(caller: Address, request: Address, slot: number, value: Address): Address {
    const history = line(this.#memory, caller)
    const state = registers(this.#memory, history)
    const waiting = pending(this.#memory, history, state, this.#tools)
    const invocation = [...waiting.children, ...waiting.tools].find((held) => held.request.equals(request) && held.slot === slot)
    if (invocation === undefined) throw new Error("invocation is not pending on the caller line")
    if (this.#memory.get(value) === undefined) throw new Error(`result value does not stand: ${value}`)
    const result = appendEvent(this.#memory, { kind: "result", predecessor: caller, request, slot, value })
    this.#observe?.({ kind: "processor.result", request: request.toString(), slot, tool: invocation.tool.toString(), name: invocationName(this.#memory, this.#tools, invocation), value: value.toString() })
    return result
  }

  select(caller: Address, child: Address): Address {
    try {
      const callerLine = line(this.#memory, caller)
      const open = pending(this.#memory, callerLine, registers(this.#memory, callerLine), this.#tools).children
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
    const childExecution = execution(this.#memory, child, this.#tools)
    const state = childExecution.current
    if (state.frame === undefined) throw new Error("returned head has no frame")
    if (childExecution.status !== "terminal") throw new Error("returned head is not terminal")
    const frame = readEvent(this.#memory, state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const callerLine = line(this.#memory, caller)
    const callerRegisters = registers(this.#memory, callerLine)
    const selected = pending(this.#memory, callerLine, callerRegisters, this.#tools).children.find(({ frame: held }) => held.equals(state.frame as Address))
    if (selected === undefined) throw new Error("caller does not have the frame open")
    if (!selected.head.equals(child)) throw new Error("caller has not selected the returned head")
    const terminal = childExecution.history.at(-1)?.event
    if (terminal?.kind !== "return") throw new Error("terminal child has no return")
    const result = this.#result(caller, frame.request, frame.slot, terminal.value)
    this.#observe?.({ kind: "processor.join", caller: caller.toString(), child: child.toString(), frame: state.frame.toString(), result: result.toString() })
    return result
  }
}
