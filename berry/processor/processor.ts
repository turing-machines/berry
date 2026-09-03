import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeCode } from "./code.ts"
import type { Context, Head, Model, ModelItem, Tool, WorldRequest } from "./port.ts"
import { Projector, blockText } from "./projector.ts"
import { appendEvent, readEvent, type Content, type Operation, type OutputItem } from "./record.ts"
import { line, registers, type Registers } from "./registers.ts"
import { encode, isRecord, type Value } from "./value.ts"

export type Cycle = Readonly<{
  head: Address
  frames: readonly Address[]
  requests: readonly WorldRequest[]
  halted: boolean
}>

const exactKeys = (value: Readonly<Record<string, Value>>, required: readonly string[], optional: readonly string[] = []): void => {
  const admitted = new Set([...required, ...optional])
  for (const name of required) if (value[name] === undefined) throw new Error(`missing argument: ${name}`)
  for (const name of Object.keys(value)) if (!admitted.has(name)) throw new Error(`unknown argument: ${name}`)
}

const record = (value: Value, name: string): Readonly<Record<string, Value>> => {
  if (!isRecord(value)) throw new Error(`${name} arguments are not a record`)
  return value
}

const visibleAddress = (context: Context, value: Value | undefined, name: string): Address => {
  const address = Address.of(value)
  if (address === undefined) throw new Error(`${name} is not an address`)
  if (!context.addresses.has(address.toString())) throw new Error(`${name} is not visible: ${address}`)
  return address
}

const referenced = (context: Context, value: Value): readonly Address[] => {
  const values: Address[] = []
  const visit = (held: Value): void => {
    if (typeof held === "string") {
      const address = Address.of(held)
      if (address !== undefined) {
        if (!context.addresses.has(held)) throw new Error(`world argument names an invisible address: ${held}`)
        values.push(address)
      }
      return
    }
    if (Array.isArray(held)) for (const child of held) visit(child)
    else if (isRecord(held)) for (const child of Object.values(held)) visit(child)
  }
  visit(value)
  return Object.freeze([...new Map(values.map((address) => [address.toString(), address])).values()].sort(Address.compare))
}

const operation = (item: Extract<ModelItem, { kind: "call" }>, context: Context, world: ReadonlySet<string>): Operation => {
  const args = record(item.arguments, item.tool)
  if (item.tool === "load") {
    exactKeys(args, ["from"])
    return { kind: "load", from: visibleAddress(context, args["from"], "load.from") }
  }
  if (item.tool === "store") {
    exactKeys(args, ["value"], ["edges"])
    const named = args["edges"] ?? []
    if (!Array.isArray(named)) throw new Error("store.edges is not an array")
    const edges = named.map((held) => visibleAddress(context, held, "store edge"))
    return { kind: "store", value: args["value"] as Value, edges: [...new Map(edges.map((edge) => [edge.toString(), edge])).values()].sort(Address.compare) }
  }
  if (item.tool === "call") {
    exactKeys(args, ["system"], ["base", "argument"])
    const base = args["base"] ?? "head"
    if (base !== "head" && base !== "base" && Address.of(base) === undefined) throw new Error("call.base is neither head, base nor an address")
    return {
      kind: "call",
      system: visibleAddress(context, args["system"], "call.system"),
      base: base === "head" || base === "base" ? base : visibleAddress(context, base, "call.base"),
      ...(args["argument"] === undefined ? {} : { argument: args["argument"] }),
    }
  }
  if (!world.has(item.tool)) throw new Error(`unknown tool: ${item.tool}`)
  return { kind: "world", tool: item.tool, arguments: item.arguments, references: referenced(context, item.arguments) }
}

