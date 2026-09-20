import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { SessionView } from "../machine.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeContent, readEvent, type Event, type InputOptions } from "../processor/record.ts"
import { sessionAsked, titled } from "../processor/session-view.ts"
import type { InputContent } from "../processor/processor.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { World } from "../world/world.ts"

/** The addressed return is authoritative. Text and JSON are projections independent of the model protocol. */
export type Ending = Readonly<{ value: Address; words?: string; data?: Json; unconfirmed?: readonly string[] }>

/** The world as a session sees it: enough to be launched, to wait, to be read and to be spoken to. */
export type ExecutionWorld = Pick<World, "sessions" | "sessionsView" | "launch" | "subscribe" | "acceptTo" | "identityOf" | "publish" | "head" | "interrupt">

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

  get routine(): string { return routineOf(this.#memory, this.sessid)?.name ?? this.sessid.toString() }

  status(): "ready" | "waiting" | "terminal" | undefined {
    return this.#world().sessions().find(session => session.sessid.equals(this.sessid))?.status
  }

  view(): SessionView | undefined {
    return this.#world().sessionsView({ ended: true }).find(session => session.sessid.equals(this.sessid))
  }

  /** The head of this session's line as the world lists it now. */
  head(): Address | undefined {
    return this.#world().sessions().find(session => session.sessid.equals(this.sessid))?.head
  }

  launcher(): Address | undefined {
    try {
      const origin = readEvent(this.#memory, this.sessid)
      return origin.kind === "origin" && origin.parent !== undefined ? this.#world().identityOf(origin.parent) : undefined
    } catch { return undefined }
  }

  argument(): Json {
    const origin = readEvent(this.#memory, this.sessid)
    if (origin.kind !== "origin") throw new Error("an independent execution starts at an origin")
    return decodeJson(this.#memory.get(origin.argument)!.data())
  }

  input(content: InputContent, options: InputOptions = {}): Promise<Address> {
    return this.#world().acceptTo(this.sessid, content, options)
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
    const words = returnedWords(this.#memory, head!)
    let data: Json | undefined
    try {
      const parts = decodeContent(this.#memory.get(returned.value)!)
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
    cursor = "predecessor" in event ? event.predecessor : undefined
  }
  return undefined
}

/** The words a returned computation ended with, or nothing when it ended without any. */
export const returnedWords = (memory: Memory, head: Address): string | undefined => {
  const returned = returnAt(memory, head)
  const block = returned === undefined ? undefined : memory.get(returned.value)
  if (block === undefined) return undefined
  try {
    const text = decodeContent(block).flatMap(part => part.kind === "text" ? [part.text] : []).join("\n").trim()
    return text === "" ? undefined : text
  } catch { return undefined }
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

/** A session's title as every reader of the record spells it, a chip, an ending's link, a log line: the one view's
 * rule, the person's own words where the launch binds them, else the request its argument carries; nothing when
 * neither stands, and the reader names the routine. */
export const titleOf = (memory: Pick<Memory, "get">, sessid: Address): string | undefined => {
  const request = argumentOf(memory, sessid)["request"]
  return titled({ asked: sessionAsked(memory, sessid), request: typeof request === "string" ? request : undefined })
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
