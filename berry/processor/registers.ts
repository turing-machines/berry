import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent, type Event, type Operation, type OutputItem } from "./record.ts"
import { encode, type Value } from "./value.ts"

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

const leadOf = (event: Event): Address | undefined => event.kind === "origin" ? undefined : event.lead
const isOperation = (item: OutputItem): item is Operation => item.kind === "load" || item.kind === "store" || item.kind === "call" || item.kind === "world"
const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])
const valueEqual = (left: Value | undefined, right: Value | undefined): boolean => left === undefined || right === undefined ? left === right : bytesEqual(encode(left), encode(right))

export const line = (memory: Memory, head: Address): Line => {
  const addresses: Address[] = []
  const events: Event[] = []
  const seen = new Set<string>()
  let cursor: Address | undefined = head
  while (cursor !== undefined) {
    if (seen.has(cursor.toString())) throw new Error("execution line is cyclic")
    seen.add(cursor.toString())
    const event = readEvent(memory, cursor)
    addresses.push(cursor)
    events.push(event)
    cursor = leadOf(event)
  }
  addresses.reverse()
  events.reverse()
  return Object.freeze({ addresses: Object.freeze(addresses), events: Object.freeze(events) })
}

/** All registers are a fold of the selected head. */
export const registers = (memory: Memory, head: Address): Registers => {
  const history = line(memory, head)
  let state: Registers | undefined
  let booted = false
  for (const [at, event] of history.events.entries()) {
    const address = history.addresses[at] as Address
    if (event.kind === "origin") {
      if (at !== 0) throw new Error("origin occurs inside an execution line")
      state = { head: address, base: address, tag: address }
      continue
    }
    if (state === undefined) throw new Error("execution line has no origin")
    if (event.kind === "boot") {
      if (booted || at !== 1 || !state.tag.equals(state.head)) throw new Error("boot does not immediately follow origin")
      state = { head: address, base: address, tag: address }
      booted = true
      continue
    }
    if (!booted) throw new Error("execution line has no boot")
    if (event.kind === "frame") {
      const request = readEvent(memory, event.request)
      if (request.kind !== "output" || !request.lead.equals(event.lead) || !state.head.equals(event.lead)) throw new Error("frame request is not rooted at its lead")
      const call = request.items.filter(isOperation)[event.slot]
      if (call?.kind !== "call" || !call.system.equals(event.system) || !valueEqual(call.argument, event.argument)) throw new Error("frame does not match its call")
      const expectedBase = call.base === "head" ? "head" : call.base === "base" ? state.base : call.base
      if (expectedBase === "head" ? event.base !== "head" : event.base === "head" || !event.base.equals(expectedBase)) throw new Error("frame base does not match its call")
      if (event.base instanceof Address && !history.addresses.slice(0, at).some((held) => held.equals(event.base as Address))) throw new Error("frame base is not on its line")
      state = { head: address, base: event.base === "head" ? address : event.base, tag: state.tag, frame: address }
      continue
    }
    state = { ...state, head: address }
  }
  if (state === undefined) throw new Error("execution line is empty")
  if (!booted) throw new Error("execution line has no boot")
  return state
}

export const system = (memory: Memory, state: Registers): Address => {
  if (state.frame !== undefined) {
    const event = readEvent(memory, state.frame)
    if (event.kind !== "frame") throw new Error("frame register does not name a frame")
    return event.system
  }
  const event = readEvent(memory, state.tag)
  if (event.kind !== "boot") throw new Error("tag register does not name a boot event")
  return event.system
}

export const argument = (memory: Memory, state: Registers): Value | undefined => {
  const event = readEvent(memory, state.frame ?? state.tag)
  if (event.kind !== "frame" && event.kind !== "boot") throw new Error("argument owner is invalid")
  return event.argument
}
