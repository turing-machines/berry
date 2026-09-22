import { decodeUtf8 } from "../utils/utf8.ts"
import { Address } from "../memory/address.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation, type ToolSet, type Window } from "./invocation.ts"
import { reference } from "./references.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import { inspectionTools, type InspectionLimits } from "./inspection.ts"
import { toolLabelAt } from "./context-descriptor.ts"

export const LOAD_NAME = "load"

/** The name a call goes by: the binding's, else what the record holds under the address (a descriptor's or a
 * definition block's, when nothing offers the tool any more), else the address, so a trace, a view or an answer
 * never fails on naming. */
export const toolName = (memory: Pick<Memory, "get">, tools: ToolSet, tool: Address): string =>
  tools.addressed(tool)?.definition.name ?? toolLabelAt(memory, tool)
/** The record's own tools, offered to every frame whatever its descriptor names. */
export const PROCESSOR_TOOL_NAMES: ReadonlySet<string> = new Set([LOAD_NAME, "store", "history", "diff", "referrers"])

class Load implements Tool {
  readonly definition: ToolDefinition

  constructor(maxBytes: number) {
    this.definition = {
      name: LOAD_NAME,
      description: `Read one Block selected by a visible sha256: reference. The result is always the whole Block: its address names the entire value however much is shown. Text defaults to lines within ${maxBytes} bytes. start_line/end_line are 1-based and inclusive. For long lines or binary data use start_byte/end_byte, 0-based and end-exclusive; never mix units. Every partial view names an exact continuation. Byte ranges show UTF-8 when valid, hexadecimal otherwise. No computer is required to read the entire Block.`,
      parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: REFERENCE_PATTERN }, start_line: { type: "integer", minimum: 1 }, end_line: { type: "integer", minimum: 1 }, start_byte: { type: "integer", minimum: 0 }, end_byte: { type: "integer", minimum: 1 } } },
    }
  }

  /** The line window a load asked for; absent when the whole value was requested. */
  window(args: Json | undefined): Window | undefined {
    if (!isJsonObject(args)) return undefined
    const from = typeof args["from"] === "string" ? args["from"] : ""
    if (args["start_byte"] !== undefined || args["end_byte"] !== undefined) return { kind: "bytes", start: typeof args["start_byte"] === "number" ? args["start_byte"] : 0, ...(typeof args["end_byte"] === "number" ? { end: args["end_byte"] } : {}), continuation: (next, span) => `load {"from":${JSON.stringify(from)},"start_byte":${next},"end_byte":${next + span}}` }
    const start = args["start_line"]
    const end = args["end_line"]
    if (start === undefined && end === undefined) return undefined
    return { kind: "lines", start: typeof start === "number" ? start : 1, ...(typeof end === "number" ? { end } : {}), continuation: (next, span) => `load {"from":${JSON.stringify(from)},"start_line":${next},"end_line":${next + span - 1}}` }
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["from"], ["start_line", "end_line", "start_byte", "end_byte"])
    const address = argumentEdge(memory, invocation.argument, args["from"], "load.from")
    const start = args["start_line"]
    const end = args["end_line"]
    if (start !== undefined && (!Number.isSafeInteger(start) || (start as number) < 1)) throw new Error("load.start_line must be a positive integer: a line number, 1-based")
    if (end !== undefined && (!Number.isSafeInteger(end) || (end as number) < 1)) throw new Error("load.end_line must be a positive integer: a line number, 1-based, inclusive")
    if (start !== undefined && end !== undefined && (end as number) < (start as number)) throw new Error(`load.end_line ${end} is before start_line ${start}`)
    const block = memory.get(address)
    if (block === undefined) throw new Error("load Block does not stand")
    const data = block.data()
    const firstByte = args["start_byte"]
    const endByte = args["end_byte"]
    if (firstByte !== undefined || endByte !== undefined) {
      if (start !== undefined || end !== undefined) throw new Error("load takes either line or byte bounds, never both")
      if (firstByte !== undefined && (!Number.isSafeInteger(firstByte) || (firstByte as number) < 0 || (firstByte as number) > data.length)) throw new Error(`load.start_byte must be an integer from 0 through ${data.length}`)
      if (endByte !== undefined && (!Number.isSafeInteger(endByte) || (endByte as number) <= ((firstByte as number | undefined) ?? 0))) throw new Error("load.end_byte must be an integer greater than start_byte (end-exclusive)")
    }
    if (start !== undefined || end !== undefined) {
      let text: string | undefined
      try { text = decodeUtf8(data) } catch { text = undefined }
      if (text === undefined) throw new Error(`load of ${reference(address)} takes no line window: the value is not text (${data.length} bytes, shown as hexadecimal); use start_byte/end_byte to read its bytes`)
      const total = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
      if (start !== undefined && (start as number) > Math.max(total, 1)) throw new Error(`load.start_line ${start} is past the end of ${reference(address)} (${total} lines); start_line is a line number, at most ${Math.max(total, 1)}`)
    }
    return Promise.resolve(address)
  }
}

class Store implements Tool {
  readonly definition: ToolDefinition = {
    name: "store",
    description: "Store a JSON value. An exact visible sha256:<Address> selects an existing Block. Complete visible sha256 references inside text, objects and arrays derive edges, just as in final speech. Arrays preserve order and repetitions; object fields preserve roles. Standalone malformed references are errors. The result shows the stored content and its derived Address.",
    parameters: { type: "object", required: ["value"], additionalProperties: false, properties: { value: {} } },
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["value"])
    return Promise.resolve(appendValue(memory, args.value!, "store.value", (reference, path) => { argumentEdge(memory, invocation.argument, reference, path) }))
  }
}

export const processorTools = (resultBytes: number, inspection?: InspectionLimits): readonly Tool[] => Object.freeze([new Load(resultBytes), new Store(), ...inspectionTools(resultBytes, inspection)])
