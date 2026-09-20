import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { bareContent, classifierAnswers, type Context, type Generation } from "../model.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { canonicalized } from "../processor/references.ts"
import { line } from "../processor/registers.ts"
import { sessionAsked, sessionCalls, sessionHeard, sessionMade, type SessionCall } from "../processor/session-view.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { REFERENCE_PREFIX } from "../utils/reference-text.ts"
import { linkTargets } from "../world/pages.ts"
import { classify } from "./classification.ts"
import { argumentOf, titleOf, type ExecutionWorld } from "./execution.ts"

/** The refusal's code beside its words, as a cut's: the record keeps why a return was not admitted, and the checks a
 * line has spent are its rejections of this cause. */
export const UNFINISHED_WORK_CAUSE = "unfinished_work"
/** Noul is P(yes). In particular, unfinished=0.55 is a positive defect, not evidence of completion. */
export const COMPLETION_THRESHOLD = 0.5
/** The provider's bounded retries fit inside the check; failure never approves a return. */
export const COMPLETION_CLASSIFY_MS = 20_000
/** The one question whose truth is the good side; every other question of the program names a defect, so the seed
 * grows defects without the code. */
const COVERED = "covered"
/** The classifier's window is small, and the ask is read by a person in the log: every list and string is bound.
 * A heard line has the request's bound, so the words a person said are judged whole, and a return is shown as far as
 * returns run (phone 2026-09-19T22:13Z: a return past the 1500 characters then shown was judged on its beginning). */
const BOUNDS = { request: 1200, heard: 8, returned: 4000, made: 12, calls: 10, error: 160, processes: 4, links: 8, target: 200, chain: 4, reach: 2048 } as const

/** The tools whose calls launch the machine's own connections, never a process of the task's. */
const OWN_CONNECTIONS: ReadonlySet<string> = new Set(["browser", "mcp"])
/** The commands of the living processes a call of the task started to run, the machine's own connections left out. */
export const taskProcesses = (calls: readonly Readonly<{ id: string; tool: string }>[], living: readonly Readonly<{ process: string; command?: string }>[]): string[] => {
  const started = new Set(calls.filter(call => !OWN_CONNECTIONS.has(call.tool)).map(call => call.id))
  return living.filter(process => started.has(process.process)).map(process => process.command ?? process.process)
}
/** Why a machine has no check at all, for the log: the seed lacks the program, the catalog binds no classifier row to
 * it, or BERRY_COMPLETION=off left it out of this run. */
export type CompletionAbsence = "no_program" | "no_classifier" | "switched_off"
/** What the door did with one generation, for the log: whether the check ran, and when it did not, why not. A door
 * that logs only when it asks leaves "was it checked at all" unanswerable afterwards (2026-09-20: a site task ended
 * and the log held one check, another task's, and not a word of why this one had none). */
export type CompletionReport = Readonly<{ generation: Generation; ran: boolean
  skipped?: CompletionAbsence | "already_refused_limit" | "not_a_return"
  verdict?: "pass" | "refuse"; rule?: string; check?: number; ms?: number }>

type Options = Readonly<{ timeoutMs?: number; threshold?: number
  /** Why no program stands, when none does. */
  absent?: CompletionAbsence
  /** The processes that live now, by the `<request>:<slot>` of the call that started each. */
  living?: () => readonly Readonly<{ process: string; command?: string }>[]
  /** Whether a file stands at a workspace path. */
  stands?: (path: string) => boolean | Promise<boolean> }>
/** What the door reads of the generation's context; the request names the generation in the log. */
type GateContext = Pick<Context, "addresses" | "responseSchema" | "toolChoice"> & Partial<Pick<Context, "request">>
/** The completion's answers: each question's probability, by its name. */
export type CompletionAnswers = Readonly<Record<string, number>>

/** A pointer's glimpse, a command or a link's target: the mark says the machine cut it, as the view's glimpses do. */
const cut = (text: string, bound: number): string => text.length <= bound ? text : `${text.slice(0, bound - 1)}…`
/** A machine-facing cut never reads as the record having been cut (phone 2026-09-19T22:13Z: a long return reached the
 * check cut at its bound and ending in an ellipsis, and the person was then told "the return was truncated before the
 * publish link"; `made` was kept to six a line and twelve overall, and nothing said so). So a text the classifier
 * judges is shown from its beginning with no mark inside it and its whole length beside it as data, a list says
 * beside it how many it left out, and a refusal's evidence quotes neither text. */
