import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeContent, readEvent, type Event } from "../processor/record.ts"
import { sessionTitle } from "../processor/session-view.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { World } from "../world/world.ts"

/** The addressed return is authoritative. Text and JSON are projections independent of the model protocol. */
export type Ending = Readonly<{ value: Address; words?: string; data?: Json; unconfirmed?: readonly string[] }>

/** The world as a session sees it: enough to be launched, to wait, to be read and to be spoken to. */
export type ExecutionWorld = Pick<World, "sessions" | "execution" | "launch" | "subscribe" | "publish" | "head" | "interrupt">

/** Who interrupts a session: the person, by a client's Stop, or a line on their word, by its reference. */
export type InterruptCause = Readonly<{ by: string; reason?: string }>

const waitBound = (timeoutMs: number): void => {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new Error("execution wait must have a positive timer bound")
}

/** A disposable handle to one independent computation. Machine owns its state and lifetime.
 * No model class, assistant role, presentation or completion callback changes execution semantics. */
export class IndependentExecution {
  readonly #memory: Memory
  readonly #world: () => ExecutionWorld
  readonly sessid: Address

  constructor(memory: Memory, world: () => ExecutionWorld, sessid: Address) {
    this.#memory = memory
    this.#world = world
    this.sessid = sessid
  }

  // Located by identity: a waiter checks on every graph change, and listing
  // every session the record ever held made each check grow with the machine's age.
  status(): "ready" | "waiting" | "terminal" | undefined {
    return this.#world().execution(this.sessid)?.status
  }

  /** The head of this session's line as the world selects it now. */
  head(): Address | undefined {
    return this.#world().execution(this.sessid)?.registers.head
  }

