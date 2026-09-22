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
import { attributedSources, passagesJson, type Passage } from "./reflection-evidence.ts"

const validate: Validate = (value, schema) => { schemaDefinition(schema); validateSchema(value, schema) }
export const REFLECT_DEFINITION: ToolDefinition = {
  name: "reflect",
  description: "Update understanding from original evidence. The host loads the current snapshot and sources, runs a private reflection, validates the complete changes and commits them atomically. The receipt reports changed or unchanged and the selected revision. Pass original conversation input references, never a newly stored paraphrase. A failure is not successful remembering.",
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
  constructor(
    memory: Memory,
    world: () => World,
    understanding: Understanding,
    target: () => Address | undefined,
    timeoutMs = 60_000,
  ) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new Error("reflection requires a positive execution bound")
    this.memory = memory
    this.world = world
    this.understanding = understanding
    this.target = target
    this.timeoutMs = timeoutMs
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
    return this.run(sources, typeof args.focus === "string" ? args.focus : "Revise understanding from this evidence.", reference(invocation.request), invocation, signal)
  }

  async run(sources: readonly Passage[], focus: string, id: string, invocation?: ToolInvocation, signal?: AbortSignal, current: () => boolean = () => true): Promise<Address> {
    const target = this.target()
    if (target === undefined) throw new Error("reflection routine is unavailable")
    if (!sources.length || sources.length > 16) throw new Error("reflection requires 1–16 source passages")
    let feedback: Json = null
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted()
      if (!current()) throw new Error("reflection superseded by newer conversation evidence")
      const snapshot = this.understanding.read()
      const prepared = prepare({ schema: understandingSchema, state: snapshot.entries, observation: passagesJson(sources), instructions: focus }, validate)
      const preparedAddress = appendValue(this.memory, prepared as unknown as Json)
      const argument: Record<string, Json> = { id, expected: snapshot.revision, prepared: prepared as unknown as Json, feedback }
      // A resumed tool or observer reuses a standing execution of this exact
      // prepared input. A changed snapshot necessarily makes a different call.
      const prior = this.world().sessions().find(session => routineOf(this.memory, session.sessid)?.target.equals(target) && jsonText(argumentOf(this.memory, session.sessid)) === jsonText(argument))
      const sessid = prior?.sessid ?? await this.world().launch(target, appendValue(this.memory, argument))
      const execution = new IndependentExecution(this.memory, this.world, sessid)
      try { await execution.ended(this.timeoutMs, signal); signal?.throwIfAborted() }
      catch (error) { void execution.interrupt().catch(() => undefined); throw error }
      const ending = execution.ending()
      if (ending?.data === undefined) throw new Error("reflection returned no structured assessment")
      let result
      try { result = apply(prepared as Prepared, ending.data, validate) }
      catch (error) {
        if (attempt === 0) { feedback = { rejected: ending.data, error: error instanceof Error ? error.message : String(error) }; continue }
        throw error
      }
      if (result.operations.length > 64) throw new Error("reflection exceeds 64 operations")
      const allowed = new Set(sources.map(source => source.source))
      for (const entry of Object.values(snapshot.entries as Record<string, Json>)) if (isJsonObject(entry)) {
        for (const field of [entry.evidence, entry.counterevidence]) if (Array.isArray(field)) for (const source of field) if (typeof source === "string") allowed.add(source)
      }
      for (const entry of Object.values(result.state as Record<string, Json>)) if (isJsonObject(entry)) {
        for (const field of [entry.evidence, entry.counterevidence]) if (Array.isArray(field)) for (const source of field) if (typeof source !== "string" || !allowed.has(source)) throw new Error("reflection cites evidence outside its prepared sources")
      }
      try {
        return await this.understanding.finish(snapshot.revision, result.state, sources.map(source => source.source), {
          id, reason: result.reason, prepared: reference(preparedAddress), execution: reference(sessid), result: reference(ending.value),
        }, invocation, signal, current)
      } catch (error) {
        if (attempt === 0 && error instanceof Error && error.message.startsWith("understanding revision conflict:")) { feedback = { error: "The snapshot changed. Reconsider from the freshly supplied state; do not replay the old patch." }; continue }
        throw error
      }
    }
    throw new Error("reflection did not settle")
  }
}
