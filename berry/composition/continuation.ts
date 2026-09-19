import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ContinuationAsk, SessionView } from "../machine.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import { voiceCallHistory } from "./voice-call-history.ts"
import { ClassificationSession, noul } from "./sessions/classification-session.ts"
import type { SessionWorld } from "./sessions/session.ts"

type DockWorld = SessionWorld
type Options = Readonly<{ timeoutMs?: number; threshold?: number }>
/** The continuation's answer for one candidate: the probability that the request goes on with that task. */
export type ContinuationAnswer = Readonly<{ continues: number }>

/** The continuation classification: whether a request for work goes on with one task the line launched. */
export class ContinuationClassification extends ClassificationSession<ContinuationAnswer> {
  parse(answers: Record<string, Json>): ContinuationAnswer | undefined {
    const continues = noul(answers, "continues")
    return continues === undefined ? undefined : { continues }
  }
  async onEnded(): Promise<void> { /* The continuation that asked reads the answer. */ }
}

/** The continuation owner: the seed's continuation program, a program of the classifier class the composition withholds from the
 * model, asked at a session program's door whether a request goes on with a session the line launched. One ask per
 * candidate, running first; the best above the threshold is the session the request lands in, none is a session of
 * its own. The model decides that a request is work and says what; the machine decides where it lives, since a
 * model told to send a refinement to a session started a new task instead (desktop 2026-09-18). */
export class Continuation {
  readonly #memory: Memory
  readonly #world: () => DockWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #threshold: number

  constructor(memory: Memory, world: () => DockWorld, target: Address | undefined, logger?: Logger, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = options.timeoutMs ?? 20_000
    this.#threshold = options.threshold ?? 0.7
  }

  /** Whether this machine classifies at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  /** The session the request goes on with, or nothing: each candidate asked in turn, the first that clears the
   * threshold taken (running sessions come first), the rest left unasked. */
  async choose(ask: ContinuationAsk): Promise<Address | undefined> {
    if (this.#target === undefined) return undefined
    const recent = this.#recent(ask.line)
    let best: Readonly<{ session: Address; continues: number }> | undefined
    for (const candidate of ask.candidates) {
      const decision = await this.classify(ask.request, candidate, recent)
      if (decision === undefined) continue
      if (best === undefined || decision.continues > best.continues) best = { session: candidate.sessid, continues: decision.continues }
      if (decision.continues >= this.#threshold) break
    }
    const chosen = best !== undefined && best.continues >= this.#threshold ? best.session : undefined
    this.#logger?.info("continuation.chosen", { line: ask.line.toString(), request: ask.request.slice(0, 80), candidates: ask.candidates.length, ...(best === undefined ? {} : { best: best.continues }), ...(chosen === undefined ? { continued: false } : { continued: true, session: chosen.toString() }) })
    return chosen
  }

  async classify(request: string, candidate: SessionView, recent: readonly Readonly<{ role: string; text: string }>[]): Promise<ContinuationAnswer | undefined> {
    if (this.#target === undefined) return undefined
    try {
      const make = (sessid: Address): ContinuationClassification => new ContinuationClassification(this.#memory, this.#world, sessid, "continuation")
      const state = { request, task: { ...(candidate.request === undefined ? {} : { request: candidate.request }), status: candidate.status === "terminal" ? "ended" : candidate.busy ? "working" : "waiting", ...(candidate.doing === undefined ? {} : { doing: candidate.doing }) }, recent: recent.map(line => ({ ...line })) }
      const { answers: decision } = await ClassificationSession.classify(make, this.#world(), this.#memory, this.#target, state, this.#timeoutMs)
      this.#logger?.info("continuation.classified", { candidate: candidate.sessid.toString(), ...(decision ?? { failed: true }) })
      return decision
    } catch (error) {
      this.#logger?.warn("continuation.failed", { candidate: candidate.sessid.toString(), error: errorMessage(error) })
      return undefined
    }
  }

  /** The newest lines of the exchange on the asking line, as the record shows them. */
  #recent(line: Address): readonly Readonly<{ role: string; text: string }>[] {
    try {
      const head = this.#world().sessions().find(session => session.sessid.equals(line))?.head
      return head === undefined ? [] : voiceCallHistory(this.#memory, head, () => false).messages.slice(-6).map(message => ({ role: message.role, text: message.text.slice(0, 300) }))
    } catch { return [] }
  }
}
