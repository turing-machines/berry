import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { bareContent, type Context, type Generation } from "../model.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { canonicalized } from "../processor/references.ts"
import { line } from "../processor/registers.ts"
import { sessionCalls, sessionHeard, sessionMade, type SessionCall } from "../processor/session-view.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { REFERENCE_PREFIX } from "../utils/reference-text.ts"
import { linkTargets } from "../world/pages.ts"
import { ClassificationSession } from "./sessions/classification-session.ts"
import { argumentOf, type SessionWorld } from "./sessions/session.ts"

/** The refusal's code beside its words, as a cut's: the record keeps why a return was not admitted, and the checks a
 * line has spent are its rejections of this cause. */
export const UNFINISHED_WORK_CAUSE = "unfinished_work"
/** One threshold reads every answer, the routing's: a refused return costs the person a wait and a passed one a false
 * "done", and neither is taken on a guess. */
export const COMPLETION_THRESHOLD = 0.7
/** How many of a line's returns are checked. The last check refuses nothing: what it could not confirm is delivered
 * with the ending, so a task is sent back to work once and the person always hears an end. */
export const COMPLETION_CHECKS = 2
/** The check's bound. It stands inside a step, the task's line and the person's chip waiting on it with the return
 * in hand, so it is a dozen of the classifier's measured answers (Jev 2026-09-19: about 0.4 s a check) and no more,
 * where it was 20 s while the check ran after the task had ended and held no line. Past it the return is admitted
 * unchecked, as on a machine with no classifier. */
export const COMPLETION_CLASSIFY_MS = 5000
/** The one question whose truth is the good side; every other question of the program names a defect, so the seed
 * grows defects without the code. */
const COVERED = "covered"
/** The classifier's window is small, and the ask is read by a person in the log: every list and string is bound. */
const BOUNDS = { request: 1200, heard: 8, words: 300, returned: 1500, made: 12, calls: 10, error: 160, processes: 4, links: 8, target: 200, chain: 4, reach: 2048 } as const
/** What of the record each question's finding points the task at: the facts it was answered from, never the whole
 * ask. A question the seed adds later points at nothing until it is named here. */
const EVIDENCE: Readonly<Record<string, readonly string[]>> = { covered: ["request", "heard", "made"], claimed: ["made", "links", "processes"], failed: ["calls"], unanswered: ["heard"] }

type Options = Readonly<{ timeoutMs?: number; threshold?: number; checks?: number
  /** The processes that live now, by the `<request>:<slot>` of the call that started each. */
  living?: () => readonly Readonly<{ process: string; command?: string }>[]
  /** Whether a file stands at a workspace path. */
  stands?: (path: string) => boolean | Promise<boolean> }>
/** The completion's answers: each question's probability, by its name. */
export type CompletionAnswers = Readonly<Record<string, number>>

const cut = (text: string, bound: number): string => text.length <= bound ? text : `${text.slice(0, bound - 1)}…`

/** The completion classification: every question a noul, `covered` among them. */
export class CompletionClassification extends ClassificationSession<CompletionAnswers> {
  parse(answers: Record<string, Json>): CompletionAnswers | undefined {
    const read: Record<string, number> = {}
    for (const [name, held] of Object.entries(answers)) if (isJsonObject(held) && typeof held["noul"] === "number") read[name] = held["noul"]
    return COVERED in read ? read : undefined
  }
  async onEnded(): Promise<void> { /* The completion that asked reads the answers. */ }
}

/** The completion owner: the seed's completion program, a program of the classifier class the composition withholds
 * from the model, asked by the machine at the model's door when a task would return, before the return is admitted.
 * A model cannot tell whether it finished (phone 2026-09-19: a task returned "ready and published" with nothing
 * published, and another returned "I continue working", which ended it with its search abandoned); what a return
 * claims and what the record shows can be compared, so the machine collects the facts of the task's line,
 * deterministically, and the classifier answers questions of evidence about them, never of quality.
 *
 * The verdict is one fixed rule: done when `covered` stands at the threshold or over and every other question under
 * it. Done, the return is admitted exactly as without a check, the session ends and the sessions owner delivers its
 * ending. Not done, the return is refused on the rejection road, as a link to a page that does not stand is: the
 * reason is the findings, each in the wording of the seed's own criteria with the facts it was read from, and the
 * same session generates again on the same line, one task, one session (phone 2026-09-20: the check stood at the
 * ending and sent the ended task on in a continuation, so the person saw the task's chip end and an identical one
 * appear). The last check refuses nothing: the return is admitted with what stayed unconfirmed beside it. No program,
 * no classifier row, a classification that fails or runs past its bound: the return is admitted as ever.
 *
 * The record is the only memory: the checks a line has spent are its rejections of this cause, so a restart counts
 * from where it was. */
