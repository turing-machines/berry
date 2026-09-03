import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { operationAt, readEvent, type Event } from "./record.ts"
import type { Value } from "./value.ts"

export type Registers = Readonly<{
  head: Address
  base: Address
  tag: Address
  frame?: Address
}>

export type Line = Readonly<{
  addresses: readonly Address[]
  events: readonly Event[]
}>

const predecessorOf = (memory: Memory, event: Event): Address | undefined => {
  if (event.kind === "boot") return undefined
  if (event.kind !== "frame") return event.predecessor
  const request = readEvent(memory, event.request)
  if (request.kind !== "output") throw new Error("frame request is not an output")
  return request.predecessor
}

export const line = (memory: Memory, head: Address): Line => {
  const addresses: Address[] = []
  const events: Event[] = []
  let cursor: Address | undefined = head
  while (cursor !== undefined) {
    const event = readEvent(memory, cursor)
    addresses.push(cursor)
    events.push(event)
    cursor = predecessorOf(memory, event)
  }
  addresses.reverse()
  events.reverse()
  return Object.freeze({ addresses: Object.freeze(addresses), events: Object.freeze(events) })
}

/** All registers are a fold of the selected head. */
export const registers = (memory: Memory, head: Address): Registers => {
  const history = line(memory, head)
  let state: Registers | undefined
  for (const [at, event] of history.events.entries()) {
    const address = history.addresses[at] as Address
    if (event.kind === "boot") {
      state = { head: address, base: address, tag: address }
      continue
    }
    if (state === undefined) throw new Error("execution line has no boot")
    if (event.kind === "frame") {
      const call = operationAt(memory, event.request, event.slot)
      if (call.kind !== "call") throw new Error("frame slot is not a call")
      const base = call.base === "head" ? address : call.base === "base" ? state.base : call.base
      if (!history.addresses.slice(0, at + 1).some((held) => held.equals(base))) throw new Error("frame base is not on its line")
      state = { head: address, base, tag: state.tag, frame: address }
      continue
    }
    state = { ...state, head: address }
  }
  if (state === undefined) throw new Error("execution line is empty")
  return state
}

export const invocation = (memory: Memory, state: Registers): Readonly<{ system: Address; argument?: Value }> => {
  if (state.frame !== undefined) {
    const event = readEvent(memory, state.frame)
    if (event.kind !== "frame") throw new Error("frame register does not name a frame")
    const call = operationAt(memory, event.request, event.slot)
    if (call.kind !== "call") throw new Error("frame slot is not a call")
    return { system: call.system, ...(call.argument === undefined ? {} : { argument: call.argument }) }
  }
  const event = readEvent(memory, state.tag)
  if (event.kind !== "boot") throw new Error("tag register does not name a boot event")
  return { system: event.system, ...(event.argument === undefined ? {} : { argument: event.argument }) }
}
