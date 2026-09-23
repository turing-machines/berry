import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentObject, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { decodeJson, encodeJson, jsonText, type Json } from "../utils/json.ts"
import { schemaDefinition, validateSchema } from "../utils/schema.ts"
import { render } from "../llmjson/index.ts"
import schema from "./understanding.schema.json" with { type: "json" }
import { accountProfile, accountProfileSchema, type AccountProfile } from "./account-profile.ts"
import { boundedValue, RecordedValues, retentionLimits, type RetentionLimits } from "./recorded-values.ts"
import type { World } from "./world.ts"

export const understandingSchema = decodeJson(encodeJson(schema)) as typeof schema
schemaDefinition(understandingSchema)
const entry = understandingSchema.additionalProperties
const ref = entry.properties.evidence.items
/** A revision names the passages it was derived from, as many as a review read: a review is bounded by its model's
 * window, not by a count (2026-09-23: a 24-passage batch of a call was refused three times at a count of 16). */
const revisionSources = { type: "array", minItems: 1, uniqueItems: true, items: ref }
const revision = {
  type: "object", additionalProperties: false, required: ["expected", "evidence", "changes"],
  properties: {
    expected: { anyOf: [ref, { type: "null" }] }, evidence: revisionSources,
    changes: { type: "array", minItems: 1, maxItems: 64, items: {
      type: "object", additionalProperties: false, required: ["key", "entry"],
      properties: { key: understandingSchema.propertyNames, entry: { anyOf: [entry, { type: "null" }] } },
    } },
  },
}

