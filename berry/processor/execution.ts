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
  live: ReadonlyMap<string, Session>
  tools: ReadonlyMap<string, PendingTool>
}>

type Request = { address: Address; count: number; prefix: Registers; length: number; machine: boolean }
/** A line's registers at one of its heads and the line's length there. */
type Mark = Readonly<{ registers: Registers; length: number }>
const MARK = 256
type Target = { address: Address; count: number }

/** Each selection that left its session terminal, in order, with each session's latest ending. Append-only, so the
 * projections of one line share it, each reading the prefix it has seen; one that appends past another's prefix
 * copies its own prefix first. */
class Endings {
  readonly list: Session[] = []
  readonly #latest = new Map<string, number>()
  readonly #earlier: number[] = []

  prefix(length: number): Endings {
    const copy = new Endings()
    for (const session of this.list.slice(0, length)) copy.push(session)
    return copy
  }

  push(session: Session): void {
    const key = session.sessid.toString()
    this.#earlier.push(this.#latest.get(key) ?? -1)
    this.#latest.set(key, this.list.length)
    this.list.push(session)
  }

  /** A session's latest ending within the first `length`. */
  latest(key: string, length: number): Session | undefined {
    for (let index = this.#latest.get(key) ?? -1; index >= 0; index = this.#earlier[index]!) if (index < length) return this.list[index]
    return undefined
  }
}

/** One line's fold at one head. A held projection is never advanced in place: a fold advances its `clone`, which
 * copies every field below. */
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
  /** Sessions whose selected head is not terminal. Scheduling, admission and listing iterate these alone. */
  readonly live = new Map<string, Session>()
  /** Each selection that left its session terminal, in order: this projection reads the first `endedLength`. */
  endings = new Endings()
  endedLength = 0
  readonly tools = new Map<string, PendingTool>()
  readonly blocking = new Set<string>()
  readonly selected = new Map<string, string>()
  readonly requests = new Map<string, Request>()
  readonly targets = new Map<string, Target>()

  constructor(current: Registers, length: number) {
    this.current = current
    this.length = length
  }

  /** Any session selected here, ended or live, by identity: the selection law and lookups read it, never a listing. */
  session(key: string): Session | undefined { return this.live.get(key) ?? this.endings.latest(key, this.endedLength) }

  end(session: Session): void {
    if (this.endings.list.length !== this.endedLength) this.endings = this.endings.prefix(this.endedLength)
    this.endings.push(session)
    this.endedLength += 1
  }

  clone(): Projection {
    const copy = new Projection(this.current, this.length)
    copy.standing = this.standing
    copy.final = this.final
    copy.awaitingInput = this.awaitingInput
    copy.control = this.control
    copy.endings = this.endings
    copy.endedLength = this.endedLength
    for (const [key, value] of this.unresolved) copy.unresolved.set(key, value)
    for (const [key, value] of this.children) copy.children.set(key, value)
    for (const [key, value] of this.live) copy.live.set(key, value)
    for (const [key, value] of this.tools) copy.tools.set(key, value)
    for (const key of this.blocking) copy.blocking.add(key)
    for (const [key, value] of this.selected) copy.selected.set(key, value)
    for (const [key, value] of this.requests) copy.requests.set(key, { ...value })
    for (const [key, value] of this.targets) copy.targets.set(key, { ...value })
    return copy
  }

  get status(): ProcessorStatus {
    if (this.tools.size > 0) return "waiting"
    if (this.blocking.size > 0) return "waiting"
    if (this.awaitingInput) return "waiting"
    return this.standing ? this.children.size > 0 ? "waiting" : "terminal" : "ready"
  }
}

/** A strict extension: the later head reaches the earlier one through predecessors, within the line. */
const extends_ = (memory: Memory, later: Address, earlier: Address, read: EventReader): boolean => {
  if (later.equals(earlier)) return false
  for (let cursor: Address | undefined = later; cursor !== undefined;) {
    if (cursor.equals(earlier)) return true
    const event = read(cursor)
    if (event.kind === "origin") return false
    cursor = predecessor(memory, event, read)
  }
  return false
}

/** Disposable folds, indexed by their exact head and computation base. No bytes,
 * Blocks, decoded history, or independently authoritative state are retained. */
