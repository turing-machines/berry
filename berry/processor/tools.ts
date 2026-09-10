import { decodeUtf8 } from "../utils/utf8.ts"
import { Address } from "../memory/address.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation, type Window } from "./invocation.ts"
import { reference } from "./references.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import { inspectionTools, type InspectionLimits } from "./inspection.ts"

export const LOAD_NAME = "load"
/** The record's own tools, offered to every frame whatever its descriptor names. */
export const PROCESSOR_TOOL_NAMES: ReadonlySet<string> = new Set([LOAD_NAME, "store", "history", "diff", "referrers"])

class Load implements Tool {
  readonly definition: ToolDefinition

  constructor(maxBytes: number) {
    this.definition = {
      name: LOAD_NAME,
      description: `Read one Block selected by a visible sha256: reference. The result is always the whole source Block: its address names the entire value however much is shown. Text is shown by lines: start_line and end_line (1-based, inclusive) select a window, the first lines within ${maxBytes} bytes by default, and the shown window states the next range; a value that is not text is shown by its first bytes as hexadecimal, and write_file {path, from} places the whole of it on the computer to read there.`,
      parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: REFERENCE_PATTERN }, start_line: { type: "integer", minimum: 1 }, end_line: { type: "integer", minimum: 1 } } },
    }
  }

  /** The line window a load asked for; absent when the whole value was requested. */
  window(args: Json | undefined): Window | undefined {
    if (!isJsonObject(args)) return undefined
    const start = args["start_line"]
    const end = args["end_line"]
    if (start === undefined && end === undefined) return undefined
    const from = typeof args["from"] === "string" ? args["from"] : ""
    return { kind: "lines", start: typeof start === "number" ? start : 1, ...(typeof end === "number" ? { end } : {}), continuation: (next, span) => `load {"from":${JSON.stringify(from)},"start_line":${next},"end_line":${next + span - 1}}` }
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["from"], ["start_line", "end_line"])
    const sourceAddress = argumentEdge(memory, invocation.argument, args["from"], "load.from")
    const start = args["start_line"]
    const end = args["end_line"]
    if (start !== undefined && (!Number.isSafeInteger(start) || (start as number) < 1)) throw new Error("load.start_line must be a positive integer: a line number, 1-based")
    if (end !== undefined && (!Number.isSafeInteger(end) || (end as number) < 1)) throw new Error("load.end_line must be a positive integer: a line number, 1-based, inclusive")
    if (start !== undefined && end !== undefined && (end as number) < (start as number)) throw new Error(`load.end_line ${end} is before start_line ${start}`)
    const source = memory.get(sourceAddress)
    if (source === undefined) throw new Error("load source does not stand")
    const data = source.data()
    if (start !== undefined || end !== undefined) {
      let text: string | undefined
      try { text = decodeUtf8(data) } catch { text = undefined }
      if (text === undefined) throw new Error(`load of ${reference(sourceAddress)} takes no line window: the value is not text (${data.length} bytes, shown as hexadecimal); write_file {path, from} places the whole of it on the computer to read there`)
      const total = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
      if (start !== undefined && (start as number) > Math.max(total, 1)) throw new Error(`load.start_line ${start} is past the end of ${reference(sourceAddress)} (${total} lines); start_line is a line number, at most ${Math.max(total, 1)}`)
    }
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
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["value"])
    return Promise.resolve(appendValue(memory, args.value!, "store.value", (reference, path) => { argumentEdge(memory, invocation.argument, reference, path) }))
  }
}

export const processorTools = (resultBytes: number, inspection?: InspectionLimits): readonly Tool[] => Object.freeze([new Load(resultBytes), new Store(), ...inspectionTools(resultBytes, inspection)])
