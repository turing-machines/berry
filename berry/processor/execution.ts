import type { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { contextDescriptorAt, readContextDescriptor, type ContextDescriptor } from "./context-descriptor.ts"
import type { Tool, ToolInvocation, ToolSet } from "./invocation.ts"
import { eventReader, isInvocation, requestId, wakesInput, type Event, type EventReader } from "./record.ts"
import { advanceRegisters, computationStart, predecessor, type Line, type Registers } from "./registers.ts"

/** The return cycle: an observation stating that the generation it admits is the frame's last makes the return
 * that generation gives the frame's result: its window carries no tools, and the results its open children deliver
 * afterwards are recorded after the return without asking it again. */
export const statesLastGeneration = (block: Block | undefined): boolean => {
  if (block === undefined) return false
  try {
    const stated = decodeJson(block.data())
    return isJsonObject(stated) && isJsonObject(stated["computation"]) && stated["computation"]["lastGeneration"] === true
  } catch { return false }
}

/** The return stands: the return that the line's newest events follow through results and selections alone; it is
 * the frame's result once its children have joined. Absent when a decision came after it or none was made. */
export const standingReturn = (memory: Memory, head: Address, read: EventReader = eventReader(memory)): Extract<Event, { kind: "return" }> | undefined => {
  let cursor: Address | undefined = head
  while (cursor !== undefined) {
    const event = read(cursor)
    if (event.kind === "return") return event
    if (event.kind !== "result" && event.kind !== "selection" && event.kind !== "session" && event.kind !== "context" && !(event.kind === "input" && !wakesInput(event))) return undefined
    cursor = predecessor(memory, event, read)
  }
  return undefined
}

export type Child = ToolInvocation & Readonly<{ frame: Address; head: Address }>
export type Session = Readonly<{ sessid: Address; head: Address }>
export type PendingTool = ToolInvocation & Readonly<{ execute: Tool["execute"] }>
export type ProcessorStatus = "terminal" | "waiting" | "ready"
type Execution = Readonly<{
  current: Registers
  length: number
  status: ProcessorStatus
  awaitingInput: boolean
  control: Address | undefined
  unresolved: ReadonlyMap<string, ToolInvocation>
  children: ReadonlyMap<string, Child>
  sessions: ReadonlyMap<string, Session>
  tools: ReadonlyMap<string, PendingTool>
}>

type Request = { address: Address; count: number; prefix: Registers; length: number; machine: boolean }
type Target = { address: Address; count: number }

class Projection {
  current: Registers
  length: number
  /** A return stands as the line's decision: nothing but results and selections followed it. */
  standing = false
  /** The admitted generation is the frame's last: its return stands through the results that follow. */
  final = false
  awaitingInput = false
  control: Address | undefined
  readonly unresolved = new Map<string, ToolInvocation>()
  readonly children = new Map<string, Child>()
  readonly sessions = new Map<string, Session>()
  readonly tools = new Map<string, PendingTool>()
  readonly blocking = new Set<string>()
  readonly selected = new Map<string, string>()
  readonly requests = new Map<string, Request>()
  readonly targets = new Map<string, Target>()

  constructor(current: Registers, length: number) {
    this.current = current
    this.length = length
  }

  get status(): ProcessorStatus {
    if (this.tools.size > 0) return "waiting"
    if (this.blocking.size > 0) return "waiting"
    if (this.awaitingInput) return "waiting"
    return this.standing ? this.children.size > 0 ? "waiting" : "terminal" : "ready"
  }
}

/** Disposable folds, indexed by their exact head and computation base. No bytes,
 * Blocks, decoded history, or independently authoritative state are retained. */
export class ExecutionIndex {
  readonly #memory: Memory
  readonly #tools: ToolSet
  readonly #heads = new Map<string, Projection>()
  readonly #bases = new Map<string, Projection>()

  constructor(memory: Memory, tools: ToolSet) {
    this.#memory = memory
    this.#tools = tools
  }

  observe(head: Address, read: EventReader): Execution {
    return this.#fold(head, read, true)
  }

  /** The calls a line holds open that nothing can answer: pending invocations of tools no standing binding offers and
   * no frame carries, as a line stands after a restart when a connection's tool was called and the connection ended
   * with the machine. The fold is the same, read without the law that refuses such a line, so the machine can answer
   * them itself; nothing of it is remembered. */
  orphans(head: Address, read: EventReader): readonly ToolInvocation[] {
    const projection = this.#fold(head, read, false)
    return [...projection.unresolved].filter(([key]) => !projection.children.has(key) && !projection.tools.has(key)).map(([, invocation]) => invocation)
  }

  #fold(head: Address, read: EventReader, strict: boolean): Projection {
    try {
      const path: Line[number][] = []
      const targets = new Map<string, ContextDescriptor | undefined>()
      let cursor: Address | undefined = head
      let projection: Projection | undefined
      while (cursor !== undefined) {
        projection = this.#heads.get(cursor.toString())
        // A projected head is reverified as bytes through Memory; its event and
        // held content were decoded when the projection was folded.
        if (projection !== undefined) { read.verify(cursor); break }
        const event = read(cursor)
        path.push({ address: cursor, event })
        cursor = predecessor(this.#memory, event, read)
      }
      if (projection !== undefined) this.#verify(projection, read, targets, strict)
      for (const entry of path.reverse()) projection = this.#advance(projection, entry, read, targets)
      if (projection === undefined) throw new Error("execution line is empty")
      this.#verify(projection, read, targets, strict)
      if (strict) this.#remember(projection)
      return projection
    } catch (error) {
      // A rejected suffix must never leave a partly advanced cached prefix.
      this.#heads.clear()
      this.#bases.clear()
      throw error
    }
  }

  #verify(projection: Projection, read: EventReader, targets: Map<string, ContextDescriptor | undefined>, strict: boolean): void {
    if (projection.control !== undefined) read.verify(projection.control)
    if (projection.current.context !== undefined) readContextDescriptor(this.#memory, projection.current.context)
    // Verify a reused prefix before a result can remove its request from the
    // derived pending set. Resolved ancestors remain the full trace's concern.
    for (const request of projection.requests.values()) read.verify(request.address)
    if (strict && projection.unresolved.size !== projection.children.size + projection.tools.size) {
      const missing = [...projection.unresolved.keys()].find((key) => !projection.children.has(key) && !projection.tools.has(key))
      throw new Error(`unresolved invocation ${missing} has neither a connected handler nor a selected context frame`)
    }
    for (const [key, target] of projection.targets) if (!targets.has(key)) {
      targets.set(key, readContextDescriptor(this.#memory, target.address))
    }
  }

  #remember(projection: Projection): void {
    const base = computationStart(projection.current).toString()
    const previous = this.#bases.get(base)
    if (previous !== undefined) this.#heads.delete(previous.current.head.toString())
    this.#bases.set(base, projection)
    this.#heads.set(projection.current.head.toString(), projection)
    // Eviction changes work, never meaning; every miss replays standing events.
    if (this.#heads.size > 4096) this.#forget(computationStart(this.#heads.values().next().value!.current))
  }

  #forget(base: Address): void {
    const previous = this.#bases.get(base.toString())
    if (previous !== undefined) this.#heads.delete(previous.current.head.toString())
    this.#bases.delete(base.toString())
  }

  #advance(prior: Projection | undefined, entry: Line[number], read: EventReader, targets: Map<string, ContextDescriptor | undefined>): Projection {
    const { address, event } = entry
    const current = advanceRegisters(this.#memory, prior?.current, entry, read)
    if (event.kind === "origin" || event.kind === "frame") return new Projection(current, event.kind === "origin" ? 1 : prior!.length + 1)
    if (prior === undefined) throw new Error("execution line has no origin")
    if (event.kind === "observation" && prior.status !== "ready") throw new Error(`observation requires a ready computation, received ${prior.status}`)
    if ((event.kind === "base" || event.kind === "fold") && prior.status === "waiting") throw new Error(`${event.kind === "base" ? "base change" : "a fold"} requires a ready computation or a returned computation`)
    this.#heads.delete(prior.current.head.toString())
    if (event.kind === "output") {
      const calls = event.items.filter(isInvocation)
      if (calls.length > 0) prior.requests.set(address.toString(), { address, count: calls.length, prefix: prior.current, length: prior.length, machine: event.source === "machine" })
      calls.forEach((call, slot) => {
        const id = requestId(address, slot)
        const invocation = Object.freeze({ request: address, slot, tool: call.tool, argument: call.argument })
        prior.unresolved.set(id, invocation)
        const binding = this.#tools.addressed(call.tool)
        if (binding !== undefined) prior.tools.set(id, Object.freeze({ ...invocation, execute: binding.execute }))
        else {
          const key = call.tool.toString()
          if (!targets.has(key)) targets.set(key, contextDescriptorAt(this.#memory, call.tool))
          if (targets.get(key)?.wait) prior.blocking.add(id)
          const target = prior.targets.get(key)
          if (target === undefined) prior.targets.set(key, { address: call.tool, count: 1 })
          else target.count += 1
        }
      })
    }
    if (event.kind === "selection") this.#select(prior, event.head, read)
    if (event.kind === "session") {
      if (current.frame !== undefined) throw new Error("session selection belongs to the machine root")
      const history = []
      let cursor = event.head
      for (;;) {
        const entry = read(cursor)
        history.push({ address: cursor, event: entry })
        if (entry.kind === "origin") {
          if (entry.parent === undefined || cursor.equals(current.sessid)) throw new Error("session selection requires a distinct originated session")
          const previous = prior.sessions.get(cursor.toString())
          if (previous === undefined ? !event.head.equals(cursor) : event.head.equals(previous.head) || !history.some(item => item.address.equals(previous.head))) throw new Error("session selection must extend its standing trajectory")
          prior.sessions.set(cursor.toString(), { sessid: cursor, head: event.head })
          break
        }
        const parent = predecessor(this.#memory, entry, read)
        if (parent === undefined) throw new Error("session has no origin")
        cursor = parent
      }
    }
    // The machine's own invocation returning (the compactor's summary, most of all) is no reason for a computation
    // waiting for input to step: a call waiting for the next words stays waiting, and the summary is adopted at the
    // next admission (desktop 2026-09-17: a call answered its own compaction with an apology nobody asked for).
    const machineResult = event.kind === "result" && prior.requests.get(event.request.toString())?.machine === true
    if (event.kind === "result") {
      const id = requestId(event.request, event.slot)
      const invocation = prior.unresolved.get(id)
      if (invocation === undefined) throw new Error("result does not belong to an unresolved invocation on the caller segment")
      prior.unresolved.delete(id)
      prior.blocking.delete(id)
      prior.tools.delete(id)
      const child = prior.children.get(id)
      if (child !== undefined) {
        prior.selected.delete(child.head.toString())
        this.#forget(child.frame)
        prior.children.delete(id)
      }
      const request = prior.requests.get(event.request.toString())!
      if (--request.count === 0) prior.requests.delete(event.request.toString())
      const target = prior.targets.get(invocation.tool.toString())
      if (target !== undefined && --target.count === 0) prior.targets.delete(invocation.tool.toString())
    }
    if (event.kind === "control") prior.control = event.path === null ? undefined : address
    else if (event.kind === "return" || event.kind === "context") prior.control = undefined
    prior.current = current
    if (wakesInput(event)) prior.blocking.clear()
    prior.length += 1
    if (event.kind === "observation") prior.final = statesLastGeneration(this.#memory.get(event.value))
    if (event.kind === "return") prior.standing = true
    else if (event.kind === "output" || event.kind === "rejection" || wakesInput(event) || (event.kind === "result" && !prior.final)) prior.standing = false
    if (event.kind === "output") prior.awaitingInput = event.awaitInput === true
    else if (wakesInput(event) || (event.kind === "result" && !machineResult) || event.kind === "return" || event.kind === "rejection") prior.awaitingInput = false
    return prior
  }

  #select(projection: Projection, head: Address, read: EventReader): void {
    let cursor: Address | undefined = head
    let previous: Child | undefined
    let frameAddress: Address | undefined
    while (cursor !== undefined) {
      const id = projection.selected.get(cursor.toString())
      if (id !== undefined) {
        previous = projection.children.get(id)
        if (previous === undefined) throw new Error("selected child is not open")
        frameAddress = previous.frame
        break
      }
      const held = read(cursor)
      if (held.kind === "frame") { frameAddress = cursor; break }
      cursor = predecessor(this.#memory, held, read)
    }
    if (frameAddress === undefined) throw new Error("selection head has no frame")
    const frame = read(frameAddress)
    if (frame.kind !== "frame") throw new Error("selection frame is invalid")
    const id = requestId(frame.request, frame.slot)
    const invocation = projection.unresolved.get(id)
    if (invocation === undefined) throw new Error("selection does not belong to an unresolved invocation on the caller segment")
    if (projection.tools.has(id)) throw new Error(`unresolved invocation ${id} has both a connected handler and a selected context frame`)
    if (previous === undefined) {
      if (!head.equals(frameAddress)) throw new Error("first selection does not name its frame")
      if (projection.children.has(id)) throw new Error("selection does not advance its child line")
      const request = projection.requests.get(frame.request.toString())!
      if (!this.#bases.has(frameAddress.toString())) this.#remember(new Projection(advanceRegisters(this.#memory, request.prefix, { address: frameAddress, event: frame }, read), request.length + 1))
    } else {
      if (head.equals(previous.head)) throw new Error("selection does not advance its child line")
      projection.selected.delete(previous.head.toString())
    }
    projection.children.set(id, Object.freeze({ ...invocation, frame: frameAddress, head }))
    projection.selected.set(head.toString(), id)
  }
}
