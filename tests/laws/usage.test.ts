import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import type { Provenance } from "../../core/block.ts"
import { Block, MESSAGE_TYPE, modelProvenance, passProvenance } from "../../core/block.ts"
import { foldRecordUsage, foldTrajectoryUsage, readPassStamp } from "../../core/usage.ts"

const msg = (text: string, provenance: Provenance, parents: readonly string[] = []): Block =>
  Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "text", text }] },
    provenance,
    parents: parents as never,
  })

const REF = { provider: "openai", model: "gpt-5" }

test("§10.10 the stamp reader is total: the canonical shape reads, everything else is no stamp", () => {
  const stamped = msg("a", passProvenance(REF, { input: 10, output: 2, reasoning: 1 }))
  assert.deepEqual(readPassStamp(stamped), { model: REF, usage: { input: 10, output: 2, reasoning: 1 } })
  // lawful absence: the provider stated nothing, the stamp still names the model
  const unstated = msg("b", passProvenance(REF, null))
  assert.deepEqual(readPassStamp(unstated), { model: REF, usage: null })
  // non-stamps: the plain model constant, machine provenance, malformed data
  assert.equal(readPassStamp(msg("c", modelProvenance)), undefined)
  assert.equal(readPassStamp(msg("d", { kind: "machine", data: { op: "delivery" } })), undefined)
  assert.equal(readPassStamp(msg("e", { kind: "model", data: { model: "not an object" } as JsonValue })), undefined)
  assert.equal(readPassStamp(msg("f", { kind: "model", data: { model: { provider: "p", model: "m" }, usage: { input: "x" } } as JsonValue })), undefined)
})

test("§10.10 a trajectory's cost walks first-parents; a record's cost counts each stamp once even when branches share history", () => {
  const a = msg("first", passProvenance(REF, { input: 100, output: 10, reasoning: null }))
  const b = msg("second", passProvenance(REF, { input: 50, output: 5, reasoning: 2 }), [a.id])
  const other = msg("branch", passProvenance({ provider: "openai", model: "gpt-5-mini" }, { input: 7, output: 3, reasoning: null }), [a.id])
  const blocks = new Map([a, b, other].map((x) => [x.id, x]))

  const line = foldTrajectoryUsage((id) => blocks.get(id), b.id)
  assert.equal(line.passes, 2) // a and b — the branch is not on this path
  assert.equal(line.input, 150)
  assert.equal(line.output, 15)
  assert.equal(line.reasoning, 2)

  // the whole record: a shared ancestor counts ONCE — a per-head sum
  // would bill `a` twice across the two branches
  const record = foldRecordUsage(blocks.values())
  assert.equal(record.passes, 3)
  assert.equal(record.input, 157)
  assert.deepEqual(Object.keys(record.models).sort(), ["openai:gpt-5", "openai:gpt-5-mini"])
  assert.equal(record.models["openai:gpt-5"]?.input, 150)
  assert.equal(record.models["openai:gpt-5-mini"]?.output, 3)
})
