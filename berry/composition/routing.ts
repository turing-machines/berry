import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { InvocationRoute, SessionView } from "../machine.ts"
import type { World } from "../world/world.ts"
import { readEvent, isInvocation } from "../processor/record.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { appendValue, type ToolInvocation } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import type { Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { voiceCallHistory } from "./voice-call-history.ts"
import { classify } from "./classification.ts"
import { argumentOf, type ExecutionWorld } from "./execution.ts"

export type RoutingAsk = Readonly<{ line: Address; request: string; candidates: readonly SessionView[] }>
type RoutingWorld = ExecutionWorld & Pick<World, "sessionsView" | "identityOf" | "tool">

/** Whether a routine takes `continues` in its argument: a session of it that ended goes on in a new one. */
const continuable = (parameters: Json): boolean => {
  if (!isJsonObject(parameters)) return false
  const properties = parameters["properties"]
  if (isJsonObject(properties) && "continues" in properties) return true
  return parameters["additionalProperties"] === true
}

/** `live` says whether the asking line is a voice call: there a receipt that takes seconds is heard, so the
 * classification has a bound of its own. */
type Options = Readonly<{ timeoutMs?: number; liveTimeoutMs?: number; threshold?: number; live?: (line: Address) => boolean }>
/** The slots a task stands under in one ask, as the seed's routing routine names them; `new` is work of its own. */
export const ROUTE_SLOTS = ["first", "second", "third", "fourth"] as const
export const ROUTE_NEW = "new"
/** The routing's answer: the option chosen and the probability of each. */
export type RouteAnswer = Readonly<{ route: string; probabilities: Readonly<Record<string, number>> }>

/** A call's argument as the object it holds, empty when it holds none. */
const valueAt = (memory: Memory, argument: Address): Record<string, Json> => {
  try { const value = decodeJson(memory.get(argument)!.data()); return isJsonObject(value) ? { ...value } : {} } catch { return {} }
}

/** Which of this machine's tasks a request continues, or none. */
const routeAnswer = (answers: Record<string, Json>): RouteAnswer | undefined => {
  const held = answers["route"]
  if (!isJsonObject(held) || typeof held["choice"] !== "string" || !isJsonObject(held["probabilities"])) return undefined
  const probabilities: Record<string, number> = {}
  for (const [option, value] of Object.entries(held["probabilities"])) if (typeof value === "number" && Number.isFinite(value) && value >= 0) probabilities[option] = value
  return { route: held["choice"], probabilities }
}

/** The routing owner: the seed's routing routine, a routine of the classifier class the composition withholds from
 * the model, asked at a session routine's door where a request for work goes. One ask holds every candidate, each
 * under a slot, running first, so the tasks are compared with each other and the request costs one exchange however
 * many stand; the probabilities are read over the slots that hold a task and `new` alone, and a task takes the
 * request only above the threshold, since words in the wrong task cost more than a task too many: below it the
 * request is work of its own. The model decides that a request is work and says what; the machine routes it, since a
 * model told to send a refinement to a session started a new task instead (desktop 2026-09-18). An answered
 * classifier never refuses: the chat may not choose a destination, so a refusal for doubt had no exit (Stan staging
 * trace 2026-09-23: four `task` calls refused at shares 0.61–0.69 after the person asked for a page, the chat fell
 * back to a download link and told the person the routing was broken). */
export class Routing {
  readonly #memory: Memory
  readonly #world: () => RoutingWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #liveTimeoutMs: number
  readonly #live: ((line: Address) => boolean) | undefined
  readonly #threshold: number

  constructor(memory: Memory, world: () => RoutingWorld, target: Address | undefined, logger?: Logger, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = options.timeoutMs ?? 20_000
    // On a call the task's receipt waits for this classification, and the voice that has said "on it" says it again
    // when the receipt is late. Expiry refuses the invocation; it never means "new task".
    this.#liveTimeoutMs = options.liveTimeoutMs ?? 2500
    this.#live = options.live
    this.#threshold = options.threshold ?? 0.7
  }

