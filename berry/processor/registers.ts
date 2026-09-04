import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { invocationAt, requestId, readEvent, type Event } from "./record.ts"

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
  for (const { address, event } of history) {
    if (event.kind === "origin") {
      state = { head: address, base: address, tag: address }
      continue
    }
    if (state === undefined) throw new Error("execution line has no origin")
    if (event.kind === "frame") {
      invocationAt(memory, event.request, event.slot)
      state = { head: address, base: address, tag: state.tag, frame: address }
      continue
    }
    state = { ...state, head: address }
  }
  if (state === undefined) throw new Error("execution line is empty")
  return Object.freeze(state)
}

export const contextInvocation = (memory: Memory, state: Registers): Readonly<{ request: string; target: Address; argument: Address }> => {
  if (state.frame !== undefined) {
    const event = readEvent(memory, state.frame)
    if (event.kind !== "frame") throw new Error("frame register does not name a frame")
    const invocation = invocationAt(memory, event.request, event.slot)
    return { request: requestId(event.request, event.slot), target: invocation.tool, argument: invocation.argument }
  }
  const event = readEvent(memory, state.tag)
  if (event.kind !== "origin") throw new Error("tag register does not name an origin event")
  return { request: state.tag.toString(), target: event.target, argument: event.argument }
}
