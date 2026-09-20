import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { bareContent, type Context, type Generation } from "../model.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { canonicalized } from "../processor/references.ts"
import { line } from "../processor/registers.ts"
import { sessionAsked, sessionCalls, sessionHeard, sessionMade, type SessionCall } from "../processor/session-view.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { REFERENCE_PREFIX } from "../utils/reference-text.ts"
import { linkTargets } from "../world/pages.ts"
import { ClassificationSession } from "./sessions/classification-session.ts"
import { argumentOf, titleOf, type SessionWorld } from "./sessions/session.ts"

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
// Twenty seconds: the classifier's road retries a slow or failed attempt (four-second attempts with backoff, four
// attempts by about 19.5 s), and under five seconds no retry ever fit, so one slow answer admitted a return
// unchecked (2026-09-20). The check holds a task's step, where this wait is affordable; a call's routing keeps
// its own 2.5 s, which is a bound on speech.
export const COMPLETION_CLASSIFY_MS = 20_000
/** The one question whose truth is the good side; every other question of the program names a defect, so the seed
 * grows defects without the code. */
const COVERED = "covered"
/** The classifier's window is small, and the ask is read by a person in the log: every list and string is bound.
 * A heard line has the request's bound, so the words a person said are judged whole, and a return is shown as far as
 * returns run (phone 2026-09-19T22:13Z: a return past the 1500 characters then shown was judged on its beginning). */
const BOUNDS = { request: 1200, heard: 8, returned: 4000, made: 12, calls: 10, error: 160, processes: 4, links: 8, target: 200, chain: 4, reach: 2048 } as const

/** What the machine itself holds of a return, beside the ask: each a fact of the record or the world that is read and
 * never judged, so a task told of it can check it and act on it. */
type Held = Readonly<{
  /** The last call before the return, as its receipt shows it. */
  last: SessionCall | undefined
  /** How many acts stand at all: the things made, the calls that came out ok, and what the door published of the return's own links. */
  acts: number
  /** The words heard after the line's last call, oldest first: words no act has followed. */
  since: readonly string[]
  /** The links of the return whose target does not stand. */
  absent: readonly string[]
  /** The web addresses the return links that no call of the task opened: the ground for a return that says it read a
   * page it never opened (phone 2026-09-20: nine sources cited, five never opened). Whether the return CLAIMS to have
   * read them is the classifier's to say (`claimed`); that they were not opened is the machine's. */
  unopened: readonly string[]
  /** The commands of the processes the task started that still run. */
  processes: readonly string[]
  /** What the task made when its return points at none of it: no link of the return stands or was published, and no
   * made thing's name is in its words. A return is the message the person reads, and work that made something and
   * says nothing of it has not told its result (phone 2026-09-20, twice: a site written, and the return was "I will
   * take a screenshot to check it", covered 0.46 and 0.31, with no ground to refuse on). */
  unnamed: readonly string[]
}>
/** The tools whose calls launch the machine's own connections, never a process of the task's. */
const OWN_CONNECTIONS: ReadonlySet<string> = new Set(["browser", "mcp"])
/** The commands of the living processes a call of the task started to run, the machine's own connections left out. */
export const taskProcesses = (calls: readonly Readonly<{ id: string; tool: string }>[], living: readonly Readonly<{ process: string; command?: string }>[]): string[] => {
  const started = new Set(calls.filter(call => !OWN_CONNECTIONS.has(call.tool)).map(call => call.id))
  return living.filter(process => started.has(process.process)).map(process => process.command ?? process.process)
}
const unacted = (held: Held): Record<string, Json> => held.since.length === 0 ? {} : { heard_after_last_call: [...held.since] }
const idle = (held: Held): Record<string, Json> => held.acts > 0 ? {} : { made: 0, calls_ok: 0 }
const some = (ground: Record<string, Json>): Record<string, Json> | undefined => Object.keys(ground).length === 0 ? undefined : ground

/** THE REFUSAL RULE, stated here once. The classifier's answers are necessary to refuse a return and never
 * sufficient: an answer on the wrong side of the threshold refuses only when the machine holds a ground for that
 * question, a checkable fact named below, and the refusal carries that fact as data beside the finding, so the task
 * is told what to look at. An answer on the wrong side with no ground refuses nothing: the return is admitted and
 * the finding rides `unconfirmed`, for the caller to say the result is unverified.
 *
 *   covered     (under the threshold)  words were heard after the last call, the record holds no act at all, or
 *                                      the task made things and its return points at none of them
 *   claimed     (at it or over)        a link of the return does not stand, a process the task started still runs,
 *                                      or the record holds no act at all
 *   failed      (at it or over)        the last call failed: that call, with the head of its fault
 *   unanswered  (at it or over)        words were heard after the last call
 *   unfinished  (at it or over)        always: the return's own words are the fact, the rejection holds them whole
 *                                      and the task can say them otherwise; what still runs stands beside it
 *
 * A question the seed adds later has no ground until it is named here, so it can leave a return unconfirmed and never
 * refuse one. Phone 2026-09-19T22:13Z: three files in `made`, the link standing, covered 0.62 and claimed 0.52; the
 * return was refused on the score alone with a finding that named nothing to fix ("A part of the request ... has no
 * trace"), and the task spent 13 generations finding nothing and passed at 0.72 on its wording. A score is a reading
 * of words; a refusal costs the person a wait, so it rests on something the task can go and see. */
