import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"
import { ClassificationSession, noul, score } from "./sessions/classification-session.ts"
import { programOf, type SessionWorld } from "./sessions/session.ts"
export type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"

/** The attention classification: how loudly words the person has not seen should reach them, an urgency level and the
 * probability that they should be interrupted. */
export class AttentionClassification extends ClassificationSession<Loudness> {
  parse(answers: Record<string, Json>): Loudness | undefined {
    const urgency = score(answers, "urgency"), interrupt = noul(answers, "interrupt")
    return urgency === undefined || interrupt === undefined ? undefined : { urgency, interrupt }
  }
  async onEnded(): Promise<void> { /* The notice that asked reads the loudness. */ }
}

/** The attention owner: the seed's attention program, a program of the classifier class the machine runs itself,
 * asked once per reply the person has not seen, when a client asks for its notices while nobody is looking. The
 * record is the only memory, so a second client, a second page or a restart reads the same classification and never asks
 * twice. */
export class Attention implements AttentionPort {
  readonly #memory: Memory
  readonly #world: () => SessionWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #pending = new Map<string, Promise<Loudness | undefined>>()

  constructor(memory: Memory, world: () => SessionWorld, target: Address | undefined, logger?: Logger, timeoutMs = 8000) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = timeoutMs
  }

  /** Whether this machine classifies at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  async classify(ask: AttentionAsk, signal?: AbortSignal): Promise<Loudness | undefined> {
    if (this.#target === undefined) return undefined
    const held = this.#pending.get(ask.id)
    if (held !== undefined) return held
    const decision = this.#classify(ask, signal).finally(() => { this.#pending.delete(ask.id) })
    this.#pending.set(ask.id, decision)
    return decision
  }

  async #classify(ask: AttentionAsk, signal?: AbortSignal): Promise<Loudness | undefined> {
    const world = this.#world()
    const make = (sessid: Address): AttentionClassification => new AttentionClassification(this.#memory, this.#world, sessid, "attention")
    try {
      const classified = this.#classified(ask.id)
      let loudness: Loudness | undefined
      if (classified !== undefined) { const session = make(classified); await session.ended(this.#timeoutMs, signal); loudness = session.answers() }
      else loudness = (await ClassificationSession.classify(make, world, this.#memory, this.#target!, { id: ask.id, reply: ask.reply, kind: ask.kind, recent: [...ask.recent] }, this.#timeoutMs, signal)).answers
      this.#logger?.info("attention.classified", { id: ask.id, ...(loudness ?? { failed: true }) })
      return loudness
    } catch (error) {
      this.#logger?.warn("attention.failed", { id: ask.id, error: errorMessage(error) })
      return undefined
    }
  }

  /** The session already launched for this reply, if the record holds one: the classification's identity is the reply's. */
  #classified(id: string): Address | undefined {
    for (const session of this.#world().sessions().slice(1)) {
      const program = programOf(this.#memory, session.sessid)
      if (program === undefined || !program.target.equals(this.#target!)) continue
      const argument = new AttentionClassification(this.#memory, this.#world, session.sessid, program.name).argument()
      if (argument["id"] === id) return session.sessid
    }
    return undefined
  }
}