export class ExecutionIndex {
  readonly #memory: Memory
  readonly #tools: ToolSet
  readonly #heads = new Map<string, Projection>()
  /** Each computation's newest projection, and the one it was advanced from. */
  readonly #bases = new Map<string, Projection>()
  readonly #earlier = new Map<string, Projection>()
  /** Registers at every `MARK`th event of the lines folded, for historic heads: a few addresses each, at most 4096. */
  readonly #marks = new Map<string, Mark>()

  constructor(memory: Memory, tools: ToolSet) {
    this.#memory = memory
    this.#tools = tools
  }

  observe(head: Address, read: EventReader): Execution {
    return this.#fold(head, read, true, true)
  }

  /** Any session selected at this head, ended or live, by identity. */
  session(head: Address, identity: Address, read: EventReader): Session | undefined {
    return this.#fold(head, read, true, true).session(identity.toString())
  }

  /** Sessions ended at this head, the latest ending first. Linear in the record's endings: only an explicit
   * request for ended work reads it, never scheduling, admission or a waiter. */
  ended(head: Address, read: EventReader): readonly Session[] {
    const projection = this.#fold(head, read, true, true)
    const seen = new Set<string>(projection.live.keys()), ended: Session[] = []
    for (let index = projection.endedLength - 1; index >= 0; index--) {
      const session = projection.endings.list[index]!, key = session.sessid.toString()
      if (seen.has(key)) continue
      seen.add(key)
      ended.push(session)
    }
    return ended
  }