const GROUNDS: Readonly<Record<string, Readonly<{ looks: readonly string[]; ground: (held: Held) => Readonly<Record<string, Json>> | undefined }>>> = {
  covered: { looks: ["heard_after_last_call", "no_act", "made_not_named"], ground: held => some({ ...unacted(held), ...idle(held), ...(held.unnamed.length === 0 ? {} : { made_not_named: [...held.unnamed] }) }) },
  claimed: { looks: ["absent_links", "unopened_links", "processes", "no_act"], ground: held => some({ ...(held.absent.length === 0 ? {} : { absent_links: [...held.absent] }), ...(held.unopened.length === 0 ? {} : { unopened_links: [...held.unopened] }), ...(held.processes.length === 0 ? {} : { processes: [...held.processes] }), ...idle(held) }) },
  failed: { looks: ["last_call_failed"], ground: ({ last }) => last?.outcome !== "failed" ? undefined : { last_call: { tool: last.tool, ...(last.subject === undefined ? {} : { subject: last.subject }), ...(last.error === undefined ? {} : { error: last.error }) } } },
  unanswered: { looks: ["heard_after_last_call"], ground: held => some(unacted(held)) },
  unfinished: { looks: ["always"], ground: held => held.processes.length === 0 ? {} : { processes: [...held.processes] } },
}

/** Why a machine has no check at all, for the log: the seed lacks the program, the catalog binds no classifier row to
 * it, or BERRY_COMPLETION=off left it out of this run. */
export type CompletionAbsence = "no_program" | "no_classifier" | "switched_off"
/** What the door did with one generation, for the log: whether the check ran, and when it did not, why not. A door
 * that logs only when it asks leaves "was it checked at all" unanswerable afterwards (2026-09-20: a site task ended
 * and the log held one check, another task's, and not a word of why this one had none). */
export type CompletionReport = Readonly<{ generation: Generation; ran: boolean
  skipped?: CompletionAbsence | "already_refused_limit" | "not_a_return" | "result_schema" | "no_words" | "no_line"
  verdict?: "pass" | "refuse" | "unconfirmed" | "failed"; rule?: string; check?: number; of?: number; ms?: number }>