const shown = (name: string, text: string, bound: number): Record<string, Json> => text.length <= bound ? { [name]: text } : { [name]: text.slice(0, bound).replace(/[\uD800-\uDBFF]$/, ""), [`${name}_chars`]: text.length }
const kept = (name: string, list: readonly Json[], bound: number, arrange: (held: Json[]) => Json[] = held => held): Record<string, Json> => list.length === 0 ? {} : { [name]: arrange(list.slice(0, bound)), ...(list.length <= bound ? {} : { [`${name}_more`]: list.length - bound }) }
const oldestFirst = (held: Json[]): Json[] => held.reverse()

/** The completion classification: every question a noul, `covered` among them. */
const completionAnswers = (answers: Record<string, Json>): CompletionAnswers | undefined => {
  const read: Record<string, number> = {}
  for (const [name, held] of Object.entries(answers)) {
    if (!isJsonObject(held) || (held["type"] !== undefined && held["type"] !== "noul") || typeof held["noul"] !== "number") return undefined
    read[name] = held["noul"]
  }
  return COVERED in read ? read : undefined
}

/** Check every task stop before the Processor admits it. A negative verdict rejects the generation on the
 * same line; only a positive verdict returns. Machine's run bound and caller cancellation bound the work.
 * A failed check fails the task rather than delivering an unchecked success. */
export class Completion {
  readonly #memory: Memory
  readonly #world: () => ExecutionWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #threshold: number
  readonly #living: Options["living"]
  readonly #stands: Options["stands"]
  readonly #absent: CompletionAbsence