  argument(): Json {
    const origin = readEvent(this.#memory, this.sessid)
    if (origin.kind !== "origin") throw new Error("an independent execution starts at an origin")
    return decodeJson(this.#memory.get(origin.argument)!.data())
  }

  interrupt(cause?: InterruptCause): Promise<boolean> {
    return this.#world().interrupt(this.sessid, cause)
  }

  ended(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    waitBound(timeoutMs)
    const world = this.#world()
    const terminal = (): boolean => this.status() === "terminal"
    if (terminal()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      let unsubscribe = (): void => {}
      let settled = false
      const done = (): void => { settled = true; clearTimeout(timer); unsubscribe(); signal?.removeEventListener("abort", abort) }
      const abort = (): void => { done(); reject(signal?.reason ?? new Error("the wait for the execution was withdrawn")) }
      const timer = setTimeout(() => { done(); reject(new Error(`the session did not end within ${timeoutMs} ms`)) }, timeoutMs)
      const check = (): void => {
        try { if (terminal()) { done(); resolve() } }
        catch (error) { done(); reject(error) }
      }
      try { unsubscribe = world.subscribe(check) }
      catch (error) { done(); reject(error); return }
      if (settled) { unsubscribe(); return }
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
      else check()
    })
  }

  ending(): Ending | undefined {
    if (this.status() !== "terminal") return undefined
    const head = this.head()
    const returned = head === undefined ? undefined : returnAt(this.#memory, head)
    if (returned === undefined) return undefined
    let words: string | undefined, data: Json | undefined
    try {
      const parts = decodeContent(this.#memory.get(returned.value)!)
      words = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n").trim() || undefined
      const part = parts.length === 1 ? parts[0] : undefined
      if (part?.kind === "data" && part.mediaType === "application/json") data = decodeJson(this.#memory.get(part.address)!.data())
      else if (words !== undefined) data = parseJson(words, { repair: false }) as Json
    } catch { /* A return need not be JSON. Its value remains available unchanged. */ }
    return { value: returned.value, ...(words === undefined ? {} : { words }), ...(data === undefined ? {} : { data }), ...(returned.unconfirmed === undefined ? {} : { unconfirmed: returned.unconfirmed }) }
  }
}

/** Host-owned bounded invocation. Abandoning its wait cancels the execution, even when a provider ignores abort. */
export const executeIndependent = async (memory: Memory, world: ExecutionWorld, target: Address, argument: Json, timeoutMs: number, signal?: AbortSignal): Promise<IndependentExecution> => {
  signal?.throwIfAborted()
  waitBound(timeoutMs)
  const sessid = await world.launch(target, appendValue(memory, argument))
  const execution = new IndependentExecution(memory, () => world, sessid)
  try {
    await execution.ended(timeoutMs, signal)
    signal?.throwIfAborted()
    return execution
  } catch (error) {
    void execution.interrupt().catch(() => undefined)
    throw error
  }
}

/** The return a computation ended with, within reach of its head. */
const returnAt = (memory: Memory, head: Address): Extract<Event, { kind: "return" }> | undefined => {
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < 256; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "return") return event
    if (event.kind === "origin" || event.kind === "frame") return undefined
    cursor = event.predecessor
  }
  return undefined
}

/** The argument a session was launched with, as JSON, read from its origin; nothing when it is not an object. */
export const argumentOf = (memory: Pick<Memory, "get">, sessid: Address): Record<string, Json> => {
  try {
    const origin = readEvent(memory, sessid)
    if (origin.kind !== "origin") return {}
    const value = decodeJson(memory.get(origin.argument)!.data())
    return isJsonObject(value) ? value : {}
  } catch { return {} }
}

/** The invocation owns its display name. An unnamed invocation displays its routine's name. */
export const titleOf = (memory: Pick<Memory, "get">, sessid: Address): string | undefined => {
  const origin = readEvent(memory, sessid)
  return origin.kind === "origin" ? sessionTitle(memory, origin.argument) : undefined
}

/** The routine a session runs, by name, from its origin. */
export const routineOf = (memory: Pick<Memory, "get">, sessid: Address): Readonly<{ target: Address; name: string }> | undefined => {
  try {
    const origin = readEvent(memory, sessid)
    if (origin.kind !== "origin") return undefined
    const descriptor = contextDescriptorAt(memory, origin.target)
    return descriptor === undefined ? undefined : { target: origin.target, name: descriptor.name }
  } catch { return undefined }
}

type Origin = Readonly<{ target?: Address; name?: string; id?: Json }>
const origins = new WeakMap<object, Map<string, Origin>>()

/** What a session's origin fixes: its routine and its argument's `id`. Origins are immutable, so each is read once
 * per Memory and a lookup over the record is a pass over identities, never over their blocks. */
const originOf = (memory: Pick<Memory, "get">, sessid: Address): Origin => {
  let known = origins.get(memory)
  if (known === undefined) origins.set(memory, known = new Map())
  const key = sessid.toString()
  let facts = known.get(key)
  if (facts === undefined) {
    const routine = routineOf(memory, sessid), id = argumentOf(memory, sessid).id
    facts = { ...(routine === undefined ? {} : { target: routine.target, name: routine.name }), ...(id === undefined ? {} : { id }) }
    known.set(key, facts)
  }
  return facts
}

/** A session's routine name, from the cached origin facts. */
export const routineNameOf = (memory: Pick<Memory, "get">, sessid: Address): string | undefined => originOf(memory, sessid).name

/** The sessions, live and ended, launched with one argument identity for one routine (by target, or by name across
 * recompiled seeds): a host's resumed or superseded work. Live ones come first, then the latest endings. */
export const executionsOf = (memory: Pick<Memory, "get">, world: Pick<ExecutionWorld, "sessions">, routine: Readonly<{ target: Address } | { name: string }>, id: Json) =>
  world.sessions({ ended: true }).slice(1).filter(session => {
    const facts = originOf(memory, session.sessid)
    return facts.id === id && ("target" in routine ? facts.target?.equals(routine.target) === true : facts.name === routine.name)
  })
