import type { Address } from "../../memory/address.ts"
import type { Memory } from "../../memory/memory.ts"
import type { SessionView } from "../../machine.ts"
import { contextDescriptorAt } from "../../processor/context-descriptor.ts"
import { decodeContent, readEvent, type Event, type InputOptions } from "../../processor/record.ts"
import { sessionAsked, titled } from "../../processor/session-view.ts"
import type { InputContent } from "../../processor/processor.ts"
import { decodeJson, isJsonObject, type Json } from "../../utils/json.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import type { World } from "../../world/world.ts"
import type { EndingContext } from "./ending-context.ts"

import type { SessionKind } from "../../world/session.ts"
export type { SessionKind } from "../../world/session.ts"

/** What a session ended with: words, for a program that generates; data, for one that classifies; and beside a
 * task's words, what the completion check could not confirm of them when it admitted them all the same. */
export type Ending = Readonly<{ words?: string; data?: Json; unconfirmed?: readonly string[] }>

/** The world as a session sees it: enough to be launched, to wait, to be read and to be spoken to. */
export type SessionWorld = Pick<World, "sessions" | "sessionsView" | "launch" | "subscribe" | "acceptTo" | "identityOf" | "publish" | "head" | "interrupt">

/** Who interrupts a session: the person, by a client's Stop, or a line on their word, by its reference. */
export type InterruptCause = Readonly<{ by: string; reason?: string }>

/** A session that is not interrupted says why, in words its asker can read. */
export class InterruptRefused extends Error {}

/** A session is a process of the machine: a computation with a line of its own in the record, launched from a
 * program on a model of its class, taking inputs on its line and ending in words or data. What differs by kind is
 * where the ending goes and whether the person's clients list it. */
export interface Session {
  readonly sessid: Address
  readonly kind: SessionKind
  /** The program's name in the seed. */
  readonly program: string
  /** Never listed to a model or a person: the machine's own classifications and summaries. */
  readonly hidden: boolean
  /** Held open from outside the machine, whose holder ends it: the machine's input clock never does. */
  readonly held: boolean
  status(): "ready" | "waiting" | "terminal" | undefined
  view(): SessionView | undefined
  /** The computation that launched this session, when one did. */
  launcher(): Address | undefined
  /** Words for this session's line: a refinement, an answer, a delivery. */
  input(content: InputContent, options?: InputOptions): Promise<Address>
  /** Wait until the session has ended, within a bound. */
  ended(timeoutMs: number, signal?: AbortSignal): Promise<void>
  /** What the session ended with, once it has. */
  ending(): Ending | undefined
  /** The one road that stops a session's work, the person's Stop, a task's and a line's word alike: what it means
   * is the kind's, a chat resting until the next words, a task ending cancelled, a call refusing. */
  interrupt(cause?: InterruptCause): Promise<boolean>
}

/** The mechanisms every session shares, over the world's roads: waiting for the ending, reading it, speaking to the
 * line, reading the argument and the launcher from the record. What a kind does with its ending is the child's. */
export abstract class BaseSession implements Session {
  abstract readonly kind: SessionKind
  abstract readonly hidden: boolean
  readonly held: boolean = false
  /** What the kind does with its ending: the flow's next step, decided by the child, run by the registry once. */
  abstract onEnded(context: EndingContext): Promise<void>

  protected readonly memory: Memory
  protected readonly world: () => SessionWorld
  readonly sessid: Address
  readonly program: string

  constructor(memory: Memory, world: () => SessionWorld, sessid: Address, program: string) {
    this.memory = memory
    this.world = world
    this.sessid = sessid
    this.program = program
  }

  status(): "ready" | "waiting" | "terminal" | undefined {
    try { return this.world().sessions().find(session => session.sessid.equals(this.sessid))?.status } catch { return undefined }
  }

  view(): SessionView | undefined {
    try { return this.world().sessionsView({ ended: true }).find(session => session.sessid.equals(this.sessid)) } catch { return undefined }
  }

  /** The head of this session's line as the world lists it now. */
  head(): Address | undefined {
    try { return this.world().sessions().find(session => session.sessid.equals(this.sessid))?.head } catch { return undefined }
  }

  launcher(): Address | undefined {
    try {
      const origin = readEvent(this.memory, this.sessid)
      return origin.kind === "origin" && origin.parent !== undefined ? this.world().identityOf(origin.parent) : undefined
    } catch { return undefined }
  }

  /** The argument the session was launched with, as JSON; nothing when it is not an object. */
  argument(): Record<string, Json> { return argumentOf(this.memory, this.sessid) }

  input(content: InputContent, options: InputOptions = {}): Promise<Address> {
    return this.world().acceptTo(this.sessid, content, options)
  }

  /** A kind that says nothing else is not interrupted: the machine's own sessions end by themselves. */
  interrupt(_cause?: InterruptCause): Promise<boolean> {
    return Promise.reject(new InterruptRefused(`a ${this.kind} session is the machine's own and is not interrupted`))
  }

  ended(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const world = this.world()
    const terminal = (): boolean => this.status() === "terminal"
    if (terminal()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = (): void => { clearTimeout(timer); unsubscribe(); signal?.removeEventListener("abort", abort) }
      const abort = (): void => { done(); reject(new Error("the wait for the session's ending was withdrawn")) }
      const timer = setTimeout(() => { done(); reject(new Error(`the session did not end within ${timeoutMs} ms`)) }, timeoutMs)
      const unsubscribe = world.subscribe(() => { if (terminal()) { done(); resolve() } })
      signal?.addEventListener("abort", abort, { once: true })
      if (terminal()) { done(); resolve() }
    })
  }

  ending(): Ending | undefined {
    if (this.status() !== "terminal") return undefined
    const words = this.words(), head = this.head()
    const unconfirmed = head === undefined ? undefined : returnAt(this.memory, head)?.unconfirmed
    return { ...(words === undefined ? {} : { words }), ...(unconfirmed === undefined ? {} : { unconfirmed }) }
  }

  /** The words the session returned, once it has ended; nothing before or without any. */
  protected words(): string | undefined {
    const head = this.head()
    return head === undefined || this.status() !== "terminal" ? undefined : returnedWords(this.memory, head)
  }

  /** What a session's ending is when it is data: its words read as JSON, the answers of a classification. */
  protected data(): Json | undefined {
    const words = this.words()
    if (words === undefined) return undefined
    try { return parseJson(words, { repair: false }) as Json } catch { return undefined }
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
 * neither stands, and the reader names the program. */
export const titleOf = (memory: Pick<Memory, "get">, sessid: Address): string | undefined => {
  const request = argumentOf(memory, sessid)["request"]
  return titled({ asked: sessionAsked(memory, sessid), request: typeof request === "string" ? request : undefined })
}

/** The program a session runs, by name, from its origin. */
export const programOf = (memory: Pick<Memory, "get">, sessid: Address): Readonly<{ target: Address; name: string }> | undefined => {
  try {
    const origin = readEvent(memory, sessid)
    if (origin.kind !== "origin") return undefined
    const descriptor = contextDescriptorAt(memory, origin.target)
    return descriptor === undefined ? undefined : { target: origin.target, name: descriptor.name }
  } catch { return undefined }
}
