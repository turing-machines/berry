import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"
import { DecisionSession, noul, score } from "./sessions/decision-session.ts"
import { programOf, type SessionWorld } from "./sessions/session.ts"
export type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"

/** The attention decision: how loudly words the person has not seen should reach them, an urgency level and the
 * probability that they should be interrupted. */
export class AttentionDecision extends DecisionSession<Loudness> {
  parse(answers: Record<string, Json>): Loudness | undefined {
    const urgency = score(answers, "urgency"), interrupt = noul(answers, "interrupt")
    return urgency === undefined || interrupt === undefined ? undefined : { urgency, interrupt }
  }
  async onEnded(): Promise<void> { /* The notice that asked reads the loudness. */ }
}

/** The attention owner: the seed's attention program, a program of the decision class the machine runs itself,
 * asked once per reply the person has not seen, when a client asks for its notices while nobody is looking. The
 * record is the only memory, so a second client, a second page or a restart reads the same decision and never asks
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
    const make = (sessid: Address): AttentionDecision => new AttentionDecision(this.#memory, this.#world, sessid, "attention")
    try {
      const decided = this.#decided(ask.id)
      let loudness: Loudness | undefined
      if (decided !== undefined) { const session = make(decided); await session.ended(this.#timeoutMs, signal); loudness = session.answers() }
      else loudness = (await DecisionSession.decide(make, world, this.#memory, this.#target!, { id: ask.id, reply: ask.reply, kind: ask.kind, recent: [...ask.recent] }, this.#timeoutMs, signal)).answers
      this.#logger?.info("attention.decided", { id: ask.id, ...(loudness ?? { failed: true }) })
      return loudness
    } catch (error) {
      this.#logger?.warn("attention.failed", { id: ask.id, error: errorMessage(error) })
      return undefined
    }
  }

  /** The session already launched for this reply, if the record holds one: the decision's identity is the reply's. */
  #decided(id: string): Address | undefined {
    for (const session of this.#world().sessions().slice(1)) {
      const program = programOf(this.#memory, session.sessid)
      if (program === undefined || !program.target.equals(this.#target!)) continue
      const argument = new AttentionDecision(this.#memory, this.#world, session.sessid, program.name).argument()
      if (argument["id"] === id) return session.sessid
    }
    return undefined
  }
}
