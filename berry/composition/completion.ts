import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { line } from "../processor/registers.ts"
import { sessionCalls, sessionHeard, sessionMade, type SessionCall } from "../processor/session-view.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { REFERENCE_PREFIX } from "../utils/reference-text.ts"
import { linkTargets } from "../world/pages.ts"
import { ClassificationSession } from "./sessions/classification-session.ts"
import type { Checked, CompletionGate } from "./sessions/ending-context.ts"
import { argumentOf, type SessionWorld } from "./sessions/session.ts"

/** The via of the words the check puts on a task's line when it holds the task's ending back. */
export const COMPLETION_VIA = "host:completion"
/** One threshold reads every answer, the routing's: a held ending costs the person a wait and a passed one a false
 * "done", and neither is taken on a guess. */
export const COMPLETION_THRESHOLD = 0.7
/** How many of a task's returns are checked. The last check holds nothing back: what it could not confirm is
 * delivered with the ending, so a task is sent back to work once and the person always hears an end. */
export const COMPLETION_CHECKS = 2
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
 * from the model, asked by the machine when a task returns, before the ending is delivered. A model cannot tell
 * whether it finished (phone 2026-09-19: a task returned "ready and published" with nothing published, and another
 * returned "I continue working", which ended it with its search abandoned); what a return claims and what the
 * record shows can be compared, so the machine collects the facts of the task's line, deterministically, and the
 * classifier answers questions of evidence about them, never of quality.
 *
 * The verdict is one fixed rule: done when `covered` stands at the threshold or over and every other question under
 * it. Done, the ending is delivered exactly as without a check. Not done, the ending is held back and the findings
 * enter the task's line as the machine's words, each in the wording of the seed's own criteria with the facts it
 * was read from; an ended task goes on in a continuation, as on any input, and that continuation's return is
 * checked in its turn. The last check holds nothing back: the ending is delivered with what stayed unconfirmed. No
 * program, no classifier row, a classification that fails or runs past its bound: the ending is delivered as ever.
 *
 * The record is the only memory. A held ending is one that stands unpublished while a continuation of its session
 * opens with the check's words naming it, and the checks a task has spent are the held endings behind it, so a
 * restart holds back nothing twice, delivers nothing twice and counts from where it was. */
export class Completion implements CompletionGate {
  readonly #memory: Memory
  readonly #world: () => SessionWorld
  readonly #target: Address | undefined
  readonly #logger: Logger | undefined
  readonly #timeoutMs: number
  readonly #threshold: number
  readonly #checks: number
  readonly #living: Options["living"]
  readonly #stands: Options["stands"]
  /** The endings this life held back or found held: a held ending is asked about at every head from then on. */
  readonly #withheld = new Set<string>()

  constructor(memory: Memory, world: () => SessionWorld, target: Address | undefined, logger?: Logger, options: Options = {}) {
    this.#memory = memory
    this.#world = world
    this.#target = target
    this.#logger = logger
    this.#timeoutMs = options.timeoutMs ?? 20_000
    this.#threshold = options.threshold ?? COMPLETION_THRESHOLD
    this.#checks = options.checks ?? COMPLETION_CHECKS
    this.#living = options.living
    this.#stands = options.stands
  }

  /** Whether this machine checks at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  /** Read from the record whatever this machine checks now: an ending held in an earlier life stays held. */
  withheld(sessid: Address): boolean {
    const id = sessid.toString()
    if (this.#withheld.has(id)) return true
    try {
      if (!this.#continuations(sessid).some(held => this.#opened(held.head, reference(sessid)))) return false
      this.#withheld.add(id)
      return true
    } catch { return false }
  }

  async check(sessid: Address, words: string, at: string): Promise<Checked | undefined> {
    if (this.#target === undefined) return undefined
    const session = sessid.toString(), began = performance.now()
    try {
      const spent = this.#spent(sessid)
      const facts = await this.facts(sessid, words)
      // The ask stands in the log whole, as the classifier read it: a wrong verdict is read from what it was given.
      this.#logger?.info("completion.check", { session, check: spent + 1, of: this.#checks, facts })
      const make = (classification: Address): CompletionClassification => new CompletionClassification(this.#memory, this.#world, classification, "completion")
      const { answers } = await ClassificationSession.classify(make, this.#world(), this.#memory, this.#target, facts, this.#timeoutMs)
      const ms = Math.round(performance.now() - began)
      if (answers === undefined) { this.#logger?.warn("completion.failed", { session, ms, boundMs: this.#timeoutMs }); return undefined }
      const findings = this.#findings(answers)
      if (findings.length === 0) { this.#logger?.info("completion.pass", { session, check: spent + 1, answers, ms }); return { refused: false } }
      const unconfirmed = findings.map(held => held.finding)
      // The ending is held back while a check is left and the task has not gone on already: words from the person
      // that reached the ended task first continued it, and a second continuation beside theirs would split the work.
      if (spent + 1 < this.#checks && this.#continuations(sessid).length === 0) {
        try {
          const value = appendValue(this.#memory, { kind: "completion", session: reference(sessid), at, check: spent + 1, of: this.#checks, returned: cut(words, BOUNDS.words),
            unconfirmed: findings.map(held => ({ ...held, ...this.#evidence(held.question, facts) })) })
          const delivered = await this.#world().acceptTo(sessid, [{ kind: "data", address: value, mediaType: "application/json" }], { source: "machine", origin: { via: COMPLETION_VIA, from: reference(sessid) } })
          this.#withheld.add(session)
          this.#logger?.info("completion.refuse", { session, check: spent + 1, questions: findings.map(held => held.question), answers, continuation: this.#world().identityOf(delivered).toString(), ms })
          return { refused: true }
        } catch (error) {
          // A task that cannot go on, the sessions' bound reached or the machine closing, still ends for the person.
          this.#logger?.warn("completion.held", { session, error: errorMessage(error) })
        }
      }
      this.#logger?.info("completion.unconfirmed", { session, check: spent + 1, questions: findings.map(held => held.question), answers, ms })
      return { refused: false, unconfirmed }
    } catch (error) {
      this.#logger?.warn("completion.failed", { session, error: errorMessage(error), ms: Math.round(performance.now() - began) })
      return undefined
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

  /** The sessions that continue a session, as the record's own sessions name it in their arguments. */
  #continuations(sessid: Address): readonly Readonly<{ sessid: Address; head: Address }>[] {
    const spelled = reference(sessid)
    return this.#world().sessions().slice(1).filter(held => argumentOf(this.#memory, held.sessid)["continues"] === spelled)
  }

  /** Whether a line opens with the check's words about the session it continues: the input that made the
   * continuation stands next to its origin, since both land in one commit. */
  #opened(head: Address, from: string): boolean {
    const first = line(this.#memory, head)[1]?.event
    return first?.kind === "input" && first.source === "machine" && first.origin?.via === COMPLETION_VIA && first.origin.from === from
  }

  /** The checks a task has spent: the held endings behind this session, each the one its line opens about. */
  #spent(sessid: Address): number {
    const heads = new Map(this.#world().sessions().map(held => [held.sessid.toString(), held.head]))
    let spent = 0
    for (let at: Address | undefined = sessid; at !== undefined && spent < this.#checks; spent++) {
      const head = heads.get(at.toString()), before = this.#continues(at)
      if (head === undefined || before === undefined || !this.#opened(head, reference(before))) break
      at = before
    }
    return spent
  }
}
