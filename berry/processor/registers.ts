import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { instructionAt, readEvent, type Event } from "./record.ts"
import type { Json } from "./json.ts"

export type Registers = Readonly<{
  head: Address
  base: Address
  boot: Address
  frame?: Address
}>

export type Line = readonly Readonly<{ address: Address; event: Event }>[]

const predecessorOf = (memory: Memory, event: Event): Address | undefined => {
  if (event.kind === "boot") return undefined
  if (event.kind !== "frame") return event.predecessor
  const request = readEvent(memory, event.request)
  if (request.kind !== "output") throw new Error("frame request is not an output")
  return request.predecessor
}

export const line = (memory: Memory, head: Address): Line => {
  const entries: { address: Address; event: Event }[] = []
  let cursor: Address | undefined = head
  while (cursor !== undefined) {
    const event = readEvent(memory, cursor)
    entries.push({ address: cursor, event })
    cursor = predecessorOf(memory, event)
  }
  return Object.freeze(entries.reverse())
}

/** All registers are a fold of the selected head. */
export const registers = (memory: Memory, history: Line): Registers => {
  let state: Registers | undefined
  for (const [at, { address, event }] of history.entries()) {
    if (event.kind === "boot") {
      state = { head: address, base: address, boot: address }
      continue
    }
    if (state === undefined) throw new Error("execution line has no boot")
    if (event.kind === "frame") {
      const call = instructionAt(memory, event.request, event.slot)
      if (call.kind !== "call") throw new Error("frame slot is not a call")
      const base = call.base === "head" ? address : call.base === "base" ? state.base : call.base
      if (!history.slice(0, at + 1).some((held) => held.address.equals(base))) throw new Error("frame base is not on its line")
      state = { head: address, base, boot: state.boot, frame: address }
      continue
    }
    state = { ...state, head: address }
  }
  if (state === undefined) throw new Error("execution line is empty")
  return state
}

export const invocation = (memory: Memory, state: Registers): Readonly<{ system: Address; argument?: Json }> => {
  if (state.frame !== undefined) {
    const event = readEvent(memory, state.frame)
    if (event.kind !== "frame") throw new Error("frame register does not name a frame")
    const call = instructionAt(memory, event.request, event.slot)
    if (call.kind !== "call") throw new Error("frame slot is not a call")
    return { system: call.system, ...(call.argument === undefined ? {} : { argument: call.argument }) }
  }
  const event = readEvent(memory, state.boot)
  if (event.kind !== "boot") throw new Error("boot register does not name a boot event")
  return { system: event.system, ...(event.argument === undefined ? {} : { argument: event.argument }) }
}