export const UNDERSTANDING_DEFINITION: ToolDefinition = {
  name: "understanding",
  description: "Read the current understanding snapshot and its revision, including entries omitted from the compact context. Claims distinguish stated, observed and inferred evidence, scope, counterevidence and revisit conditions. Intentions are proposals, never permissions or completed work. To revise understanding, call reflect with original evidence; its host validates and commits changes.",
  parameters: { type: "object", additionalProperties: false, required: ["op"], properties: { op: { const: "read" } } },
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

  /** How full the snapshot stands against the host's limits: a revision past either is refused, so reflection is told
   * before it gets there rather than failing there. */
  usage(head: Address = this.#world().head): Readonly<{ entries: number; maxEntries: number; bytes: number; maxBytes: number }> {
    const entries = this.read(head).entries
    return { entries: Object.keys(entries as object).length, maxEntries: this.#limits.entries, bytes: Buffer.byteLength(jsonText(entries)), maxBytes: this.#limits.valueBytes }
  }

  read(head: Address = this.#world().head): Readonly<{ revision: string | null; entries: Json; account?: AccountProfile }> {
    const current = this.#records.at(head).get(ID)
    return { revision: current === undefined ? null : reference(current.address), entries: current?.value.entries ?? {},
      ...(current?.value.account === undefined ? {} : { account: current.value.account as AccountProfile }) }
  }

  /** Account data belongs to its authenticated service. The reducer only edits entries; both live in the same
   * selected snapshot, so a concurrent account update also fences a stale reflection. */
  async syncAccount(given: AccountProfile, signal?: AbortSignal): Promise<void> {
    const account = accountProfile(given)
    await this.#world().publish(VIA, head => {
      const current = this.read(head)
      if (current.account && current.account.id !== account.id) throw new Error("account profile belongs to another account")
      if (jsonText(current.account ?? null) === jsonText(account)) return undefined
      const change = appendValue(this.#memory, { kind: "account-profile", account })
      const value = { id: ID, previous: current.revision, change: reference(change), account, entries: current.entries }
      boundedValue(value, this.#limits.valueBytes)
      return { value: appendValue(this.#memory, value) }
    }, undefined, signal)
  }

  /** A bounded view, derived anew from the selected graph, for automatic context. */
  portrait(head: Address = this.#world().head, bytes = 8000): Address {
    const current = this.read(head)
    const account = current.account === undefined ? "" : `${render(current.account, accountProfileSchema)}\n\n`
    const selected: Record<string, Json> = {}
    const entries = Object.entries(current.entries as Record<string, Json>).filter(([, value]) => (value as Record<string, Json>).status === "active")
    // Stated boundaries/preferences first; newer entries break ties. Everything
    // omitted remains available through the snapshot, never silently forgotten.
    entries.reverse().sort(([, a], [, b]) => Number((b as Record<string, Json>).basis === "stated") - Number((a as Record<string, Json>).basis === "stated"))
    for (const [key, value] of entries) {
      if (Buffer.byteLength(account + render({ ...selected, [key]: value }, understandingSchema)) <= bytes) selected[key] = value
    }
    return appendValue(this.#memory, `${account}${render(selected, understandingSchema)}\n\nSnapshot: ${current.revision ?? "none yet"}\nActive entries omitted: ${entries.length - Object.keys(selected).length}`)
  }

  /** The snapshot and the reflection receipt stand in the same publication.
   * Even no-change checks the expected revision under writer admission. */
  async finish(expected: string | null, entries: Json, evidence: readonly string[], report: Readonly<Record<string, Json>>, invocation?: ToolInvocation, signal?: AbortSignal, current: () => boolean = () => true): Promise<Address> {
    // Writer admission may wait. Validate and publish the same detached data.
    const held = decodeJson(encodeJson({ entries, evidence, report })) as { entries: Json; evidence: readonly string[]; report: Record<string, Json> }
    entries = held.entries
    evidence = held.evidence
    report = held.report
    validateSchema(entries, understandingSchema, "understanding")
    const before = this.read()
    const old = before.entries as Record<string, Json>, next = entries as Record<string, Json>
    const own = (value: Record<string, Json>, key: string): Json => Object.hasOwn(value, key) ? value[key]! : null
    const changes = [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(key => jsonText(own(old, key)) !== jsonText(own(next, key))).map(key => ({ key, entry: own(next, key) }))
    if (changes.length) validateSchema({ expected, evidence, changes }, revision, "understanding revision")
    const retained = appendValue(this.#memory, { expected, evidence, changes, report })
    boundedValue(entries, this.#limits.valueBytes)
    const result = await this.#world().publish("host:reflection", head => {
      if (!current()) throw new Error("reflection superseded by newer conversation evidence")
      const standing = this.read(head)
      if (expected !== standing.revision) throw new Error("understanding revision conflict: reconsider against the current snapshot")
      if (Object.keys(next).length > this.#limits.entries) throw new Error(`at most ${this.#limits.entries} understanding entries may stand`)
      const changed = jsonText(standing.entries) !== jsonText(entries)
      const value = changed ? { id: ID, previous: expected, change: reference(retained), entries,
        ...(standing.account === undefined ? {} : { account: standing.account }) } : undefined
      if (value !== undefined) boundedValue(value, this.#limits.valueBytes)
      const snapshot = value === undefined ? undefined : appendValue(this.#memory, value)
      const receipt = appendValue(this.#memory, { ...report, changed, status: changed ? "changed" : "unchanged", revision: snapshot === undefined ? expected : reference(snapshot), evidence })
      return { value: receipt, ...(snapshot === undefined ? {} : { effect: {
        kind: "input" as const, to: this.#world().sessions()[0]!.sessid,
        content: [{ kind: "data" as const, address: snapshot, mediaType: "application/json" }],
        options: { source: "machine" as const, origin: { via: VIA }, wake: false },
      } }) }
    }, invocation, signal)
    return result!.value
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
      const value = { id: ID, previous: expected, change: reference(argument), entries,
        ...(current?.value.account === undefined ? {} : { account: current.value.account }) }
      boundedValue(value, this.#limits.valueBytes)
      return { value: appendValue(this.#memory, value) }
    }, invocation, signal)
    return result!.value
  }

  async execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    argumentObject(memory, invocation.argument, this.definition)
    return appendValue(memory, this.read())
  }
}
