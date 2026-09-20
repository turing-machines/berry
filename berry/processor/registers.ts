import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { eventReader, invocationAt, requestId, readEvent, type Event, type EventReader, type PersonClock } from "./record.ts"
import type { Usage } from "../model.ts"
import { readContextDescriptor } from "./context-descriptor.ts"

export type Registers = Readonly<{
  head: Address
  base: Address
  sessid: Address
  frame?: Address
  context?: Address
}>

export type Line = readonly Readonly<{ address: Address; event: Event }>[]

export const computationStart = (state: Registers): Address => state.frame ?? state.sessid

export const predecessor = (memory: Memory, event: Event, read?: EventReader): Address | undefined => {
  if (event.kind === "origin") return undefined
  if (event.kind !== "frame") return event.predecessor
  const request = read === undefined ? readEvent(memory, event.request) : read(event.request)
  if (request.kind !== "output") throw new Error("frame request is not an output")
  return request.predecessor
}

/** The latest clock of the person a line knows: the newest input that carries one, from the head back through the
 * callers' lines to the origin. */
export const latestClock = (memory: Memory, head: Address, read: EventReader = eventReader(memory)): PersonClock | undefined => {
  for (let cursor: Address | undefined = head; cursor !== undefined;) {
    const event = read(cursor)
    if (event.kind === "input" && event.clock !== undefined) return event.clock
    cursor = predecessor(memory, event, read)
  }
  return undefined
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
  if (event.kind === "origin") return Object.freeze({ head: address, base: address, sessid: address })
  if (state === undefined) throw new Error("execution line has no origin")
  if (event.kind === "context") {
    readContextDescriptor(memory, event.target)
    return Object.freeze({ ...state, head: address, context: event.target })
  }
  if (event.kind === "frame") {
    invocationAt(memory, event.request, event.slot, read)
    return Object.freeze({ head: address, base: address, sessid: state.sessid, frame: address })
  }
  if (event.kind === "base") {
    if (!line(memory, state.head, read, "computation").some(entry => entry.address.equals(event.value))) {
      const frame = state.frame === undefined ? undefined : read(state.frame)
      const snapshot = frame?.kind === "frame" ? predecessor(memory, frame, read) : undefined
      const caller = snapshot === undefined ? undefined : registers(memory, line(memory, snapshot, read), read)
      if (caller === undefined || !caller.base.equals(event.value)) throw new Error("base is not on the current computation line or the caller's window boundary")
    }
    return Object.freeze({ ...state, head: address, base: event.value })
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
    return { request: requestId(event.request, event.slot), target: state.context ?? invocation.tool, argument: invocation.argument }
  }
  const event = read(state.sessid)
  if (event.kind !== "origin") throw new Error("sessid register does not name an origin event")
  return { request: state.sessid.toString(), target: state.context ?? event.target, argument: event.argument }
}

/** The model's own last measure of this frame's window: the usage the newest model generation on the line carried,
 * or nothing when that generation carried none. The walk ends at that generation, never earlier than its frame. */
export const lastUsage = (memory: Memory, head: Address, read: EventReader = eventReader(memory)): Usage | undefined => {
  let cursor: Address | undefined = head
  while (cursor !== undefined) {
    const event: Event = read(cursor)
    if (event.kind === "return" || (event.kind === "output" && event.source === undefined)) return event.usage
    if (event.kind === "frame" || event.kind === "origin" || event.kind === "context") return undefined
    cursor = predecessor(memory, event, read)
  }
  return undefined
}