  constructor(memory: Memory, world: () => ExecutionWorld, target: Address | undefined, logger?: Logger, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = options.timeoutMs ?? COMPLETION_CLASSIFY_MS
    this.#threshold = options.threshold ?? COMPLETION_THRESHOLD
    if (!Number.isFinite(this.#threshold) || this.#threshold <= 0 || this.#threshold >= 1) throw new Error("completion threshold must be between zero and one")
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs <= 0) throw new Error("completion timeout must be a positive integer")
    this.#living = options.living
    this.#stands = options.stands
    this.#absent = options.absent ?? "no_program"
  }

  /** Whether this machine checks at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  async gate(sessid: Address, context: GateContext, generation: Generation, signal?: AbortSignal): Promise<Generation> { return (await this.checked(sessid, context, generation, signal)).generation }

  /** The log records the complete ask and the probabilities used by the single verdict rule. */
  async checked(sessid: Address, context: GateContext, generation: Generation, signal?: AbortSignal): Promise<CompletionReport> {
    const skipped = (why: NonNullable<CompletionReport["skipped"]>): CompletionReport => ({ generation, ran: false, skipped: why })
    if (this.#target === undefined) return skipped(this.#absent)
    if (generation.finishReason === "limit") return skipped("already_refused_limit")
    if (generation.finishReason !== "stop" || generation.items.some(item => item.kind === "call")) return skipped("not_a_return")
    // The words as the record would keep them: the window's notation stripped, every reference spelled whole.
    const words = canonicalized([...context.addresses, ...generation.made ?? []], generation.items.flatMap(item => item.kind === "text" ? [bareContent(item.text)] : []).join("\n")).trim()
    const head = this.#world().sessions().find(held => held.sessid.equals(sessid))?.head
    signal?.throwIfAborted()
    if (head === undefined) throw new Error("completion check has no task line")
    const tag = { session: sessid.toString(), kind: "task", title: titleOf(this.#memory, sessid) ?? "", ...(context.request === undefined ? {} : { request: context.request }) }
    const began = performance.now()
    let check: number | undefined
    try {
      check = line(this.#memory, head).filter(({ event }) => event.kind === "rejection" && event.cause === UNFINISHED_WORK_CAUSE).length + 1
      // What the door made of these words, the pages and the files their links published, is an act of this return.
      const { facts } = await this.facts(sessid, words)
      // The ask stands in the log whole, as the classifier read it: a wrong verdict is read from what it was given.
      this.#logger?.info("completion.check", { ...tag, check, facts })
      const answers = await classify(this.#memory, this.#world(), this.#target, facts, completionAnswers, this.#timeoutMs, signal)
      const ms = Math.round(performance.now() - began)
      signal?.throwIfAborted()
      if (answers === undefined) throw new Error("completion classifier returned no answers")
      const questions = contextDescriptorAt(this.#memory, this.#target)?.questions
      if (questions === undefined || questions[COVERED]?.type !== "noul" || Object.values(questions).some(question => question.type !== "noul")) throw new Error("completion requires noul questions including covered")
      classifierAnswers(questions, Object.fromEntries(Object.entries(answers).map(([name, noul]) => [name, { type: "noul", noul }])))
      const findings = this.#findings(answers)
      // Empty stops must not disappear through a text-only gate, even when earlier tool work stands.
      if (words === "") findings.push({ question: COVERED, finding: "The task returned no result. Report the result or what could not be done." })
      const said = { ...tag, check, threshold: this.#threshold, answers, ms }
      if (findings.length === 0) {
        this.#logger?.info("completion.pass", { ...said, rule: "every_answer_on_its_good_side" })
        return { generation, ran: true, verdict: "pass", rule: "every_answer_on_its_good_side", check, ms }
      }
      this.#logger?.info("completion.refuse", { ...said, findings, rule: "negative_verdict" })
      return { generation: { ...generation, finishReason: "limit", cause: UNFINISHED_WORK_CAUSE, limit: `${UNFINISHED_WORK_CAUSE}: ${JSON.stringify({ check, unconfirmed: findings })}` }, ran: true, verdict: "refuse", rule: "negative_verdict", check, ms }
    } catch (error) {
      // A person's Stop during the check is the generation's own abort: nothing is admitted and nothing is logged as a fault.
      signal?.throwIfAborted()
      const ms = Math.round(performance.now() - began), reason = ms >= this.#timeoutMs ? "timeout" : "classifier_error"
      this.#logger?.warn("completion.failed", { ...tag, ...(check === undefined ? {} : { check }), reason, rule: "task_failed", error: errorMessage(error).slice(0, 300), ms, boundMs: this.#timeoutMs })
      throw new Error(`Task completion could not be verified (${reason})`, { cause: error })
    }
  }

  /** Read bounded evidence from the task and the lines it continues. */
  async facts(sessid: Address, words: string): Promise<Readonly<{ facts: Record<string, Json> }>> {
    const heads = new Map(this.#world().sessions().map(session => [session.sessid.toString(), session.head]))
    const chain: Address[] = []
    for (let at: Address | undefined = sessid; at !== undefined && chain.length < BOUNDS.chain; at = this.#continues(at)) chain.push(at)
    const lines = chain.flatMap(link => { const head = heads.get(link.toString()); return head === undefined ? [] : [head] })
    // A task is judged by what the PERSON asked: `request` is their own words where the launch binds them, and what
    // the asking line made of them, the task's argument, rides beside as `elaboration`, read for what the words refer
    // to and never as the ask (phone tape 2026-09-20T00:22-00:25Z: seven typed words reached the check as the chat's
    // invented specification of 1 353 bytes, and `covered` was judged against it). With no words bound, a routine, a
    // timer, several tasks asked at once, the argument's request is the ask, as it was.
    const passed = argumentOf(this.#memory, sessid)["request"], elaborated = typeof passed === "string" ? passed : ""
    const asked = sessionAsked(this.#memory, sessid, undefined, BOUNDS.request), request = asked ?? elaborated
    // Newest first, as the view reads them; every one within reach, so what a bound leaves out is counted.
    const heard = lines.flatMap(head => sessionHeard(this.#memory, head, undefined, { items: BOUNDS.reach, glimpse: BOUNDS.request, reach: BOUNDS.reach }))
    const made = [...new Set(lines.flatMap(head => sessionMade(this.#memory, head, undefined, { items: BOUNDS.reach, reach: BOUNDS.reach })))]
    // Every call within reach, newest first: the last of them are shown, all of them say what was opened and started.
    const calls = lines.flatMap(head => sessionCalls(this.#memory, head, undefined, { items: BOUNDS.reach, reach: BOUNDS.reach }))
    // A process is the task's when a call of the task started it to run. The machine's own connections are not: the
    // browser's automation server is launched under the `browser` call that opened the page, and it stood here as "a
    // process the task started that still runs", a false ground for `claimed` and noise for every answer (2026-09-20).
    const processes = taskProcesses(calls, this.#living?.() ?? []).map(command => cut(command, BOUNDS.error))
    const links: Readonly<{ target: string; standing?: string }>[] = []
    for (const target of linkTargets(words)) { const standing = links.length >= BOUNDS.links ? undefined : await this.#standing(target, calls); links.push({ target: cut(target, BOUNDS.target), ...(standing === undefined ? {} : { standing }) }) }
    const facts = { ...shown("request", request, BOUNDS.request), ...(asked === undefined || elaborated.replace(/\s+/g, " ").trim() === asked ? {} : shown("elaboration", elaborated, BOUNDS.request)), ...kept("heard", heard, BOUNDS.heard, oldestFirst), ...shown("returned", words, BOUNDS.returned), ...kept("made", made, BOUNDS.made),
      ...kept("calls", calls.map(({ tool, subject, outcome, error }) => ({ tool, ...(subject === undefined ? {} : { subject }), outcome, ...(error === undefined ? {} : { error }) })), BOUNDS.calls, oldestFirst),
      ...(calls.length === 0 ? {} : { last_failed: calls[0]!.outcome === "failed" }), ...kept("processes", processes, BOUNDS.processes), ...kept("links", links, BOUNDS.links) }
    return { facts }
  }

  /** How a link's target stands: a record of this machine or a workspace file as `stands` or `absent`, a web address
   * as `opened` or `unopened` by whether a call of the task named it; anything else says nothing. */
  async #standing(target: string, calls: readonly SessionCall[]): Promise<string | undefined> {
    const named = new RegExp(`^(?:[a-z][a-z0-9+.-]*:)?${REFERENCE_PREFIX}([0-9a-f]{64})$`, "i").exec(target)
    if (named !== null) return this.#memory.get(Address.parse(named[1]!.toLowerCase())) === undefined ? "absent" : "stands"
    if (/^https?:\/\//i.test(target)) {
      // A subject is a glimpse: one the view cut names the address it opens.
      const bare = (address: string): string => address.replace(/#.*$/, "").replace(/\/$/, "")
      return calls.some(call => call.subject !== undefined && (bare(call.subject) === bare(target) || (call.subject.endsWith("…") && target.startsWith(call.subject.slice(0, -1))))) ? "opened" : "unopened"
    }
    if (/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(target) || this.#stands === undefined) return undefined
    try { return await this.#stands(decodeURIComponent(target.replace(/[?#].*$/, ""))) ? "stands" : "absent" } catch { return undefined }
  }

  /** What the answers leave unconfirmed, by the verdict's rule, each in the seed's own words: the criterion of the
   * side the answer fell on, so no sentence of the feedback is written here. */
  #findings(answers: CompletionAnswers): Readonly<{ question: string; finding: string }>[] {
    const questions = this.#target === undefined ? undefined : contextDescriptorAt(this.#memory, this.#target)?.questions
    return Object.entries(answers).flatMap(([question, probability]) => {
      const side = question === COVERED ? (probability >= this.#threshold ? undefined : "false") : probability >= this.#threshold ? "true" : undefined
      const asked = questions?.[question]
      if (side === undefined || asked === undefined) return []
      return [{ question, finding: (asked.type === "noul" ? asked.criteria?.[side] : undefined) ?? asked.instructions }]
    })
  }

  /** The session a session continues, by its argument. */
  #continues(sessid: Address): Address | undefined {
    const named = argumentOf(this.#memory, sessid)["continues"]
    try { return typeof named === "string" && named.startsWith(REFERENCE_PREFIX) ? Address.parse(named.slice(REFERENCE_PREFIX.length)) : undefined } catch { return undefined }
  }
}
