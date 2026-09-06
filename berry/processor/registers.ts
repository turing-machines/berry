import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { eventReader, invocationAt, requestId, readEvent, type Event, type EventReader } from "./record.ts"

export type Registers = Readonly<{
  head: Address
  tag: Address
  frame?: Address
}>

export type Line = readonly Readonly<{ address: Address; event: Event }>[]

export const computationStart = (state: Registers): Address => state.frame ?? state.tag

export const predecessor = (memory: Memory, event: Event, read?: EventReader): Address | undefined => {
  if (event.kind === "origin") return undefined
  if (event.kind !== "frame") return event.predecessor
  const request = read === undefined ? readEvent(memory, event.request) : read(event.request)
  if (request.kind !== "output") throw new Error("frame request is not an output")
  return request.predecessor
}

export const line = (memory: Memory, head: Address, read: EventReader = eventReader(memory), boundary: "origin" | "computation" = "origin"): Line => {
  const entries: { address: Address; event: Event }[] = []
  let cursor: Address | undefined = head
  while (cursor !== undefined) {
    const event = read(cursor)
    entries.push({ address: cursor, event })
    if (boundary === "computation" && event.kind === "frame") break
    cursor = predecessor(memory, event, read)
  }
  return Object.freeze(entries.reverse())
}

/** All registers are a fold of the selected head. */
export const advanceRegisters = (memory: Memory, state: Registers | undefined, { address, event }: Line[number], read: EventReader): Registers => {
  if (event.kind === "origin") return Object.freeze({ head: address, tag: address })
  if (state === undefined) throw new Error("execution line has no origin")
  if (event.kind === "frame") {
    invocationAt(memory, event.request, event.slot, read)
    return Object.freeze({ head: address, tag: state.tag, frame: address })
  }
  return Object.freeze({ ...state, head: address })
}

export const registers = (memory: Memory, history: Line, read: EventReader = eventReader(memory)): Registers => {
  let state: Registers | undefined
  for (const entry of history) state = advanceRegisters(memory, state, entry, read)
  if (state === undefined) throw new Error("execution line is empty")
  return Object.freeze(state)
}

export const contextInvocation = (memory: Memory, state: Registers, read: EventReader = eventReader(memory)): Readonly<{ request: string; target: Address; argument: Address }> => {
  if (state.frame !== undefined) {
    const event = read(state.frame)
    if (event.kind !== "frame") throw new Error("frame register does not name a frame")
    const invocation = invocationAt(memory, event.request, event.slot, read)
    return { request: requestId(event.request, event.slot), target: invocation.tool, argument: invocation.argument }
  }
  const event = read(state.tag)
  if (event.kind !== "origin") throw new Error("tag register does not name an origin event")
  return { request: state.tag.toString(), target: event.target, argument: event.argument }
}
