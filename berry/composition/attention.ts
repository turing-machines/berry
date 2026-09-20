import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"
import { answers, classify, noul, score } from "./classification.ts"
import { IndependentExecution, argumentOf, routineOf, type ExecutionWorld } from "./execution.ts"
export type { AttentionAsk, AttentionPort, Loudness } from "../world/attention.ts"

/** The attention classification: how loudly words the person has not seen should reach them, an urgency level and the
 * probability that they should be interrupted. */
const attentionAnswer = (answers: Record<string, Json>): Loudness | undefined => {
  const urgency = score(answers, "urgency"), interrupt = noul(answers, "interrupt")
  return urgency === undefined || interrupt === undefined ? undefined : { urgency, interrupt }
}

/** The attention owner: the seed's attention program, a program of the classifier class the machine runs itself,
 * asked once per reply the person has not seen, when a client asks for its notices while nobody is looking. The
 * record is the only memory, so a second client, a second page or a restart reads the same classification and never asks
 * twice. */
export class Attention implements AttentionPort {
  readonly #memory: Memory
  readonly #world: () => ExecutionWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #pending = new Map<string, Promise<Loudness | undefined>>()

  constructor(memory: Memory, world: () => ExecutionWorld, target: Address | undefined, logger?: Logger, timeoutMs = 8000) {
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
    try {
      const classified = this.#classified(ask.id)
      let loudness: Loudness | undefined
      if (classified !== undefined) { const session = new IndependentExecution(this.#memory, this.#world, classified); await session.ended(this.#timeoutMs, signal); loudness = answers(session, attentionAnswer) }
      else loudness = await classify(this.#memory, world, this.#target!, { id: ask.id, reply: ask.reply, kind: ask.kind, recent: [...ask.recent] }, attentionAnswer, this.#timeoutMs, signal)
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
      const program = routineOf(this.#memory, session.sessid)
      if (program === undefined || !program.target.equals(this.#target!)) continue
      const argument = argumentOf(this.#memory, session.sessid)
      if (argument["id"] === id) return session.sessid
    }
    return undefined
  }
}
