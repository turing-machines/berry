import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { instructionAt, instructionId, readEvent, type Event } from "./record.ts"
import type { Json } from "./json.ts"

export type Registers = Readonly<{
  head: Address
  base: Address
  tag: Address
  frame?: Address
}>

export type Line = readonly Readonly<{ address: Address; event: Event }>[]

export const predecessor = (memory: Memory, event: Event): Address | undefined => {
  if (event.kind === "origin") return undefined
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
    cursor = predecessor(memory, event)
  }
  return Object.freeze(entries.reverse())
}

/** All registers are a fold of the selected head. */
export const registers = (memory: Memory, history: Line): Registers => {
  let state: Registers | undefined
  for (const [at, { address, event }] of history.entries()) {
    if (event.kind === "origin") {
      state = { head: address, base: address, tag: address }
      continue
    }
    if (state === undefined) throw new Error("execution line has no origin")
    if (event.kind === "frame") {
      const call = instructionAt(memory, event.request, event.slot)
      if (call.kind !== "call") throw new Error("frame slot is not a call")
      const base = call.base === "head" ? address : call.base === "base" ? state.base : call.base
      if (!history.slice(0, at + 1).some((held) => held.address.equals(base))) throw new Error("frame base is not on its line")
      state = { head: address, base, tag: state.tag, frame: address }
      continue
    }
    state = { ...state, head: address }
  }
  if (state === undefined) throw new Error("execution line is empty")
  return state
}

export const invocation = (memory: Memory, state: Registers): Readonly<{ request: string; target: Address; argument?: Json }> => {
  if (state.frame !== undefined) {
    const event = readEvent(memory, state.frame)
    if (event.kind !== "frame") throw new Error("frame register does not name a frame")
    const call = instructionAt(memory, event.request, event.slot)
    if (call.kind !== "call") throw new Error("frame slot is not a call")
    return { request: instructionId(event.request, event.slot), target: call.target, ...(call.argument === undefined ? {} : { argument: call.argument }) }
  }
  const event = readEvent(memory, state.tag)
  if (event.kind !== "origin") throw new Error("tag register does not name an origin event")
  return { request: state.tag.toString(), target: event.target, ...(event.argument === undefined ? {} : { argument: event.argument }) }
}