  /** The registers at any head. A head whose line holds a projection behind it is folded from that projection, kept
   * when it advanced: folding each launch's whole parent line again made every launch grow with the machine's age. A
   * historic head is folded as registers alone from the nearest register mark behind it, which every fold leaves at
   * each `MARK`th event of a line: replaying a historic head's whole projection, each session's line nested in it,
   * made the first listing of sessions after a start fold the root line again for every session it named (a synthetic
   * record of 8 000 root events stalled that listing for 3.7 s). */
  registers(head: Address, read: EventReader): Registers {
    const path: Line[number][] = []
    let mark: Mark | undefined
    for (let cursor: Address | undefined = head; cursor !== undefined;) {
      if (this.#heads.has(cursor.toString())) return this.#fold(head, read, false, "advanced").current
      mark = this.#marks.get(cursor.toString())
      if (mark !== undefined) { read.verify(cursor); break }
      const event = read(cursor)
      path.push({ address: cursor, event })
      cursor = predecessor(this.#memory, event, read)
    }
    let registers = mark?.registers, length = mark?.length ?? 0
    for (const entry of path.reverse()) {
      registers = advanceRegisters(this.#memory, registers, entry, read)
      length = entry.event.kind === "origin" ? 1 : length + 1
      if (length % MARK === 0) this.#mark(registers, length)
    }
    if (registers === undefined) throw new Error("execution line is empty")
    return registers
  }

  #mark(registers: Registers, length: number): void {
    this.#marks.set(registers.head.toString(), { registers, length })
    if (this.#marks.size > 4096) this.#marks.delete(this.#marks.keys().next().value!)
  }

  /** The calls a line holds open that nothing can answer: pending invocations of tools no standing binding offers and
   * no frame carries, as a line stands after a restart when a connection's tool was called and the connection ended
   * with the machine. The fold is the same, read without the law that refuses such a line, so the machine can answer
   * them itself; nothing of it is remembered. */
  orphans(head: Address, read: EventReader): readonly ToolInvocation[] {
    const projection = this.#fold(head, read, false, false)
    return [...projection.unresolved].filter(([key]) => !projection.children.has(key) && !projection.tools.has(key)).map(([, invocation]) => invocation)
  }

  /** A fold advances a copy of the projection it finds held, so the head that projection stands at stays held beside
   * the newer one: the machine's published head is read while the next one is made durable, and a projection advanced
   * in place left every reader in that window, a client's refresh on each commit of a long task among them, to replay
   * the whole root line from its origin, each session's line with it. A fold from the origin (a historic head) is not
   * kept unless asked: it would displace its computation's current projection. */
  #fold(head: Address, read: EventReader, strict: boolean, keep: boolean | "advanced"): Projection {
    try {
      const path: Line[number][] = []
      const targets = new Map<string, ContextDescriptor | undefined>()
      let cursor: Address | undefined = head
      let projection: Projection | undefined
      let held = false
      while (cursor !== undefined) {
        projection = this.#heads.get(cursor.toString())
        // A projected head is reverified as bytes through Memory; its event and
        // held content were decoded when the projection was folded.
        if (projection !== undefined) { read.verify(cursor); held = true; break }
        const event = read(cursor)
        path.push({ address: cursor, event })
        cursor = predecessor(this.#memory, event, read)
      }
      if (projection !== undefined) this.#verify(projection, read, targets, strict)
      if (held && path.length > 0) projection = projection!.clone()
      for (const entry of path.reverse()) {
        projection = this.#advance(projection, entry, read, targets)
        if (projection.length % MARK === 0) this.#mark(projection.current, projection.length)
      }
      if (projection === undefined) throw new Error("execution line is empty")
      this.#verify(projection, read, targets, strict)
      if (keep === true || keep === "advanced" && held && path.length > 0) this.#remember(projection)
      return projection
    } catch (error) {
      // A rejected suffix must never leave a partly advanced cached prefix.
      this.#heads.clear()
      this.#bases.clear()
      this.#earlier.clear()
      this.#marks.clear()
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
    // A pending call's target is read as a descriptor when it is one; a tool no binding offers and no descriptor is an
    // orphan, which recovery answers on the record. Requiring a descriptor here refused a held session projection
    // whose pending `run` named the shell tool's former definition, and the machine could not start at all (dev
    // phone, 2026-09-24: the tool's description changed, and with it its address).
    for (const [key, target] of projection.targets) if (!targets.has(key)) {
      targets.set(key, contextDescriptorAt(this.#memory, target.address))
    }
  }

  #remember(projection: Projection): void {
    const base = computationStart(projection.current).toString()
    const current = this.#bases.get(base)
    if (current !== projection) {
      const earlier = this.#earlier.get(base)
      if (earlier !== undefined && earlier !== current && earlier !== projection) this.#drop(earlier)
      if (current !== undefined) this.#earlier.set(base, current)
      this.#bases.set(base, projection)
    }
    this.#heads.set(projection.current.head.toString(), projection)
    // Eviction changes work, never meaning; every miss replays standing events.
    if (this.#heads.size > 4096) this.#forget(computationStart(this.#heads.values().next().value!.current))
  }

  #drop(projection: Projection): void {
    const key = projection.current.head.toString()
    if (this.#heads.get(key) === projection) this.#heads.delete(key)
  }

  #forget(base: Address): void {
    for (const held of [this.#bases.get(base.toString()), this.#earlier.get(base.toString())]) if (held !== undefined) this.#drop(held)
    this.#bases.delete(base.toString())
    this.#earlier.delete(base.toString())
  }

  #advance(prior: Projection | undefined, entry: Line[number], read: EventReader, targets: Map<string, ContextDescriptor | undefined>): Projection {
    const { address, event } = entry
    const current = advanceRegisters(this.#memory, prior?.current, entry, read)
    if (event.kind === "origin" || event.kind === "frame") return new Projection(current, event.kind === "origin" ? 1 : prior!.length + 1)
    if (prior === undefined) throw new Error("execution line has no origin")
    if (event.kind === "observation" && prior.status !== "ready") throw new Error(`observation requires a ready computation, received ${prior.status}`)
    if ((event.kind === "base" || event.kind === "fold") && prior.status === "waiting") throw new Error(`${event.kind === "base" ? "base change" : "a fold"} requires a ready computation or a returned computation`)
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
      // The session's own fold names it and says whether it ended. It extends the projection held at its previous
      // head, so a step costs its own events: walking each selection back to its origin made every task quadratic.
      const selected = this.#fold(event.head, read, false, true)
      const sessid = selected.current.sessid
      const origin = read(sessid)
      if (origin.kind !== "origin" || origin.parent === undefined || sessid.equals(current.sessid) || selected.current.frame !== undefined) throw new Error("session selection requires a distinct originated session")
      const key = sessid.toString()
      const previous = prior.session(key)
      if (previous === undefined ? !event.head.equals(sessid) : !extends_(this.#memory, event.head, previous.head, read)) throw new Error("session selection must extend its standing trajectory")
      const session = { sessid, head: event.head }
      if (selected.status === "terminal") { prior.live.delete(key); prior.end(session) }
      else prior.live.set(key, session)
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
