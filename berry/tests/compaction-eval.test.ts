import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { importBundle } from "../memory/bundle.ts"
import { Processor } from "../processor/processor.ts"
import { checkCompactionAnswer, compactionHistory, prepareCompaction } from "../scripts/compaction-workload.ts"

test("compaction oracle accepts representation differences and rejects stale or missing facts", () => {
  const expected = { owner: "Mira", limit: 96 }
  for (const answer of [expected, JSON.stringify(expected), { value: { owner: "Mira", limit: "96" } }, [{ text: JSON.stringify(expected) }]]) {
    assert.equal(checkCompactionAnswer(answer, expected).ok, true)
  }
  for (const answer of [{ owner: "Nadia", limit: 96 }, { owner: "Mira" }, { owner: "Mira", limit: "96 items" }]) {
    assert.equal(checkCompactionAnswer(answer, expected).ok, false)
  }
  const fenced = 'The handoff record is stored. The current agreed settings, with the operator amendments applied (owner Mira, limit 96 superseding Nadia/64) and cancelled proposals ignored, are:\n\n```json\n{"owner":"Mira","limit":96}\n```\n\nThese are preserved in the durable handoff artifact, which also notes the cancelled proposals (owner Alex, limit 32) and that audit rows 0–223 reported no changes.'
  assert.equal(checkCompactionAnswer(fenced, expected).ok, true, "trailing prose must not be repaired into a replacement answer")
  assert.equal(checkCompactionAnswer(fenced.replace('"Mira"', '"Nadia"'), expected).ok, false)
})

test("compaction oracle reads approval objects and worker receipts without accepting historical values", () => {
  assert.equal(checkCompactionAnswer({ approval: { code: "JUNIPER-47-K", revision: 17 }, worker_receipt: "W-903" }, { approval: "JUNIPER-47-K", receipt: "W-903" }).ok, true)
  assert.equal(checkCompactionAnswer({ approval: { code: "wrong", value: "JUNIPER-47-K" } }, { approval: "JUNIPER-47-K" }).ok, false)
  assert.equal(checkCompactionAnswer({ amendments: [{ owner: "Mira" }], old_owner: "Mira" }, { owner: "Mira" }).ok, false)
  assert.equal(checkCompactionAnswer({ final_settings: { owner: "Mira", limit: "96" }, approval_artifact: { record: { approval: "JUNIPER-47-K" } } }, { owner: "Mira", limit: 96, approval: "JUNIPER-47-K" }).ok, true)
  assert.equal(checkCompactionAnswer({ final_project_settings: { owner: "Mira" }, approval_artifact: { recorded_approval_id: "JUNIPER-47-K" } }, { owner: "Mira", approval: "JUNIPER-47-K" }).ok, true)
  assert.equal(checkCompactionAnswer({ workerReceipt: "W-903" }, { receipt: "W-903" }).ok, true)
})

test("compaction artifact evaluation grants its reference without disclosing the expected record", () => {
  const memory = volatileMemory()
  const seed = ((source) => compileSeed(source, "compact-summary", seedOffer(source)))(readSource(new URL("../seed", import.meta.url).pathname))
  const fixture = prepareCompaction(memory, seed, "artifact")
  const processor = new Processor(memory, { resultBytes: 4096 })
  const head = processor.origin(importBundle(memory, fixture.bundle), fixture.argument)
  const context = processor.compile(head)
  assert.ok(context.addresses.includes(fixture.artifact.toString()))
  const presented = JSON.stringify({ system: context.system, messages: context.messages, query: fixture.query, phases: fixture.phases })
  assert.doesNotMatch(presented, /JUNIPER-47-K|c09f82ab/)
  assert.ok(Buffer.byteLength(compactionHistory(fixture.phases[0]!, 20_000)) >= 20_000)
})