type Options = Readonly<{ timeoutMs?: number; threshold?: number; checks?: number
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
 * ending. Not done, a finding that has a ground (GROUNDS, the refusal rule) refuses the return on the rejection road,
 * as a link to a page that does not stand is: the reason is the grounded findings, each in the wording of the seed's
 * own criteria with the fact the machine holds for it, and the same session generates again on the same line, one
 * task, one session (phone 2026-09-20: the check stood at the ending and sent the ended task on in a continuation, so
 * the person saw the task's chip end and an identical one appear). Not done with no ground, and at the last check
 * whatever the grounds, the return is admitted with what stayed unconfirmed beside it. No program, no classifier row,
 * a classification that fails or runs past its bound: the return is admitted as ever.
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
  readonly #absent: CompletionAbsence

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
    this.#absent = options.absent ?? "no_program"
  }

  /** Whether this machine checks at all: the seed offers the program and the catalog binds a classifier row to it. */
  get offered(): boolean { return this.#target !== undefined }

  /** The door: a generation of a task session's own line, admitted as it came or refused as a cut is. Whose lines
   * pass here is the composition's to say; what of a generation is a return is said here: words that end the turn
   * with no call beside them. Words under a result schema are a value a program reads against that schema, the
   * Processor's own gate, and claim nothing to a person, so they pass unread. A frame's last generation accepts no
   * call and could not work on, so it is read and never refused. */
  async gate(sessid: Address, context: GateContext, generation: Generation, signal?: AbortSignal): Promise<Generation> { return (await this.checked(sessid, context, generation, signal)).generation }

  /** `gate`, with what the door did beside the generation, for the log. Every verdict says the ground evaluation it
   * rests on: for each question, its answer, the side it fell on, the facts the rule looks for and whether the machine
   * held one, so "covered 0.62, no ground, admitted unconfirmed" is read from one line; and the rule that decided. */
  async checked(sessid: Address, context: GateContext, generation: Generation, signal?: AbortSignal): Promise<CompletionReport> {
    const skipped = (why: NonNullable<CompletionReport["skipped"]>): CompletionReport => ({ generation, ran: false, skipped: why })
    if (this.#target === undefined) return skipped(this.#absent)
    if (generation.finishReason === "limit") return skipped("already_refused_limit")
    if (generation.finishReason !== "stop" || generation.items.some(item => item.kind === "call")) return skipped("not_a_return")
    if (context.responseSchema !== undefined) return skipped("result_schema")
    // The words as the record would keep them: the window's notation stripped, every reference spelled whole.
    const words = canonicalized([...context.addresses, ...generation.made ?? []], generation.items.flatMap(item => item.kind === "text" ? [bareContent(item.text)] : []).join("\n")).trim()
    const head = this.#world().sessions().find(held => held.sessid.equals(sessid))?.head
    if (words === "") return skipped("no_words")
    if (head === undefined) return skipped("no_line")
    const tag = { session: sessid.toString(), kind: "task", title: titleOf(this.#memory, sessid) ?? "", ...(context.request === undefined ? {} : { request: context.request }) }
    const began = performance.now()
    let check: number | undefined
    try {
      check = line(this.#memory, head).filter(({ event }) => event.kind === "rejection" && event.cause === UNFINISHED_WORK_CAUSE).length + 1
      // What the door made of these words, the pages and the files their links published, is an act of this return.
      const { facts, held } = await this.facts(sessid, words, generation.made?.length ?? 0)
      // The ask stands in the log whole, as the classifier read it: a wrong verdict is read from what it was given.
      this.#logger?.info("completion.check", { ...tag, check, of: this.#checks, facts })
      const make = (classification: Address): CompletionClassification => new CompletionClassification(this.#memory, this.#world, classification, "completion")
      const { answers } = await ClassificationSession.classify(make, this.#world(), this.#memory, this.#target, facts, this.#timeoutMs, signal)
      const ms = Math.round(performance.now() - began)
      if (answers === undefined) {
        this.#logger?.warn("completion.failed", { ...tag, check, reason: "no_answers", rule: "admitted_unchecked", ms, boundMs: this.#timeoutMs })
        return { generation, ran: true, verdict: "failed", rule: "no_answers", check, of: this.#checks, ms }
      }
      const findings = this.#findings(answers), questions = findings.map(found => found.question)
      // The ground evaluation, every question of it: what the rule looks for and what the machine held.
      const grounds = Object.entries(answers).map(([question, answer]) => {
        const evidence = GROUNDS[question]?.ground(held)
        return { question, answer, side: questions.includes(question) ? "finding" : "ok", looked: GROUNDS[question]?.looks ?? [], held: evidence !== undefined, ...(evidence === undefined || Object.keys(evidence).length === 0 ? {} : { evidence }) }
      })
      const holds = { acts: held.acts, ...(held.last === undefined ? {} : { last_call: { tool: held.last.tool, outcome: held.last.outcome } }), heard_after_last_call: held.since.length, absent_links: held.absent.length, processes: held.processes.length }
      const said = { ...tag, check, of: this.#checks, threshold: this.#threshold, answers, grounds, holds, ms }
      if (findings.length === 0) {
        this.#logger?.info("completion.pass", { ...said, rule: "every_answer_on_its_good_side" })
        return { generation, ran: true, verdict: "pass", rule: "every_answer_on_its_good_side", check, of: this.#checks, ms }
      }
      // The refusal rule: only a finding the machine holds a ground for refuses, and it carries that ground.
      const grounded = findings.flatMap(found => { const evidence = GROUNDS[found.question]?.ground(held); return evidence === undefined ? [] : [{ ...found, ...(Object.keys(evidence).length === 0 ? {} : { evidence }) }] })
      if (grounded.length > 0 && check < this.#checks && context.toolChoice !== "none") {
        this.#logger?.info("completion.refuse", { ...said, questions, grounded: grounded.map(found => found.question), rule: "grounded_finding" })
        // The refusal rides the rejection road: nothing of the generation is admitted, its words rest as data the
        // rejection names, and the reason is data too, the code and the findings, no sentence of it written here.
        return { generation: { ...generation, finishReason: "limit", cause: UNFINISHED_WORK_CAUSE, limit: `${UNFINISHED_WORK_CAUSE}: ${JSON.stringify({ check, of: this.#checks, unconfirmed: grounded })}` }, ran: true, verdict: "refuse", rule: "grounded_finding", check, of: this.#checks, ms }
      }
      const rule = grounded.length === 0 ? "finding_without_ground" : check >= this.#checks ? "last_check_refuses_nothing" : "last_generation_of_frame"
      this.#logger?.info("completion.unconfirmed", { ...said, questions, grounded: grounded.map(found => found.question), rule })
      return { generation: { ...generation, unconfirmed: findings.map(found => found.finding) }, ran: true, verdict: "unconfirmed", rule, check, of: this.#checks, ms }
    } catch (error) {
      // A person's Stop during the check is the generation's own abort: nothing is admitted and nothing is logged as a fault.
      signal?.throwIfAborted()
      const ms = Math.round(performance.now() - began), reason = ms >= this.#timeoutMs ? "timeout" : "classifier_error"
      this.#logger?.warn("completion.failed", { ...tag, ...(check === undefined ? {} : { check }), reason, rule: "admitted_unchecked", error: errorMessage(error).slice(0, 300), ms, boundMs: this.#timeoutMs })
      return { generation, ran: true, verdict: "failed", rule: reason, ...(check === undefined ? {} : { check }), of: this.#checks, ms }
    }
  }

  /** The facts of a task's whole trajectory, as the classifier is handed them, and what the machine holds of them for
   * the refusal rule: read from the task's line and the lines it continues, by the one view's readers, each list and
   * string within its bound and each cut said beside it as data. */
  async facts(sessid: Address, words: string, published: number = 0): Promise<Readonly<{ facts: Record<string, Json>; held: Held }>> {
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
    const since = lines.length === 0 ? [] : [...sessionHeard(this.#memory, lines[0]!, undefined, { items: BOUNDS.heard, glimpse: BOUNDS.request, reach: BOUNDS.reach, sinceCall: true })].reverse()
    const made = [...new Set(lines.flatMap(head => sessionMade(this.#memory, head, undefined, { items: BOUNDS.reach, reach: BOUNDS.reach })))]
    // Every call within reach, newest first: the last of them are shown, all of them say what was opened and started.
    const calls = lines.flatMap(head => sessionCalls(this.#memory, head, undefined, { items: BOUNDS.reach, reach: BOUNDS.reach }))
    // A process is the task's when a call of the task started it to run. The machine's own connections are not: the
    // browser's automation server is launched under the `browser` call that opened the page, and it stood here as "a
    // process the task started that still runs", a false ground for `claimed` and noise for every answer (2026-09-20).
    const processes = taskProcesses(calls, this.#living?.() ?? []).map(command => cut(command, BOUNDS.error))
    const links: Readonly<{ target: string; standing?: string }>[] = []
    for (const target of linkTargets(words)) { const standing = links.length >= BOUNDS.links ? undefined : await this.#standing(target, calls); links.push({ target: cut(target, BOUNDS.target), ...(standing === undefined ? {} : { standing }) }) }
    // Whether the return points at anything the task made: a link that stands or that the door published, or the name
    // of a made thing in its words.
    const said = words.toLowerCase()
    const pointed = published > 0 || links.some(link => link.standing === "stands") || made.some(item => { const name = (item.startsWith("screen: ") ? item.slice(8) : item.split("/").at(-1)!).trim().toLowerCase(); return name !== "" && said.includes(name) })
    const unnamed = made.length === 0 || pointed ? [] : made.slice(0, BOUNDS.made)
    const facts = { ...shown("request", request, BOUNDS.request), ...(asked === undefined || elaborated.replace(/\s+/g, " ").trim() === asked ? {} : shown("elaboration", elaborated, BOUNDS.request)), ...kept("heard", heard, BOUNDS.heard, oldestFirst), ...shown("returned", words, BOUNDS.returned), ...kept("made", made, BOUNDS.made),
      ...kept("calls", calls.map(({ tool, subject, outcome, error }) => ({ tool, ...(subject === undefined ? {} : { subject }), outcome, ...(error === undefined ? {} : { error }) })), BOUNDS.calls, oldestFirst),
      ...(calls.length === 0 ? {} : { last_failed: calls[0]!.outcome === "failed" }), ...kept("processes", processes, BOUNDS.processes), ...kept("links", links, BOUNDS.links) }
    return { facts, held: { unnamed, last: calls[0], acts: published + made.length + calls.filter(call => call.outcome === "ok").length, since, absent: links.flatMap(link => link.standing === "absent" ? [link.target] : []), unopened: links.flatMap(link => link.standing === "unopened" ? [link.target] : []), processes: processes.slice(0, BOUNDS.processes) } }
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

  /** The session a session continues, by its argument. */
  #continues(sessid: Address): Address | undefined {
    const named = argumentOf(this.#memory, sessid)["continues"]
    try { return typeof named === "string" && named.startsWith(REFERENCE_PREFIX) ? Address.parse(named.slice(REFERENCE_PREFIX.length)) : undefined } catch { return undefined }
  }
}
