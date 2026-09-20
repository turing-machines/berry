import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent } from "../processor/record.ts"
import { decodeJson, jsonObject, jsonText, type Json } from "../utils/json.ts"

export type RecordedValue = Readonly<{ address: Address; value: Readonly<Record<string, Json>> }>
export type RetentionLimits = Readonly<{ entries: number; valueBytes: number }>

export const retentionLimits = (limits: RetentionLimits): RetentionLimits => {
  for (const value of [limits.entries, limits.valueBytes]) if (!Number.isSafeInteger(value) || value < 1) throw new Error("retention limits must be positive safe integers")
  return Object.freeze({ ...limits })
}

/** Disposable index of host-authored values on the root line. Neither a second
 * journal nor a write capability: every entry is reconstructed from input. */
export class RecordedValues {
  readonly #memory: Memory
  readonly #via: string
  #head: Address | undefined
  readonly #values = new Map<string, RecordedValue>()

  constructor(memory: Memory, via: string) { this.#memory = memory; this.#via = via }

  at(head: Address): ReadonlyMap<string, RecordedValue> {
    const pending: RecordedValue[] = []
    let cursor = head
    while (!this.#head?.equals(cursor)) {
      const event = readEvent(this.#memory, cursor)
      if (event.kind === "origin") { this.#values.clear(); break }
      if (event.kind === "frame") throw new Error("host values require a root execution line")
      if (event.kind === "input" && event.source === "machine" && event.origin?.via === this.#via) {
        const part = event.content[0]
        // A publication is one machine value; most wake nothing, and one that must be told wakes the line (a failed task's ending, 2026-09-20).
        if (event.content.length !== 1 || part?.kind !== "data") throw new Error("invalid host publication")
        const value = jsonObject(decodeJson(this.#memory.get(part.address)!.data()), "host publication")
        if (typeof value.id !== "string" || !value.id) throw new Error("host publication has no identity")
        pending.push({ address: part.address, value })
      }
      cursor = event.predecessor
    }
    // Even an exact-head cache hit verifies the selected bytes.
    this.#memory.get(cursor)
    for (const item of pending.reverse()) this.#values.set(item.value.id as string, item)
    this.#head = head
    // Decoded immutable values may be cached, but their backing bytes are
    // reverified whenever the projection is observed.
    for (const item of this.#values.values()) this.#memory.get(item.address)
    return this.#values
  }
}

export const boundedValue = (value: Json, bytes: number): void => {
  if (Buffer.byteLength(jsonText(value)) > bytes) throw new Error(`value exceeds ${bytes} bytes; store the material and pass its address`)
}
