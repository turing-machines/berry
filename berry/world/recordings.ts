import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, jsonObject, type Json } from "../utils/json.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import { boundedValue, RecordedValues, retentionLimits, type RetentionLimits } from "./recorded-values.ts"
import type { World } from "./world.ts"

export const RECORDING_DEFINITION: ToolDefinition = {
  name: "recording",
  description: "Accumulate immutable material without starting a model or session. open takes optional metadata. append takes id, zero-based sequence and value (text, transcript metadata or stored media references); retries must preserve the same sequence and value. snapshot and close take id and return a fixed manifest with count and tail; close ends admission. list returns open recordings. Load tail and follow previous to read chunks; each chunk links its value. Summarize a snapshot with an ordinary routine call or launch. Audio capture and transcription belong to the source adapter.",
  parameters: { type: "object", additionalProperties: false, required: ["op"], properties: {
    op: { enum: ["open", "append", "snapshot", "close", "list"] }, id: { type: "string", pattern: REFERENCE_PATTERN },
    metadata: {}, sequence: { type: "integer", minimum: 0 }, value: {},
  } },
}

const VIA = "host:recordings"

/** A recorder is a retained value, not an idle computation. Snapshots and chunks
 * use ordinary graph edges; processing them uses the ordinary invocation law. */
export class Recordings implements Tool {
  readonly definition = RECORDING_DEFINITION
  readonly #memory: Memory
  readonly #world: () => World
  readonly #records: RecordedValues
  readonly #limits: RetentionLimits

  constructor(memory: Memory, world: () => World, limits: RetentionLimits) {
    this.#memory = memory
    this.#world = world
    this.#records = new RecordedValues(memory, VIA)
    this.#limits = retentionLimits(limits)
  }

  list(includeClosed = false): readonly Address[] {
    return [...this.#records.at(this.#world().head).values()].filter(item => includeClosed || item.value.status === "open").map(item => item.address)
  }

  snapshot(id: string): Address {
    const item = this.#records.at(this.#world().head).get(id)
    if (!item) throw new Error("recording does not belong to this machine")
    return item.address
  }

  async open(metadata: Json = {}, invocation?: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    boundedValue(metadata, this.#limits.valueBytes)
    const value = appendValue(this.#memory, metadata)
    const result = await this.#world().publish(VIA, head => {
      if ([...this.#records.at(head).values()].filter(item => item.value.status === "open").length >= this.#limits.entries) throw new Error(`at most ${this.#limits.entries} recordings may be open`)
      // The head digest distinguishes occurrences; it is not a retained edge
      // into the owner's unrelated history when a recording is exported.
      const id = appendValue(this.#memory, { occurrence: head.toString(), metadata: reference(value) })
      return { value: appendValue(this.#memory, { id: reference(id), metadata: reference(value), status: "open", count: 0 }) }
    }, invocation, signal)
    return result!.value
  }

  async append(id: string, sequence: number, value: Json, invocation?: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error("recording.sequence requires a nonnegative safe integer")
    boundedValue(value, this.#limits.valueBytes)
    const content = appendValue(this.#memory, value)
    const result = await this.#world().publish(VIA, head => {
      const item = this.#records.at(head).get(id)
      if (!item) throw new Error("recording does not belong to this machine")
      const count = item.value.count as number
      if (sequence < count) {
        // A source can replay an acknowledged prefix after reconnecting, even
        // after close. Equal bytes at different sequence numbers remain distinct.
        let tail = item.value.tail
        while (tail !== undefined) {
          const chunk = jsonObject(decodeJson(this.#memory.get(parseReference(tail, "recording tail"))!.data()), "recording chunk")
          if (chunk.sequence === sequence) {
            if (chunk.value !== reference(content)) throw new Error("recording sequence was already admitted with different content")
            return { value: item.address }
          }
          tail = chunk.previous
        }
        throw new Error("recording prefix is incomplete")
      }
      if (item.value.status !== "open") throw new Error("recording is closed")
      if (sequence !== count) throw new Error(`recording expects sequence ${count}`)
      const chunk = appendValue(this.#memory, { recording: id, sequence, value: reference(content), ...(item.value.tail === undefined ? {} : { previous: item.value.tail }) })
      return { value: appendValue(this.#memory, { ...item.value, count: count + 1, tail: reference(chunk) }) }
    }, invocation, signal)
    return result!.value
  }

  /** `ended` is the host's own clock when a capture closes its recording; the model's close carries none. */
  async close(id: string, invocation?: ToolInvocation, signal?: AbortSignal, ended?: string): Promise<Address> {
    const result = await this.#world().publish(VIA, head => {
      const item = this.#records.at(head).get(id)
      if (!item) throw new Error("recording does not belong to this machine")
      return { value: item.value.status === "closed" ? item.address : appendValue(this.#memory, { ...item.value, status: "closed", ...(ended === undefined ? {} : { ended }) }) }
    }, invocation, signal)
    return result!.value
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    if (args.op === "list") {
      exactArguments(args, ["op"])
      return appendValue(memory, { recordings: this.list().map(reference) })
    }
    if (args.op === "open") {
      exactArguments(args, ["op"], ["metadata"])
      if (args.metadata !== undefined) appendValue(memory, args.metadata, "recording.metadata", (value, path) => { argumentEdge(memory, invocation.argument, value, path) })
      return this.open(args.metadata, invocation, signal)
    }
    const id = reference(argumentEdge(memory, invocation.argument, args.id, "recording.id"))
    if (args.op === "append") {
      exactArguments(args, ["op", "id", "sequence", "value"])
      if (typeof args.sequence !== "number") throw new Error("recording.sequence requires a number")
      appendValue(memory, args.value!, "recording.value", (value, path) => { argumentEdge(memory, invocation.argument, value, path) })
      return this.append(id, args.sequence, args.value!, invocation, signal)
    }
    exactArguments(args, ["op", "id"])
    if (args.op === "snapshot") return this.snapshot(id)
    if (args.op === "close") return this.close(id, invocation, signal)
    throw new Error("unknown recording operation")
  }
}