export class Completion {
  readonly #memory: Memory
  readonly #world: () => SessionWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #threshold: number
  readonly #checks: number
  readonly #living: Options["living"]
  readonly #stands: Options["stands"]

  constructor(memory: Memory, world: () => SessionWorld, target: Address | undefined, logger?: Logger, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = options.timeoutMs ?? COMPLETION_CLASSIFY_MS
    this.#threshold = options.threshold ?? COMPLETION_THRESHOLD
    this.#checks = options.checks ?? COMPLETION_CHECKS
    this.#living = options.living
    this.#stands = options.stands
  }

  /** Whether this machine checks at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  /** The door: a generation of a task session's own line, admitted as it came or refused as a cut is. Whose lines
   * pass here is the composition's to say; what of a generation is a return is said here: words that end the turn
   * with no call beside them. Words under a result schema are a value a program reads against that schema, the
   * Processor's own gate, and claim nothing to a person, so they pass unread. A frame's last generation accepts no
   * call and could not work on, so it is read and never refused. */
  async gate(sessid: Address, context: Pick<Context, "addresses" | "responseSchema" | "toolChoice">, generation: Generation, signal?: AbortSignal): Promise<Generation> {
    if (this.#target === undefined || generation.finishReason !== "stop" || context.responseSchema !== undefined || generation.items.some(item => item.kind === "call")) return generation
    // The words as the record would keep them: the window's notation stripped, every reference spelled whole.
    const words = canonicalized([...context.addresses, ...generation.made ?? []], generation.items.flatMap(item => item.kind === "text" ? [bareContent(item.text)] : []).join("\n")).trim()
    const head = this.#world().sessions().find(held => held.sessid.equals(sessid))?.head
    if (words === "" || head === undefined) return generation
    const session = sessid.toString(), began = performance.now()
    try {
      const check = line(this.#memory, head).filter(({ event }) => event.kind === "rejection" && event.cause === UNFINISHED_WORK_CAUSE).length + 1
      const facts = await this.facts(sessid, words)
      // The ask stands in the log whole, as the classifier read it: a wrong verdict is read from what it was given.
      this.#logger?.info("completion.check", { session, check, of: this.#checks, facts })
      const make = (classification: Address): CompletionClassification => new CompletionClassification(this.#memory, this.#world, classification, "completion")
      const { answers } = await ClassificationSession.classify(make, this.#world(), this.#memory, this.#target, facts, this.#timeoutMs, signal)
      const ms = Math.round(performance.now() - began)
      if (answers === undefined) { this.#logger?.warn("completion.failed", { session, ms, boundMs: this.#timeoutMs }); return generation }
      const findings = this.#findings(answers), questions = findings.map(held => held.question)
      if (findings.length === 0) { this.#logger?.info("completion.pass", { session, check, answers, ms }); return generation }
      if (check < this.#checks && context.toolChoice !== "none") {
        this.#logger?.info("completion.refuse", { session, check, questions, answers, ms })
        // The refusal rides the rejection road: nothing of the generation is admitted, its words rest as data the
        // rejection names, and the reason is data too, the code and the findings, no sentence of it written here.
        return { ...generation, finishReason: "limit", cause: UNFINISHED_WORK_CAUSE, limit: `${UNFINISHED_WORK_CAUSE}: ${JSON.stringify({ check, of: this.#checks, unconfirmed: findings.map(held => ({ ...held, ...this.#evidence(held.question, facts) })) })}` }
      }
      this.#logger?.info("completion.unconfirmed", { session, check, questions, answers, ms })
      return { ...generation, unconfirmed: findings.map(held => held.finding) }
    } catch (error) {
      // A person's Stop during the check is the generation's own abort: nothing is admitted and nothing is logged as a fault.
      signal?.throwIfAborted()
      this.#logger?.warn("completion.failed", { session, error: errorMessage(error), ms: Math.round(performance.now() - began) })
      return generation
    }
  }

  /** The facts of a task's whole trajectory, as the classifier is handed them: read from the task's line and the
   * lines it continues, by the one view's readers, each list and string within its bound. */
  async facts(sessid: Address, words: string): Promise<Record<string, Json>> {
    const heads = new Map(this.#world().sessions().map(held => [held.sessid.toString(), held.head]))
    const chain: Address[] = []
    for (let at: Address | undefined = sessid; at !== undefined && chain.length < BOUNDS.chain; at = this.#continues(at)) chain.push(at)
    const lines = chain.flatMap(link => { const head = heads.get(link.toString()); return head === undefined ? [] : [head] })
    const request = argumentOf(this.#memory, sessid)["request"]
    const heard = [...lines].reverse().flatMap(head => [...sessionHeard(this.#memory, head, undefined, { items: BOUNDS.heard, glimpse: BOUNDS.words, reach: BOUNDS.reach })].reverse()).slice(-BOUNDS.heard)
    const made = [...new Set(lines.flatMap(head => sessionMade(this.#memory, head, undefined, { reach: BOUNDS.reach })))].slice(0, BOUNDS.made)
    // Every call within reach, newest first: the last of them are shown, all of them say what was opened and started.
    const calls = lines.flatMap(head => sessionCalls(this.#memory, head, undefined, { items: BOUNDS.reach, reach: BOUNDS.reach }))
    const started = new Set(calls.map(call => call.id))
    const processes = (this.#living?.() ?? []).filter(held => started.has(held.process)).slice(0, BOUNDS.processes).map(held => cut(held.command ?? held.process, BOUNDS.error))
    const links: Json[] = []
    for (const target of linkTargets(words).slice(0, BOUNDS.links)) { const standing = await this.#standing(target, calls); links.push({ target: cut(target, BOUNDS.target), ...(standing === undefined ? {} : { standing }) }) }
    return { request: typeof request === "string" ? cut(request, BOUNDS.request) : "", ...(heard.length === 0 ? {} : { heard }), returned: cut(words, BOUNDS.returned), ...(made.length === 0 ? {} : { made }),
      ...(calls.length === 0 ? {} : { calls: calls.slice(0, BOUNDS.calls).reverse().map(({ tool, subject, outcome, error }) => ({ tool, ...(subject === undefined ? {} : { subject }), outcome, ...(error === undefined ? {} : { error }) })), last_failed: calls[0]!.outcome === "failed" }),
      ...(processes.length === 0 ? {} : { processes }), ...(links.length === 0 ? {} : { links }) }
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
  #findings(answers: CompletionAnswers): readonly Readonly<{ question: string; finding: string }>[] {
    const questions = this.#target === undefined ? undefined : contextDescriptorAt(this.#memory, this.#target)?.questions
    return Object.entries(answers).flatMap(([question, probability]) => {
      const side = question === COVERED ? (probability >= this.#threshold ? undefined : "false") : probability >= this.#threshold ? "true" : undefined
      const asked = questions?.[question]
      if (side === undefined || asked === undefined) return []
      return [{ question, finding: (asked.type === "noul" ? asked.criteria?.[side] : undefined) ?? asked.instructions }]
    })
  }

  #evidence(question: string, facts: Readonly<Record<string, Json>>): Readonly<{ evidence?: Record<string, Json> }> {
    const held = Object.fromEntries((EVIDENCE[question] ?? []).flatMap(field => facts[field] === undefined ? [] : [[field, facts[field]!] as const]))
    return Object.keys(held).length === 0 ? {} : { evidence: held }
  }

  /** The session a session continues, by its argument. */
  #continues(sessid: Address): Address | undefined {
    const named = argumentOf(this.#memory, sessid)["continues"]
    try { return typeof named === "string" && named.startsWith(REFERENCE_PREFIX) ? Address.parse(named.slice(REFERENCE_PREFIX.length)) : undefined } catch { return undefined }
  }
}
