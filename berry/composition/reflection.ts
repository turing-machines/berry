import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { prepare, apply, type Prepared, type Validate } from "../llmjson/index.ts"
import { appendValue, argumentEdge, argumentObject, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { isJsonObject, jsonText, type Json } from "../utils/json.ts"
import { schemaDefinition, validateSchema } from "../utils/schema.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import { Understanding, understandingSchema } from "../world/understanding.ts"
import type { World } from "../world/world.ts"
import { argumentOf, executionsOf, IndependentExecution, routineNameOf, routineOf } from "./execution.ts"
import { sessionEnd } from "../processor/session-view.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { attributedSources, episodes, passagesJson, type Passage } from "./reflection-evidence.ts"
import { noul } from "./classification.ts"
import type { Logger } from "../utils/log.ts"
import { BYTES_PER_TOKEN, fitPassages } from "./context-fit.ts"

const validate: Validate = (value, schema) => { schemaDefinition(schema); validateSchema(value, schema) }
const assessmentRules = {
  unsupported: { threshold: 0.65, instruction: "Keep new claims at the strength and scope of their evidence. Recurring preferences inferred from episodic requests stay inferred; attribution and proposed actions are not established facts. Counterevidence must contradict the linked claim; a recommendation boundary is not counterevidence to interest in the topic." },
  lost: { threshold: 0.5, instruction: "Preserve independent prior information not contradicted or resolved by the observations. A boundary on recommendations does not retract an interest; retain unaffected conditions and facts." },
  unassessed: { threshold: 0.5, instruction: "Actually assess the supplied observations. Address useful explicit statements and corrections; empty operations require a concrete no-change reason, never a promise to load or think later. Keep current refusals active and retain concrete reported help outcomes as scoped lessons." },
} as const
/** What one review may read when nothing narrower is configured, the window's share kept for the answer, and the
 * bytes a routine's own prompt takes beside the argument. */
export const REVIEW_TOKENS = 131_072
const OUTPUT_TOKENS = 16_384
const CLASSIFIER_TOKENS = 32_000
const PROMPT_BYTES = 16_384

/** The sources a revision is derived from: those its changed entries cite, or every passage read when they cite none
 * (a removal). The candidate may only cite passages it was given or evidence already standing. */
const own = (value: Json, key: string): Json => isJsonObject(value) && Object.hasOwn(value, key) ? value[key]! : null
const cited = (before: Json, after: Json, passages: readonly Passage[]): readonly string[] => {
  const refs = new Set<string>()
  for (const key of new Set([...Object.keys(before as object), ...Object.keys(after as object)])) {
    const entry = own(after, key)
    if (jsonText(own(before, key)) === jsonText(entry) || !isJsonObject(entry)) continue
    for (const field of [entry.evidence, entry.counterevidence]) if (Array.isArray(field)) for (const source of field) if (typeof source === "string") refs.add(source)
  }
  return refs.size ? [...refs] : passages.map(held => held.source)
}
/** A topic key's words in the singular: keys of one spelling name one topic, and a fact under both would stand twice
 * (2026-09-23: `spoken-languages`, `languages` and `language` were proposed for one fact in four minutes). */
const topicOf = (key: string): string => key.split("-").map(word => word.length > 3 && /[^isu]s$/.test(word) ? word.slice(0, -1) : word).join("-")

export const REFLECT_DEFINITION: ToolDefinition = {
  name: "reflect",
  description: "Update understanding from original evidence. The host loads the current snapshot and sources, runs a private reflection, validates the complete changes, screens their meaning when a classifier is bound and commits them atomically. The receipt reports changed or unchanged, the selected revision and the assessment execution when configured. Pass original conversation input references, never a newly stored paraphrase. A failure is not successful remembering.",
  parameters: { type: "object", additionalProperties: false, required: ["evidence"], properties: {
    evidence: { type: "array", minItems: 1, maxItems: 16, uniqueItems: true, items: { type: "string", pattern: REFERENCE_PATTERN } },
    focus: { type: "string", maxLength: 1000 },
  } },
}

/** Application coordination around the independent reducer. Generations are
 * ordinary recorded sessions; the understanding writer alone owns publication. */
export class Reflection implements Tool {
  readonly definition = REFLECT_DEFINITION
  readonly memory: Memory
  readonly world: () => World
  readonly understanding: Understanding
  readonly target: () => Address | undefined
  /** The machine's wall on one generation. A review's execution is one generation, so its wait stands at that wall and
   * never at a constant of reflection's own: a 60 s default cut two of three reviews at their normal length
   * (2026-09-22); 23 reviews on the tapes of 2026-09-22 and 23 took one generation each, the longest 211 s. */
  readonly generationWallMs: number
  readonly assessmentTarget: () => Address | undefined
  readonly assessmentMs: number
  readonly logger: Logger | undefined
  /** A routine's context window in tokens, as the catalog names it for the model the routine runs on. */
  readonly windowOf: (target: Address) => number | undefined
  /** The most one review may read, whatever the window: the one bound on what a review costs. */
  readonly reviewTokens: number
  constructor(
    memory: Memory,
    world: () => World,
    understanding: Understanding,
    target: () => Address | undefined,
    generationWallMs: number,
    assessmentTarget: () => Address | undefined = () => undefined,
    assessmentMs = 8000,
    logger?: Logger,
    context: Readonly<{ windowOf?: (target: Address) => number | undefined; reviewTokens?: number }> = {},
  ) {
    for (const bound of [generationWallMs, assessmentMs]) if (!Number.isSafeInteger(bound) || bound < 1 || bound > 2_147_483_647) throw new Error("reflection requires a positive execution bound")
    const reviewTokens = context.reviewTokens ?? REVIEW_TOKENS
    if (!Number.isSafeInteger(reviewTokens) || reviewTokens < 4096) throw new Error("a review needs at least 4096 tokens")
    this.windowOf = context.windowOf ?? (() => undefined)
    this.reviewTokens = reviewTokens
    this.memory = memory
    this.world = world
    this.understanding = understanding
    this.target = target
    this.generationWallMs = generationWallMs
    this.assessmentTarget = assessmentTarget
    this.assessmentMs = assessmentMs
    this.logger = logger
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    const evidence = args.evidence as readonly string[]
    evidence.forEach(source => argumentEdge(memory, invocation.argument, source, "reflection evidence"))
    const heads = this.world().sessions({ ended: true }).flatMap(session => {
      const name = routineNameOf(memory, session.sessid)
      return name === "chat" || name === "voice" ? [{ head: session.head, voice: name === "voice" }] : []
    })
    const sources = attributedSources(memory, heads, evidence.map(source => parseReference(source, "evidence")))
    const caller = this.world().identityOf(invocation.request)
    const latest = () => {
      const session = this.world().execution(caller)
      return session === undefined ? undefined : episodes(memory, session.registers.head, routineOf(memory, caller)?.name === "voice").inputs.at(-1)
    }
    const anchor = latest()
    return this.run(sources, typeof args.focus === "string" ? args.focus : "Revise understanding from this evidence.", reference(invocation.request), invocation, signal, () => latest() === anchor)
  }

  async run(sources: readonly Passage[], focus: string, id: string, invocation?: ToolInvocation, signal?: AbortSignal, current: () => boolean = () => true): Promise<Address> {
    const target = this.target()
    if (target === undefined) throw new Error("reflection routine is unavailable")
    if (!sources.length) throw new Error("reflection requires source passages")
    // The whole evidence goes in when the window holds it; otherwise it is fitted, never dropped at random. The
    // passages are detached here, so generation and admission read the same ones.
    const reading = Math.min(this.windowOf(target) ?? this.reviewTokens, this.reviewTokens)
    const room = reading * BYTES_PER_TOKEN - Math.min(OUTPUT_TOKENS, reading / 4) * BYTES_PER_TOKEN - PROMPT_BYTES
      - Buffer.byteLength(jsonText(prepare({ schema: understandingSchema, state: this.understanding.read().entries, observation: [], instructions: focus }, validate) as unknown as Json))
      - Buffer.byteLength(jsonText(this.understanding.read().account ?? null))
    sources = Object.freeze(fitPassages(sources, room).map(source => Object.freeze({ ...source })))
    if (!sources.length) throw new Error("the understanding leaves no room in the review's window for evidence")
    let feedback: Json = null
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted()
      if (!current()) throw new Error("reflection superseded by newer conversation evidence")
      const snapshot = this.understanding.read()
      const prepared = prepare({ schema: understandingSchema, state: snapshot.entries, observation: passagesJson(sources), instructions: focus }, validate)
      const preparedAddress = appendValue(this.memory, prepared as unknown as Json)
      const argument: Record<string, Json> = { id, expected: snapshot.revision, prepared: prepared as unknown as Json, feedback }
      if (snapshot.account !== undefined) argument.account = snapshot.account
      const execution = await this.#execute(target, argument, this.generationWallMs, signal, current)
      const ending = execution.ending()
      if (ending?.data === undefined) throw new Error("reflection returned no structured assessment")
      let result
      try {
        result = apply(prepared as Prepared, ending.data, validate)
        if (result.operations.length > 64) throw new Error("reflection exceeds 64 operations")
        const allowed = new Set(sources.map(source => source.source))
        for (const entry of Object.values(snapshot.entries as Record<string, Json>)) if (isJsonObject(entry)) {
          for (const field of [entry.evidence, entry.counterevidence]) if (Array.isArray(field)) for (const source of field) if (typeof source === "string") allowed.add(source)
        }
        for (const entry of Object.values(result.state as Record<string, Json>)) if (isJsonObject(entry)) {
          for (const field of [entry.evidence, entry.counterevidence]) if (Array.isArray(field)) for (const source of field) if (typeof source !== "string" || !allowed.has(source)) throw new Error("reflection cites evidence outside its prepared sources")
        }
        const topics = new Map<string, string>()
        for (const key of Object.keys(result.state as object)) {
          const other = topics.get(topicOf(key))
          if (other !== undefined && !(Object.hasOwn(snapshot.entries as object, key) && Object.hasOwn(snapshot.entries as object, other))) throw new Error(`understanding keys ${other} and ${key} spell one topic: one fact stands under one key, so set that entry or name a distinct topic in other words`)
          topics.set(topicOf(key), key)
        }
      } catch (error) {
        if (attempt === 0) { feedback = { rejected: ending.data, error: error instanceof Error ? error.message : String(error) }; this.#reconsider(id, feedback.error as string); continue }
        throw error
      }
      if (!current()) throw new Error("reflection superseded by newer conversation evidence")
      const assessmentTarget = this.assessmentTarget()
      const assessment = assessmentTarget === undefined ? undefined : await this.#execute(assessmentTarget, this.#assessment(assessmentTarget, reference(execution.sessid), snapshot.entries, sources, result.state, result.reason), this.assessmentMs, signal, current)
      if (assessment !== undefined) {
        const answers = assessment.ending()?.data
        const concerns: string[] = []
        for (const [question, { threshold, instruction }] of Object.entries(assessmentRules)) {
          const value = isJsonObject(answers) ? noul(answers, question) : undefined
          if (value === undefined) throw new Error(`reflection assessment returned no ${question} decision`)
          if (value >= threshold) concerns.push(`${question}: ${instruction}`)
        }
        if (concerns.length) {
          const error = `reflection assessment requests reconsideration: ${concerns.join(" ")}`
          if (attempt === 0) { feedback = { rejected: ending.data, error, assessment: reference(assessment.head()!) }; this.#reconsider(id, error); continue }
          throw new Error(error)
        }
      }
      try {
        return await this.understanding.finish(snapshot.revision, result.state, cited(snapshot.entries, result.state, sources), {
          id, reason: result.reason, prepared: reference(preparedAddress), execution: reference(execution.sessid), trace: reference(execution.head()!), result: reference(ending.value), assessment: assessment === undefined ? null : reference(assessment.head()!),
        }, invocation, signal, current)
      } catch (error) {
        if (attempt === 0 && error instanceof Error && error.message.startsWith("understanding revision conflict:")) { feedback = { error: "The snapshot changed. Reconsider from the freshly supplied state; do not replay the old patch." }; this.#reconsider(id, error.message); continue }
        throw error
      }
    }
    throw new Error("reflection did not settle")
  }

  /** The assessment's argument within its own window. Whole states go when they fit beside the evidence; otherwise
   * only the entries the candidate changes, which is what the assessment judges. The evidence takes what is left. */
  #assessment(target: Address, id: string, previous: Json, observations: readonly Passage[], proposed: Json, reason: string): Record<string, Json> {
    const room = (this.windowOf(target) ?? CLASSIFIER_TOKENS) * BYTES_PER_TOKEN - PROMPT_BYTES
    let states = { previous, proposed }
    if (Buffer.byteLength(jsonText(states as unknown as Json)) > room * 0.6) {
      const keys = [...new Set([...Object.keys(previous as object), ...Object.keys(proposed as object)])].filter(key => jsonText(own(previous, key)) !== jsonText(own(proposed, key)))
      states = { previous: Object.fromEntries(keys.map(key => [key, own(previous, key)])), proposed: Object.fromEntries(keys.map(key => [key, own(proposed, key)])) }
    }
    const left = room - Buffer.byteLength(jsonText(states as unknown as Json)) - Buffer.byteLength(reason)
    return { id, previous: states.previous, observations: passagesJson(fitPassages(observations, left)), proposed: states.proposed, reason }
  }

  #reconsider(id: string, error: string): void {
    this.logger?.info("reflection.reconsider", { id, error: error.slice(0, 1000) })
  }

  async #execute(target: Address, argument: Record<string, Json>, timeoutMs: number, signal: AbortSignal | undefined, current: () => boolean): Promise<IndependentExecution> {
    // Resumption reuses an execution of the exact input. A changed snapshot or
    // rejection feedback necessarily makes a different call. One reflection
    // identity has one live execution of a routine: a standing one with other
    // input was launched before a restart or a newer snapshot, has no waiter
    // left and is interrupted instead of spending its generation unread.
    const name = readContextDescriptor(this.memory, target).name
    const text = jsonText(argument)
    let prior: Address | undefined
    for (const session of executionsOf(this.memory, this.world(), { name }, argument.id!)) {
      const held = argumentOf(this.memory, session.sessid)
      const end = sessionEnd(this.memory, session.head)
      if (jsonText(held) === text && routineOf(this.memory, session.sessid)!.target.equals(target)) {
        if (end === undefined || !("failed" in end || "cancelled" in end)) prior ??= session.sessid
      } else if (session.status !== "terminal") {
        this.logger?.info("reflection.superseded", { id: argument.id, session: reference(session.sessid) })
        void this.world().interrupt(session.sessid, { by: "host:reflection", reason: "superseded by the same reflection with other input" }).catch(() => undefined)
      }
    }
    const sessid = prior ?? await this.world().launch(target, appendValue(this.memory, argument))
    const execution = new IndependentExecution(this.memory, this.world, sessid)
    const superseded = new AbortController()
    const cancellation = signal === undefined ? superseded.signal : AbortSignal.any([signal, superseded.signal])
    const check = () => {
      try { if (!current()) superseded.abort(new Error("reflection superseded by newer conversation evidence")) }
      catch (error) { superseded.abort(error) }
    }
    let unsubscribe = () => {}
    try {
      unsubscribe = this.world().subscribe(check)
      check()
      await execution.ended(timeoutMs, cancellation)
      cancellation.throwIfAborted()
    }
    catch (error) { void execution.interrupt({ by: "host:reflection", reason: "its wait was abandoned" }).catch(() => undefined); throw error }
    finally { unsubscribe() }
    // A cancellation's record is not the routine's answer: taken as a candidate
    // it bought a reconsideration and revived work that was already withdrawn.
    const end = sessionEnd(this.memory, execution.head()!)
    if (end !== undefined && "cancelled" in end) throw new Error(`reflection execution was cancelled by ${end.by}${end.reason === undefined ? "" : `: ${end.reason}`}`)
    if (end !== undefined && "failed" in end) throw new Error(`reflection execution failed: ${end.reason}`)
    return execution
  }
}
