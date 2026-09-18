import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import { returnedText } from "./sessions.ts"
import type { World } from "../world/world.ts"

import type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"
export type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"

type AttentionWorld = Pick<World, "sessions" | "launch" | "subscribe">

/** The attention owner: the seed's attention program, a program of the decision class the composition withholds from
 * the model, launched as a session of its own once per reply the person has not seen, when a client asks for its
 * notices while nobody is looking. Its ending is data, never words, so the sessions owner leaves it alone; the record
 * is the only memory, so a second client, a second page or a restart reads the same decision and never asks twice. */
export class Attention implements AttentionPort {
  readonly #memory: Memory
  readonly #world: () => AttentionWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #pending = new Map<string, Promise<Loudness | undefined>>()

  constructor(memory: Memory, world: () => AttentionWorld, target: Address | undefined, logger?: Logger, timeoutMs = 8000) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = timeoutMs
  }

  /** Whether this machine decides at all: the seed offers the program and the catalog binds a decision row to it. */
  get offered(): boolean { return this.#target !== undefined }

  async decide(ask: AttentionAsk, signal?: AbortSignal): Promise<Loudness | undefined> {
    if (this.#target === undefined) return undefined
    const held = this.#pending.get(ask.id)
    if (held !== undefined) return held
    const decision = this.#decide(ask, signal).finally(() => { this.#pending.delete(ask.id) })
    this.#pending.set(ask.id, decision)
    return decision
  }

  async #decide(ask: AttentionAsk, signal?: AbortSignal): Promise<Loudness | undefined> {
    const world = this.#world()
    let sessid = this.#decided(ask.id)
    try {
      if (sessid === undefined) sessid = await world.launch(this.#target!, appendValue(this.#memory, { id: ask.id, reply: ask.reply, kind: ask.kind, recent: ask.recent }))
      await this.#ended(sessid, signal)
      const loudness = this.#loudness(sessid)
      this.#logger?.info("attention.decided", { id: ask.id, ...(loudness ?? { failed: true }) })
      return loudness
    } catch (error) {
      this.#logger?.warn("attention.failed", { id: ask.id, error: errorMessage(error) })
      return undefined
    }
  }

  /** The session already launched for this reply, if the record holds one. */
  #decided(id: string): Address | undefined {
    for (const session of this.#world().sessions().slice(1)) {
      let origin
      try { origin = readEvent(this.#memory, session.sessid) } catch { continue }
      if (origin.kind !== "origin" || !origin.target.equals(this.#target!)) continue
      try {
        const argument = decodeJson(this.#memory.get(origin.argument)!.data())
        if (isJsonObject(argument) && argument["id"] === id) return session.sessid
      } catch { continue }
    }
    return undefined
  }

  #ended(sessid: Address, signal?: AbortSignal): Promise<void> {
    const world = this.#world()
    const terminal = (): boolean => world.sessions().some(session => session.sessid.equals(sessid) && session.status === "terminal")
    if (terminal()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = (): void => { clearTimeout(timer); unsubscribe(); signal?.removeEventListener("abort", abort) }
      const abort = (): void => { done(); reject(new Error("the client left before the decision")) }
      const timer = setTimeout(() => { done(); reject(new Error(`the decision did not end within ${this.#timeoutMs} ms`)) }, this.#timeoutMs)
      const unsubscribe = world.subscribe(() => { if (terminal()) { done(); resolve() } })
      signal?.addEventListener("abort", abort, { once: true })
      if (terminal()) { done(); resolve() }
    })
  }

  /** The answers as the session returned them: the frame's words spelling the answers, read as the contract's data. */
  #loudness(sessid: Address): Loudness | undefined {
    const session = this.#world().sessions().find(held => held.sessid.equals(sessid))
    if (session === undefined) return undefined
    const text = returnedText(this.#memory, session.head)
    if (text === undefined) return undefined
    let answers: unknown
    try { answers = parseJson(text, { repair: false }) } catch { return undefined }
    if (!isJsonObject(answers)) return undefined
    const urgency = answers["urgency"], interrupt = answers["interrupt"]
    if (!isJsonObject(urgency) || typeof urgency["score"] !== "number" || !isJsonObject(interrupt) || typeof interrupt["noul"] !== "number") return undefined
    return { urgency: urgency["score"], interrupt: interrupt["noul"] }
  }
}

/** The program a world's session runs, by name, for the owners that leave a decision's ending to whoever asked. */
export const programNameOf = (memory: Pick<Memory, "get">, target: Address): string | undefined => contextDescriptorAt(memory, target)?.name
