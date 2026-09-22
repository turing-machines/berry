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
import { argumentOf, IndependentExecution, routineOf } from "./execution.ts"
import { sessionEnd } from "../processor/session-view.ts"
import { attributedSources, episodes, passagesJson, type Passage } from "./reflection-evidence.ts"
import { noul } from "./classification.ts"

const validate: Validate = (value, schema) => { schemaDefinition(schema); validateSchema(value, schema) }
const assessmentRules = {
  unsupported: { threshold: 0.65, instruction: "Keep new claims at the strength and scope of their evidence. Recurring preferences inferred from episodic requests stay inferred; attribution and proposed actions are not established facts. Counterevidence must contradict the linked claim; a recommendation boundary is not counterevidence to interest in the topic." },
  lost: { threshold: 0.5, instruction: "Preserve independent prior information not contradicted or resolved by the observations. A boundary on recommendations does not retract an interest; retain unaffected conditions and facts." },
  unassessed: { threshold: 0.5, instruction: "Actually assess the supplied observations. Address useful explicit statements and corrections; empty operations require a concrete no-change reason, never a promise to load or think later. Keep current refusals active and retain concrete reported help outcomes as scoped lessons." },
} as const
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
  readonly timeoutMs: number
  readonly assessmentTarget: () => Address | undefined
  readonly assessmentMs: number
  constructor(
    memory: Memory,
    world: () => World,
    understanding: Understanding,
    target: () => Address | undefined,
    timeoutMs: number,
    assessmentTarget: () => Address | undefined = () => undefined,
    assessmentMs = 8000,
  ) {
    for (const bound of [timeoutMs, assessmentMs]) if (!Number.isSafeInteger(bound) || bound < 1 || bound > 2_147_483_647) throw new Error("reflection requires a positive execution bound")
    this.memory = memory
    this.world = world
    this.understanding = understanding
    this.target = target
    this.timeoutMs = timeoutMs
    this.assessmentTarget = assessmentTarget
    this.assessmentMs = assessmentMs
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    const evidence = args.evidence as readonly string[]
    evidence.forEach(source => argumentEdge(memory, invocation.argument, source, "reflection evidence"))
    const heads = this.world().sessions().flatMap(session => {
      const name = routineOf(memory, session.sessid)?.name
      return name === "chat" || name === "voice" ? [{ head: session.head, voice: name === "voice" }] : []
    })
    const sources = attributedSources(memory, heads, evidence.map(source => parseReference(source, "evidence")))
    const caller = this.world().identityOf(invocation.request)
    const latest = () => {
      const session = this.world().sessions().find(held => held.sessid.equals(caller))
      return session === undefined ? undefined : episodes(memory, session.head, routineOf(memory, caller)?.name === "voice").inputs.at(-1)
    }
    const anchor = latest()
    return this.run(sources, typeof args.focus === "string" ? args.focus : "Revise understanding from this evidence.", reference(invocation.request), invocation, signal, () => latest() === anchor)
  }

  async run(sources: readonly Passage[], focus: string, id: string, invocation?: ToolInvocation, signal?: AbortSignal, current: () => boolean = () => true): Promise<Address> {
    const target = this.target()
    if (target === undefined) throw new Error("reflection routine is unavailable")
    if (!sources.length || sources.length > 16) throw new Error("reflection requires 1–16 source passages")
    sources = Object.freeze(sources.map(source => Object.freeze({ ...source })))
    let feedback: Json = null
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted()
      if (!current()) throw new Error("reflection superseded by newer conversation evidence")
      const snapshot = this.understanding.read()
      const prepared = prepare({ schema: understandingSchema, state: snapshot.entries, observation: passagesJson(sources), instructions: focus }, validate)
      const preparedAddress = appendValue(this.memory, prepared as unknown as Json)
      const argument: Record<string, Json> = { id, expected: snapshot.revision, prepared: prepared as unknown as Json, feedback }
      const execution = await this.#execute(target, argument, this.timeoutMs, signal, current)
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
      } catch (error) {
        if (attempt === 0) { feedback = { rejected: ending.data, error: error instanceof Error ? error.message : String(error) }; continue }
        throw error
      }
      if (!current()) throw new Error("reflection superseded by newer conversation evidence")
      const assessmentTarget = this.assessmentTarget()
      const assessment = assessmentTarget === undefined ? undefined : await this.#execute(assessmentTarget, {
        id: reference(execution.sessid), previous: snapshot.entries, observations: passagesJson(sources), proposed: result.state, reason: result.reason,
      }, this.assessmentMs, signal, current)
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
          if (attempt === 0) { feedback = { rejected: ending.data, error, assessment: reference(assessment.head()!) }; continue }
          throw new Error(error)
        }
      }
      try {
        return await this.understanding.finish(snapshot.revision, result.state, sources.map(source => source.source), {
          id, reason: result.reason, prepared: reference(preparedAddress), execution: reference(execution.sessid), trace: reference(execution.head()!), result: reference(ending.value), assessment: assessment === undefined ? null : reference(assessment.head()!),
        }, invocation, signal, current)
      } catch (error) {
        if (attempt === 0 && error instanceof Error && error.message.startsWith("understanding revision conflict:")) { feedback = { error: "The snapshot changed. Reconsider from the freshly supplied state; do not replay the old patch." }; continue }
        throw error
      }
    }
    throw new Error("reflection did not settle")
  }

  async #execute(target: Address, argument: Record<string, Json>, timeoutMs: number, signal: AbortSignal | undefined, current: () => boolean): Promise<IndependentExecution> {
    // Resumption reuses an execution of the exact input. A changed snapshot or
    // rejection feedback necessarily makes a different call.
    const prior = this.world().sessions().find(session => {
      if (!routineOf(this.memory, session.sessid)?.target.equals(target) || jsonText(argumentOf(this.memory, session.sessid)) !== jsonText(argument)) return false
      const end = sessionEnd(this.memory, session.head)
      return end === undefined || !("failed" in end || "cancelled" in end)
    })
    const sessid = prior?.sessid ?? await this.world().launch(target, appendValue(this.memory, argument))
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
      return execution
    }
    catch (error) { void execution.interrupt().catch(() => undefined); throw error }
    finally { unsubscribe() }
  }
}