  /** Whether this machine classifies at all: the seed offers the routine and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  /** Match work across the machine. An explicit continuation needs no classifier;
   * otherwise compare running sessions and the two newest completed ones. */
  async plan(invocation: ToolInvocation): Promise<InvocationRoute> {
    const { tool: target, argument } = invocation
    let request: string, continues: string | undefined
    try {
      const value = decodeJson(this.#memory.get(argument)!.data())
      if (!isJsonObject(value) || typeof value["request"] !== "string" || value["request"].trim() === "") return { how: "not_a_request" }
      request = value["request"]
      continues = typeof value["continues"] === "string" ? value["continues"] : undefined
    } catch { return { how: "not_a_request" } }
    let line: Address
    try { line = this.#world().identityOf(invocation.request) } catch { return { how: "not_a_request" } }
    // A generation that asks for work and interrupts a task in one batch means the work for anywhere but that task:
    // the calls of a batch run in no order, and a request routed into a session the same batch cuts dies with it
    // (living model 2026-09-19: a misheard request's correction rode into the wrong task, which was then interrupted).
    const interrupted = this.#interruptedBy(invocation.request)
    const own = this.#world().sessionsView({ ended: true }).filter(session => {
      const origin = readEvent(this.#memory, session.sessid)
      return origin.kind === "origin" && origin.target.equals(target) && !session.sessid.equals(line)
      && !interrupted.some(spelled => session.sessid.toString().startsWith(spelled))
    })
    if (continues !== undefined) {
      // The request names the session it goes on with: a running one takes the words at once, no classifier asked
      // (a model told of `continues` for an ended task names a running one too); an ended one goes on as the launch
      // with `continues` always did, its new session reading the old line.
      let spelled = continues.replace(/^sha256:/, "")
      if (spelled.length === 64) {
        try { spelled = this.#world().identityOf(Address.parse(spelled)).toString() } catch { /* A non-execution reference cannot select a session. */ }
      }
      const named = spelled.length >= 12 ? own.find(session => session.sessid.toString().startsWith(spelled)) : undefined
      if (named !== undefined) return { how: named.status === "terminal" ? "continues_ended" : "continues_running", continued: { session: named.sessid, content: [{ kind: "text", text: request }] } }
      // An unknown continuation does not determine a destination: ask the classifier.
    }
    if (this.#target === undefined) return { how: "no_routing" }
    // A task the person interrupted is no place for a request to go on: they turned it down. A task that failed
    // stays one: "run it again" goes on from what it made and read, as with a task that returned.
    const candidates = [...own.filter(session => session.status !== "terminal"), ...own.filter(session => session.status === "terminal" && session.cancelled === undefined).slice(-2).reverse()]
    if (candidates.length === 0) return { how: "no_candidates" }
    const session = await this.choose({ line, request, candidates })
    return session === undefined ? { how: "classified_new" } : { how: "classified_continue", continued: { session, content: [{ kind: "text", text: request }] } }
  }

  /** The sessions a generation's own batch interrupts, as it spelled them: read from the batch's `interrupt` calls. */
  #interruptedBy(request: Address): readonly string[] {
    const tool = this.#world().tool("interrupt")
    if (tool === undefined) return []
    try {
      const event = readEvent(this.#memory, request)
      if (event.kind !== "output") return []
      return event.items.flatMap(item => {
        if (!isInvocation(item) || !item.tool.equals(tool)) return []
        const value = decodeJson(this.#memory.get(item.argument)!.data())
        const spelled = isJsonObject(value) && typeof value["session"] === "string" ? value["session"].replace(/^sha256:/, "") : ""
        return spelled.length >= 12 ? [spelled] : []
      })
    } catch { return [] }
  }

  /** Assistant continuation is ordinary argument data, never a reserved runtime field. A task's subject is its latest
   * request: a relaunch the routing chose takes the routed call's own argument, its request, title and context, and
   * names the ended line in `continues`, so every reader of the argument (the title, the routing's candidates, the
   * completion check) reads what is asked now. Copied from the first session instead, the chain of three kebab tasks
   * carried the first request word for word and the check judged the answer to the third against it: `unanswered`
   * ≈0.8 sixty-three times (Stan staging trace 2026-09-23). Without a routed call (a message sent to an ended
   * session) the session's own argument goes on. */
  relaunch(sessid: Address, routed?: Address): Address | undefined {
    const origin = readEvent(this.#memory, sessid)
    if (origin.kind !== "origin") return undefined
    const descriptor = contextDescriptorAt(this.#memory, origin.target)
    if (descriptor === undefined || !continuable(descriptor.parameters)) return undefined
    const head = this.#world().execution(sessid)?.registers.head
    if (head === undefined) return undefined
    return appendValue(this.#memory, { ...(routed === undefined ? argumentOf(this.#memory, sessid) : valueAt(this.#memory, routed)), continues: reference(head) })
  }

  /** A route is a decision the classifier's answer settles: a task above the threshold takes the request, anything
   * else is new work. Only a missing answer refuses, and its words name the one act left, the same call again. */
  async choose(ask: RoutingAsk): Promise<Address | undefined> {
    if (this.#target === undefined) return undefined
    const candidates = ask.candidates.slice(0, ROUTE_SLOTS.length)
    if (candidates.length === 0) return undefined
    const answer = await this.classify(ask)
    if (answer === undefined) throw new Error("Task routing is temporarily unavailable. No task was started and no update was delivered. Retry the same call once before acknowledging it.")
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
      const tasks = ask.candidates.slice(0, ROUTE_SLOTS.length).map((candidate, index) => ({ slot: ROUTE_SLOTS[index]!, ...(candidate.request === undefined ? {} : { request: candidate.request }),
        // How a task ended is the view's one fact: a failed one is gone on with as an ended one is, and says it failed.
        status: candidate.status === "terminal" ? candidate.failed === undefined ? "ended" : "failed" : candidate.busy ? "working" : "waiting", ...(candidate.doing === undefined ? {} : { doing: candidate.doing }),
        // What the task holds, what it made and what it heard since: a request that goes on with a page, a file or a
        // search is told from one about another by these, and a task's subject moves with the refinements it took.
        ...(candidate.holds === undefined ? {} : { holds: [...candidate.holds] }), ...(candidate.made === undefined ? {} : { made: [...candidate.made] }), ...(candidate.heard === undefined ? {} : { heard: [...candidate.heard] }) }))
      const state = { request: ask.request, tasks, recent: this.#recent(ask.line).map(line => ({ ...line })) }
      const bound = this.#live?.(ask.line) === true ? Math.min(this.#liveTimeoutMs, this.#timeoutMs) : this.#timeoutMs
      const began = performance.now()
      const answers = await classify(this.#memory, this.#world(), this.#target, state, routeAnswer, bound)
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
      const head = this.#world().execution(line)?.registers.head
      return head === undefined ? [] : voiceCallHistory(this.#memory, head, () => false).messages.slice(-6).map(message => ({ role: message.role, text: message.text.slice(0, 300) }))
    } catch { return [] }
  }
}
