import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { decodeJson, jsonText, type Json } from "../utils/json.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import { validateSchema } from "../utils/schema.ts"
import { boundedValue, RecordedValues, retentionLimits, type RetentionLimits } from "./recorded-values.ts"
import type { World } from "./world.ts"

const ref = { type: "string", pattern: REFERENCE_PATTERN }
const sources = { type: "array", minItems: 1, maxItems: 16, uniqueItems: true, items: ref }
const words = (maxLength: number) => ({ type: "string", minLength: 1, maxLength })
const entry = {
  type: "object", additionalProperties: false,
  required: ["kind", "claim", "scope", "basis", "status", "evidence", "counterevidence", "revisit"],
  properties: {
    kind: { enum: ["belief", "situation", "intention", "lesson"] },
    claim: words(1600), scope: words(800),
    basis: { enum: ["stated", "observed", "inferred"] },
    status: { enum: ["active", "resolved", "retracted"] },
    evidence: sources,
    counterevidence: { type: "array", maxItems: 16, uniqueItems: true, items: ref },
    revisit: words(800), cue: words(800), action: words(800),
  },
  oneOf: [
    { properties: { kind: { const: "intention" } }, required: ["cue", "action"] },
    { properties: { kind: { enum: ["belief", "situation", "lesson"] } }, not: { anyOf: [{ required: ["cue"] }, { required: ["action"] }] } },
  ],
}
const revision = {
  type: "object", additionalProperties: false, required: ["expected", "evidence", "changes"],
  properties: {
    expected: { anyOf: [ref, { type: "null" }] }, evidence: sources,
    changes: { type: "array", minItems: 1, maxItems: 64, items: {
      type: "object", additionalProperties: false, required: ["key", "entry"],
      properties: { key: { type: "string", pattern: "^[a-z][a-z0-9-]{0,79}$" }, entry: { anyOf: [entry, { type: "null" }] } },
    } },
  },
}

export const UNDERSTANDING_DEFINITION: ToolDefinition = {
  name: "understanding",
  description: "Read or revise the machine's current understanding of its person. read returns revision (null when absent) and entries. revise requires expected from that read, evidence for the revision, and changes keyed by stable topic slugs; each entry replaces that key, null archives it from the current view without erasing history. A successful revision returns the snapshot: use its receipt's result address as the next revision. A stale expected is refused: read again and reconsider against the new evidence. Entries distinguish stated, observed and inferred claims, scope, evidence, counterevidence and an observable revisit condition. Intentions also require cue and action; they record proposals only, never schedule or authorize work. References establish provenance, not truth. No confidence is inferred from repetition.",
  parameters: { type: "object", additionalProperties: false, required: ["op"], properties: {
    op: { enum: ["read", "revise"] }, ...revision.properties,
  }, oneOf: [
    { properties: { op: { const: "read" } }, maxProperties: 1 },
    { properties: { op: { const: "revise" } }, required: revision.required },
  ] },
}

type Revision = Readonly<{
  expected: string | null
  evidence: readonly string[]
  changes: readonly Readonly<{ key: string; entry: Json }>[]
}>
const VIA = "host:understanding"
const ID = "understanding"

/** One selected snapshot, published with its invocation receipt. The cache is
 * disposable; revisions, their evidence and the old views remain graph data. */
export class Understanding implements Tool {
  readonly definition = UNDERSTANDING_DEFINITION
  readonly #memory: Memory
  readonly #world: () => World
  readonly #records: RecordedValues
  readonly #limits: RetentionLimits

  constructor(memory: Memory, world: () => World, limits: RetentionLimits) {
    this.#memory = memory
    this.#world = world
    this.#records = new RecordedValues(memory, VIA)
    this.#limits = retentionLimits(limits)
  }

  read(head: Address = this.#world().head): Readonly<{ revision: string | null; entries: Json }> {
    const current = this.#records.at(head).get(ID)
    return { revision: current === undefined ? null : reference(current.address), entries: current?.value.entries ?? {} }
  }

  async revise(given: Revision, invocation?: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    validateSchema(given as Json, revision, "understanding revision")
    boundedValue(given as Json, this.#limits.valueBytes)
    if (new Set(given.changes.map(change => change.key)).size !== given.changes.length) throw new Error("understanding changes must name each key once")
    // Canonical bytes detach caller-owned data before waiting for writer admission.
    const argument = appendValue(this.#memory, given as Json)
    const update = decodeJson(this.#memory.get(argument)!.data()) as Revision
    const result = await this.#world().publish(VIA, head => {
      const current = this.#records.at(head).get(ID)
      const expected = current === undefined ? null : reference(current.address)
      if (update.expected !== expected) throw new Error("understanding revision conflict: read the current snapshot and reconsider the changes; do not blindly retry")
      const entries: Record<string, Json> = { ...(current?.value.entries as Record<string, Json> | undefined) }
      for (const change of update.changes) {
        if (change.entry === null) {
          if (!Object.hasOwn(entries, change.key)) throw new Error(`understanding entry does not exist: ${change.key}`)
          delete entries[change.key]
        } else entries[change.key] = change.entry
      }
      if (Object.keys(entries).length > this.#limits.entries) throw new Error(`at most ${this.#limits.entries} understanding entries may stand; archive resolved entries first`)
      if (current !== undefined && jsonText(entries) === jsonText(current.value.entries!)) return { value: current.address }
      const value = { id: ID, previous: expected, change: reference(argument), entries }
      boundedValue(value, this.#limits.valueBytes)
      return { value: appendValue(this.#memory, value) }
    }, invocation, signal)
    return result!.value
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    if (args.op === "read") return appendValue(memory, this.read())
    const { op: _, ...given } = args
    appendValue(memory, given, "understanding", (value, path) => { argumentEdge(memory, invocation.argument, value, path) })
    return this.revise(given as Revision, invocation, signal)
  }
}
