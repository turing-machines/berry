import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { RoutingAsk } from "../machine.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject } from "../utils/json.ts"
import { voiceCallHistory } from "./voice-call-history.ts"
import { ClassificationSession } from "./sessions/classification-session.ts"
import type { SessionWorld } from "./sessions/session.ts"

/** `live` says whether the asking line is a voice call: there a receipt that takes seconds is heard, so the
 * classification has a bound of its own. */
type Options = Readonly<{ timeoutMs?: number; liveTimeoutMs?: number; threshold?: number; live?: (line: Address) => boolean }>
/** The slots a task stands under in one ask, as the seed's routing program names them; `new` is work of its own. */
export const ROUTE_SLOTS = ["first", "second", "third", "fourth"] as const
export const ROUTE_NEW = "new"
/** The routing's answer: the option chosen and the probability of each. */
export type RouteAnswer = Readonly<{ route: string; probabilities: Readonly<Record<string, number>> }>

/** The routing classification: which of the line's tasks a request for work goes on with, or none. */
export class RoutingClassification extends ClassificationSession<RouteAnswer> {
  parse(answers: Record<string, Json>): RouteAnswer | undefined {
    const held = answers["route"]
    if (!isJsonObject(held) || typeof held["choice"] !== "string" || !isJsonObject(held["probabilities"])) return undefined
    const probabilities: Record<string, number> = {}
    for (const [option, value] of Object.entries(held["probabilities"])) if (typeof value === "number" && Number.isFinite(value) && value >= 0) probabilities[option] = value
    return { route: held["choice"], probabilities }
  }
  async onEnded(): Promise<void> { /* The routing that asked reads the answer. */ }
}

/** The routing owner: the seed's routing program, a program of the classifier class the composition withholds from
 * the model, asked at a session program's door where a request for work goes. One ask holds every candidate, each
 * under a slot, running first, so the tasks are compared with each other and the request costs one exchange however
 * many stand; the probabilities are read over the slots that hold a task and `new` alone, and a task takes the
 * request only above the threshold, since words in the wrong task cost more than a task too many. The model decides
 * that a request is work and says what; the machine routes it, since a model told to send a refinement to a session
 * started a new task instead (desktop 2026-09-18). */
export class Routing {
  readonly #memory: Memory
  readonly #world: () => SessionWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #liveTimeoutMs: number
  readonly #live: ((line: Address) => boolean) | undefined
  readonly #threshold: number

  constructor(memory: Memory, world: () => SessionWorld, target: Address | undefined, logger?: Logger, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = options.timeoutMs ?? 20_000
    // On a call the task's receipt waits for this classification, and the voice that has said "on it" says it again
    // when the receipt is late (live probe 2026-09-19: no repeat at 0 and 2.5 s, a repeat every time at 7 s, the
    // road's own spike that day). A classification that runs past the bound leaves the request a task of its own.
    this.#liveTimeoutMs = options.liveTimeoutMs ?? 2500
    this.#live = options.live
    this.#threshold = options.threshold ?? 0.7
  }

  /** Whether this machine classifies at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  /** The session the request goes on with, or nothing: a classification that fails, names no standing slot or stays
   * under the threshold leaves the request a session of its own. */
  async choose(ask: RoutingAsk): Promise<Address | undefined> {
    if (this.#target === undefined) return undefined
    const candidates = ask.candidates.slice(0, ROUTE_SLOTS.length)
    if (candidates.length === 0) return undefined
    const answer = await this.classify(ask)
    if (answer === undefined) return undefined
    const standing = candidates.map((candidate, index) => ({ candidate, share: answer.probabilities[ROUTE_SLOTS[index]!] ?? 0 }))
    const total = standing.reduce((sum, held) => sum + held.share, answer.probabilities[ROUTE_NEW] ?? 0)
    const best = standing.reduce((held, next) => next.share > held.share ? next : held)
    const share = total > 0 ? best.share / total : 0
    const chosen = share >= this.#threshold ? best.candidate.sessid : undefined
    this.#logger?.info("routing.chosen", { line: ask.line.toString(), request: ask.request.slice(0, 80), candidates: candidates.length, route: answer.route, share, ...(chosen === undefined ? { continued: false } : { continued: true, session: chosen.toString() }) })
    return chosen
  }

  async classify(ask: RoutingAsk): Promise<RouteAnswer | undefined> {
    if (this.#target === undefined) return undefined
    try {
      const make = (sessid: Address): RoutingClassification => new RoutingClassification(this.#memory, this.#world, sessid, "routing")
      const tasks = ask.candidates.slice(0, ROUTE_SLOTS.length).map((candidate, index) => ({ slot: ROUTE_SLOTS[index]!, ...(candidate.request === undefined ? {} : { request: candidate.request }),
        // How a task ended is the view's one fact: a failed one is gone on with as an ended one is, and says it failed.
        status: candidate.status === "terminal" ? candidate.failed === undefined ? "ended" : "failed" : candidate.busy ? "working" : "waiting", ...(candidate.doing === undefined ? {} : { doing: candidate.doing }),
        // What the task holds, what it made and what it heard since: a request that goes on with a page, a file or a
        // search is told from one about another by these, and a task's subject moves with the refinements it took.
        ...(candidate.holds === undefined ? {} : { holds: [...candidate.holds] }), ...(candidate.made === undefined ? {} : { made: [...candidate.made] }), ...(candidate.heard === undefined ? {} : { heard: [...candidate.heard] }) }))
      const state = { request: ask.request, tasks, recent: this.#recent(ask.line).map(line => ({ ...line })) }
      const bound = this.#live?.(ask.line) === true ? Math.min(this.#liveTimeoutMs, this.#timeoutMs) : this.#timeoutMs
      const began = performance.now()
      const { answers } = await ClassificationSession.classify(make, this.#world(), this.#memory, this.#target, state, bound)
      // The ask stands in the log whole, as the classifier read it: a wrong route is read from what it was given.
      this.#logger?.info("routing.classified", { line: ask.line.toString(), candidates: tasks.length, request: ask.request.slice(0, 200), tasks: tasks.map(task => ({ slot: task.slot, status: task.status, request: ("request" in task ? String(task.request) : "").slice(0, 120), doing: ("doing" in task ? String(task.doing) : "").slice(0, 120),
          ...("holds" in task ? { holds: task.holds } : {}), ...("made" in task ? { made: task.made } : {}), ...("heard" in task ? { heard: task.heard } : {}) })),
        recent: state.recent.length, ms: Math.round(performance.now() - began), boundMs: bound, ...(answers === undefined ? { failed: true } : { route: answers.route, probabilities: answers.probabilities }) })
      return answers
    } catch (error) {
      this.#logger?.warn("routing.failed", { line: ask.line.toString(), request: ask.request.slice(0, 200), error: errorMessage(error).slice(0, 300) })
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
