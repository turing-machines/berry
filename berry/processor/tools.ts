import { Address } from "../memory/address.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation, type Window } from "./invocation.ts"
import { REFERENCE_PATTERN, reference } from "./references.ts"

export const LOAD_NAME = "load"

class Load implements Tool {
  readonly definition: ToolDefinition
  readonly #maxBytes: number

  constructor(maxBytes: number) {
    this.#maxBytes = maxBytes
    this.definition = {
      name: LOAD_NAME,
      description: `Read one Block selected by a visible sha256: reference: at most ${maxBytes} bytes from offset (default 0). The result is always the whole source Block: its address names the entire value however much is shown, and a shown window states the next offset.`,
      parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: REFERENCE_PATTERN }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1, maximum: maxBytes } } },
    }
  }

  /** The byte window a load asked for; absent when the whole value was requested. */
  window(args: Json | undefined, resultBytes: number): Window | undefined {
    if (!isJsonObject(args)) return undefined
    const offset = args["offset"]
    const length = args["length"]
    if (offset === undefined && length === undefined) return undefined
    return { kind: "bytes", offset: typeof offset === "number" ? offset : 0, length: typeof length === "number" ? length : resultBytes }
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, "load")
    exactArguments(args, ["from"], ["offset", "length"])
    const sourceAddress = argumentEdge(memory, invocation.argument, args["from"], "load.from")
    const offset = (args["offset"] ?? 0) as number
    const length = (args["length"] ?? this.#maxBytes) as number
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("load.offset must be a non-negative integer")
    if (!Number.isSafeInteger(length) || length <= 0 || length > this.#maxBytes) throw new Error(`load.length must be an integer from 1 through ${this.#maxBytes}`)
    const source = memory.get(sourceAddress)
    if (source === undefined) throw new Error("load source does not stand")
    const data = source.data()
    if (offset > data.length) throw new Error(`load.offset ${offset} exceeds the source size of ${data.length} bytes (${reference(sourceAddress)}); offset at most ${data.length}: the whole value is load {"from":"${reference(sourceAddress)}"}, and a window is an offset and length inside it`)
    return Promise.resolve(sourceAddress)
  }
}

class Store implements Tool {
  readonly definition: ToolDefinition = {
    name: "store",
    description: "Store a JSON value. An exact visible sha256:<Address> selects an existing Block. Complete visible sha256 references inside text, objects and arrays derive edges, just as in final speech. Arrays preserve order and repetitions; object fields preserve roles. Standalone malformed references are errors. The result shows the stored content and its derived Address.",
    parameters: { type: "object", required: ["value"], additionalProperties: false, properties: { value: {} } },
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, "store")
    exactArguments(args, ["value"])
    return Promise.resolve(appendValue(memory, args.value!, "store.value", (reference, path) => { argumentEdge(memory, invocation.argument, reference, path) }))
  }
}

export const processorTools = (resultBytes: number): readonly Tool[] => Object.freeze([new Load(resultBytes), new Store()])