const isOperation = (item: OutputItem): item is Operation => item.kind === "load" || item.kind === "store" || item.kind === "call" || item.kind === "world"
const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])
const answered = (memory: Memory, head: Address, request: Address, slot: number): boolean => line(memory, head).events.some((event) => event.kind === "result" && event.request?.equals(request) === true && event.slot === slot)

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #model: Model
  readonly #head: Head
  readonly #projector: Projector
  readonly #world: readonly Tool[]

  constructor(memory: Memory, model: Model, head: Head, world: readonly Tool[] = []) {
    const names = new Set<string>()
    for (const tool of world) {
      if (tool.name === "" || names.has(tool.name) || tool.name === "load" || tool.name === "store" || tool.name === "call") throw new Error(`invalid world tool name: ${tool.name}`)
      names.add(tool.name)
    }
    this.#memory = memory
    this.#model = model
    this.#head = head
    this.#projector = new Projector(memory)
    this.#world = Object.freeze([...world])
  }

  boot(system: Address, argument?: Value): Registers {
    if (this.#head.read() !== undefined) throw new Error("processor already has a head")
    const block = this.#memory.get(system)
    if (block === undefined) throw new Error(`system does not stand: ${system}`)
    decodeCode(block)
    const origin = appendEvent(this.#memory, { kind: "origin" })
    const tag = appendEvent(this.#memory, { kind: "boot", lead: origin, system, ...(argument === undefined ? {} : { argument }) })
    this.#head.write(tag)
    return registers(this.#memory, tag)
  }

  get registers(): Registers {
    const head = this.#head.read()
    if (head === undefined) throw new Error("processor has no head")
    return registers(this.#memory, head)
  }

  context(): Context {
    return this.#projector.compile(this.registers.head, this.#world)
  }

  input(content: Content): Address {
    const address = appendEvent(this.#memory, { kind: "input", lead: this.registers.head, content })
    this.#head.write(address)
    return address
  }

  async cycle(signal?: AbortSignal): Promise<Cycle> {
    const result = await this.cycleAt(this.registers.head, signal)
    this.#head.write(result.head)
    return result
  }

  /** Advance any standing computation line. Selecting its returned head is the scheduler's act. */
  async cycleAt(headAt: Address, signal?: AbortSignal): Promise<Cycle> {
    const before = registers(this.#memory, headAt)
    if (this.#halted(before)) return { head: before.head, frames: [], requests: [], halted: true }
    const context = this.#projector.compile(before.head, this.#world)
    const response = await this.#model.respond(context, signal)
    const world = new Set(this.#world.map((tool) => tool.name))
    const items: OutputItem[] = response.items.map((item) => item.kind === "text" ? { kind: "text", text: item.text } : operation(item, context, world))
    if (response.status !== "completed" && items.some(isOperation)) throw new Error("a terminal model response contains operations")
    const output = appendEvent(this.#memory, { kind: "output", lead: before.head, status: response.status, items })
    let head = output
    const frames: Address[] = []
    const requests: WorldRequest[] = []
    let slot = 0
    for (const item of items) {
      if (!isOperation(item)) continue
      if (item.kind === "load") {
        const block = this.#memory.get(item.from)
        if (block === undefined) throw new Error(`load source does not stand: ${item.from}`)
        head = appendEvent(this.#memory, { kind: "result", lead: head, request: output, slot, content: [{ kind: "text", text: blockText(block) }, { kind: "reference", address: item.from }, ...block.edges.map((address) => ({ kind: "reference" as const, address }))] })
      } else if (item.kind === "store") {
        const stored = this.#memory.append(encode(item.value), item.edges)
        head = appendEvent(this.#memory, { kind: "result", lead: head, request: output, slot, content: [{ kind: "reference", address: stored }] })
      } else if (item.kind === "call") {
        const target = this.#memory.get(item.system)
        if (target === undefined) throw new Error(`call system does not stand: ${item.system}`)
        decodeCode(target)
        if (item.base instanceof Address && !line(this.#memory, before.head).addresses.some((address) => address.equals(item.base as Address))) throw new Error(`call base is not on the selected line: ${item.base}`)
        const selectedBase = item.base === "head" ? "head" : item.base === "base" ? before.base : item.base
        const frame = appendEvent(this.#memory, { kind: "frame", lead: before.head, request: output, slot, system: item.system, base: selectedBase, ...(item.argument === undefined ? {} : { argument: item.argument }) })
        frames.push(frame)
        head = appendEvent(this.#memory, { kind: "receipt", lead: head, frame })
      } else requests.push({ output, slot, tool: item.tool, arguments: item.arguments, references: item.references })
      slot += 1
    }
    const state = registers(this.#memory, head)
    return Object.freeze({ head, frames: Object.freeze(frames), requests: Object.freeze(requests), halted: this.#halted(state) })
  }

  land(head: Address, request: WorldRequest, content: Content): Address {
    const output = readEvent(this.#memory, request.output)
    if (output.kind !== "output") throw new Error("world request does not name an output")
    const operationAt = output.items.filter(isOperation)[request.slot]
    if (operationAt?.kind !== "world" || operationAt.tool !== request.tool || !sameBytes(encode(operationAt.arguments), encode(request.arguments)) || !Address.same(operationAt.references, request.references)) throw new Error("world result does not match its request")
    if (!line(this.#memory, head).addresses.some((address) => address.equals(request.output))) throw new Error("world request is not on the selected line")
    if (answered(this.#memory, head, request.output, request.slot)) throw new Error("world request already has a result")
    return appendEvent(this.#memory, { kind: "result", lead: head, request: request.output, slot: request.slot, content })
  }

  returned(caller: Address, child: Address): Address {
    const state = registers(this.#memory, child)
    if (state.frame === undefined) throw new Error("returned head has no frame")
    if (!this.#halted(state)) throw new Error("returned head is not terminal")
    const terminal = readEvent(this.#memory, child)
    if (terminal.kind !== "output") throw new Error("terminal head is not an output")
    const frame = readEvent(this.#memory, state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const callerLine = line(this.#memory, caller)
    if (!callerLine.addresses.some((address) => address.equals(frame.request))) throw new Error("caller does not contain the frame request")
    if (!callerLine.events.some((event) => event.kind === "receipt" && event.frame.equals(state.frame as Address))) throw new Error("caller does not contain the frame receipt")
    if (answered(this.#memory, caller, frame.request, frame.slot)) throw new Error("call already has a result")
    const content = terminal.items.filter((item): item is Content[number] => !isOperation(item))
    return appendEvent(this.#memory, { kind: "result", lead: caller, request: frame.request, slot: frame.slot, content: [...content, { kind: "reference", address: child }] })
  }

  #halted(state: Registers): boolean {
    const event = readEvent(this.#memory, state.head)
    return event.kind === "output" && event.status !== "completed" || event.kind === "output" && !event.items.some(isOperation)
  }
}
