import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeBytes } from "./bytes.ts"
import { decodeCode } from "./code.ts"
import type { Context, Model, ModelItem } from "./port.ts"
import { compileContext } from "./projector.ts"
import { appendEvent, isOperation, readEvent, type Content, type Operation, type OutputItem } from "./record.ts"
import { line, registers, type Registers } from "./registers.ts"
import { isRecord, type Value } from "./value.ts"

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
    return { kind: "store", data: args["data"], edges: [...new Map(edges.map((edge) => [edge.toString(), edge])).values()].sort(Address.compare) }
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

const answered = (memory: Memory, head: Address, request: Address, slot: number): boolean => line(memory, head).events.some((event) => event.kind === "result" && event.request.equals(request) && event.slot === slot)

/** The deterministic control unit over Memory. Model is its replaceable execution unit. */
export class Processor {
  readonly #memory: Memory
  readonly #model: Model

  constructor(memory: Memory, model: Model) {
    this.#memory = memory
    this.#model = model
  }

  boot(system: Address, argument?: Value): Address {
    const block = this.#memory.get(system)
    if (block === undefined) throw new Error(`system does not stand: ${system}`)
    decodeCode(block)
    return appendEvent(this.#memory, { kind: "boot", system, ...(argument === undefined ? {} : { argument }) })
  }

  input(head: Address, content: Content): Address {
    registers(this.#memory, head)
    return appendEvent(this.#memory, { kind: "input", predecessor: head, content })
  }

  async cycle(headAt: Address, signal?: AbortSignal): Promise<Address> {
    const before = registers(this.#memory, headAt)
    if (this.#halted(before)) return before.head
    const context = compileContext(this.#memory, before.head)
    const response = await this.#model.respond(context, signal)
    const items: OutputItem[] = response.map((item) => item.kind === "text" ? { kind: "text", text: item.text } : operation(item, context))
    const output = appendEvent(this.#memory, { kind: "output", predecessor: before.head, items })
    let head = output
    let slot = 0
    for (const item of items) {
      if (!isOperation(item)) continue
      if (item.kind === "load") {
        const block = this.#memory.get(item.from)
        if (block === undefined) throw new Error(`load source does not stand: ${item.from}`)
        head = appendEvent(this.#memory, { kind: "result", predecessor: head, request: output, slot, value: item.from })
      } else if (item.kind === "store") {
        const stored = this.#memory.append(decodeBytes(item.data), item.edges)
        head = appendEvent(this.#memory, { kind: "result", predecessor: head, request: output, slot, value: stored })
      } else if (item.kind === "call") {
        const target = this.#memory.get(item.system)
        if (target === undefined) throw new Error(`call system does not stand: ${item.system}`)
        decodeCode(target)
        if (item.base instanceof Address && !line(this.#memory, before.head).addresses.some((address) => address.equals(item.base as Address))) throw new Error(`call base is not on the selected line: ${item.base}`)
        const frame = appendEvent(this.#memory, { kind: "frame", request: output, slot })
        head = appendEvent(this.#memory, { kind: "receipt", predecessor: head, frame })
      }
      slot += 1
    }
    return head
  }

  returned(caller: Address, child: Address): Address {
    const state = registers(this.#memory, child)
    if (state.frame === undefined) throw new Error("returned head has no frame")
    if (!this.#halted(state)) throw new Error("returned head is not terminal")
    const frame = readEvent(this.#memory, state.frame)
    if (frame.kind !== "frame") throw new Error("frame register does not name a frame")
    const callerLine = line(this.#memory, caller)
    if (!callerLine.addresses.some((address) => address.equals(frame.request))) throw new Error("caller does not contain the frame request")
    if (!callerLine.events.some((event) => event.kind === "receipt" && event.frame.equals(state.frame as Address))) throw new Error("caller does not contain the frame receipt")
    if (answered(this.#memory, caller, frame.request, frame.slot)) throw new Error("call already has a result")
    return appendEvent(this.#memory, { kind: "result", predecessor: caller, request: frame.request, slot: frame.slot, value: child })
  }

  #halted(state: Registers): boolean {
    const event = readEvent(this.#memory, state.head)
    return event.kind === "output" && !event.items.some(isOperation)
  }
}
