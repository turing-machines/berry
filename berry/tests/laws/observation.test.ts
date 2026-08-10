import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import type { Notice } from "../../machine/observation.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class ScriptedModel implements Model {
  private readonly passes: ModelEvent[][]

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(): AsyncIterable<ModelEvent> {
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

const rig = async (passes: ModelEvent[][]) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], applyRefs: [], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({
    records,
    blobs,
    model: new ScriptedModel(passes),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    baseDelayMs: 1,
    sleep: async () => undefined,
  })
  const notices: Notice[] = []
  machine.observation.subscribe((notice) => notices.push(notice))
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hi" }] })
  await records.commit({ blocks: [input], applyRefs: [], headChanges: [] })
  return { machine, records, notices, input }
}

test("§10.6 the channel streams deltas and the settlement carries only the committed tip identity", async () => {
  const { machine, records, notices, input } = await rig([
    [{ kind: "reasoning", volume: 5 }, { kind: "text", delta: "Hel" }, { kind: "text", delta: "lo" }, { kind: "end", carry: null }],
  ])
  await machine.send(main, { block: input.id })
  await machine.quiesce()
  const deltas = notices.filter((n) => n.kind === "delta").map((n) => (n.kind === "delta" ? n.text : ""))
  assert.deepEqual(deltas, ["Hel", "lo"])
  const settled = notices.find((n) => n.kind === "settled")
  assert.ok(settled !== undefined && settled.kind === "settled")
  const state = await records.getHead(await records.snapshot(), main)
  assert.equal(settled.tip, state?.tip)
  const phases = notices.filter((n) => n.kind === "status").map((n) => (n.kind === "status" ? n.phase : ""))
  assert.deepEqual(phases, ["generating", "reasoning", "generating", "idle"])
})

test("§10.7 settlement clears the activity register — already at the settled notice, not only at idle", async () => {
  const { machine, notices, input } = await rig([[{ kind: "text", delta: "done" }, { kind: "end", carry: null }]])
  let atSettlement: ReturnType<typeof machine.observation.activityOf> | undefined
  machine.observation.subscribe((notice) => {
    if (notice.kind === "settled") atSettlement = machine.observation.activityOf(main)
  })
  await machine.send(main, { block: input.id })
  await machine.quiesce()
  assert.deepEqual(atSettlement, { busy: false, phase: "idle", text: "", reasoningVolume: 0, callBytes: 0 })
  assert.deepEqual(machine.observation.activityOf(main), { busy: false, phase: "idle", text: "", reasoningVolume: 0, callBytes: 0 })
  assert.ok(notices.some((n) => n.kind === "settled"))
})

test("§16.4 a scheduler failure emits its structured fault before the idle notification", async () => {
  const { machine, notices, input } = await rig([[], [{ kind: "text", delta: "recovered" }, { kind: "end", carry: null }]])
  await machine.send(main, { block: input.id })
  await machine.quiesce()
  const faultIndex = notices.findIndex((n) => n.kind === "fault" && n.fault.code === "model_empty_pass")
  const idleIndex = notices.findIndex((n) => n.kind === "status" && n.phase === "idle")
  assert.ok(faultIndex >= 0)
  assert.ok(idleIndex > faultIndex)
})
