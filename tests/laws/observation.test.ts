import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { fault } from "../../core/fault.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { carrier } from "../../adapters/model/carrier.ts"
import type { Notice } from "../../machine/observation.ts"
import { Observation } from "../../machine/observation.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class ScriptedModel implements Model {
  private readonly passes: (ModelEvent[] | "throw-timeout")[]

  constructor(passes: (ModelEvent[] | "throw-timeout")[]) {
    this.passes = passes
  }

  generate(): AsyncIterable<ModelEvent> {
    // Exhaustion is TERMINAL (a lawful empty pass), never a zero-event
    // stream: the carrier retries zero-event streams unboundedly, and
    // an injected no-op sleep would spin that retry into a hot loop.
    const pass = this.passes.shift() ?? [{ kind: "end", carry: null, usage: null } as ModelEvent]
    return (async function* () {
      if (pass === "throw-timeout") throw fault("model_timeout", { silenceMs: 60_000 })
      yield* pass
    })()
  }
}

const rig = async (passes: (ModelEvent[] | "throw-timeout")[], now?: () => number) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: carrier(new ScriptedModel(passes), { walls: { silenceMs: 5_000, progressMs: 30_000 }, sleep: async () => undefined, random: () => 0 }),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    baseDelayMs: 1,
    sleep: async () => undefined,
    ...(now === undefined ? {} : { now }),
  })
  const notices: Notice[] = []
  machine.observation.subscribe((notice) => notices.push(notice))
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hi" }] })
  await records.commit({ blocks: [input], headChanges: [] })
  return { machine, records, notices, input }
}

const states = (notices: readonly Notice[]) => notices.flatMap((n) => (n.kind === "state" ? [n.state] : []))
const collapse = <T,>(items: readonly T[]): T[] => items.filter((item, i) => i === 0 || item !== items[i - 1])

test("§10.6 the channel streams deltas and the settlement carries only the committed tip identity", async () => {
  const { machine, records, notices, input } = await rig([
    [{ kind: "reasoning", tokens: 5 }, { kind: "text", delta: "Hel" }, { kind: "text", delta: "lo" }, { kind: "end", carry: null, usage: null }],
  ])
  await machine.send(main, input.id)
  await machine.idle()
  const deltas = notices.filter((n) => n.kind === "delta").map((n) => (n.kind === "delta" ? n.text : ""))
  assert.deepEqual(deltas, ["Hel", "lo"])
  const settled = notices.find((n) => n.kind === "settled")
  assert.ok(settled !== undefined && settled.kind === "settled")
  const state = (await records.snapshot()).head(main)
  assert.equal(settled.tip, state?.tip)
  assert.deepEqual(collapse(states(notices).map((s) => s.phase)), ["generating", "reasoning", "generating", "idle"])
})

test("§10.7 settlement clears the activity register — already at the settled notice, not only at idle", async () => {
  const { machine, notices, input } = await rig([[{ kind: "text", delta: "done" }, { kind: "end", carry: null, usage: null }]])
  const idle = { busy: false, phase: "idle", text: "", reasoningTokens: 0, callTokens: 0, usage: null, fault: null, retryDelayMs: null }
  let atSettlement: ReturnType<typeof machine.observation.activityOf> | undefined
  machine.observation.subscribe((notice) => {
    if (notice.kind === "settled") atSettlement = machine.observation.activityOf(main)
  })
  await machine.send(main, input.id)
  await machine.idle()
  assert.deepEqual(atSettlement, idle)
  assert.deepEqual(machine.observation.activityOf(main), idle)
  assert.ok(notices.some((n) => n.kind === "settled"))
})

test("§10.12 an empty pass's structured fault reaches the channel before the idle notification", async () => {
  const { machine, notices, input } = await rig([[{ kind: "end", carry: null, usage: null }], [{ kind: "text", delta: "recovered" }, { kind: "end", carry: null, usage: null }]])
  await machine.send(main, input.id)
  await machine.idle()
  const faultIndex = notices.findIndex((n) => n.kind === "fault" && n.fault.code === "model_empty_pass")
  const idleIndex = notices.findIndex((n) => n.kind === "state" && n.state.phase === "idle")
  assert.ok(faultIndex >= 0)
  assert.ok(idleIndex > faultIndex)
})

test("§10.7 a notice is derived from the register, never a second vocabulary — replaying states reads the register's own truth", async () => {
  let clock = 0
  const observation = new Observation(() => (clock += 2000))
  const seen: Notice[] = []
  observation.subscribe((notice) => seen.push(notice))
  observation.begin(main)
  observation.event(main, { kind: "reasoning", tokens: 5 })
  observation.event(main, { kind: "reasoning", tokens: 12 })
  observation.event(main, { kind: "call", index: 0, tool: "sys_load", inputDelta: "{\"key\":", tokens: 3 })
  observation.event(main, { kind: "call", index: 0, tool: "sys_load", inputDelta: "\"x\"}", tokens: 4 })
  const last = states(seen).at(-1)
  const { text: _text, ...registerSansText } = observation.activityOf(main)
  assert.deepEqual(last, registerSansText)
})

test("§10.10 the heartbeat reaches the subscriber: reasoning and call token counts arrive as state, not only in the register", async () => {
  let clock = 0
  const { machine, notices, input } = await rig(
    [
      [
        { kind: "reasoning", tokens: 5 },
        { kind: "reasoning", tokens: 12 },
        { kind: "text", delta: "deep work" },
        { kind: "end", carry: null, usage: null },
      ],
    ],
    () => (clock += 2000),
  )
  await machine.send(main, input.id)
  await machine.idle()
  const ticks = states(notices).filter((s) => s.phase === "reasoning").map((s) => s.reasoningTokens)
  assert.deepEqual(ticks, [5, 12], "a live head reasoning for minutes must tick where the user looks, not freeze at zero")
})

test("§10.10 the provider's usage lands in the register with the terminal event and survives into the visible state", async () => {
  const usage = { input: 1200, output: 89, reasoning: 40 }
  const { machine, notices, input } = await rig([[{ kind: "text", delta: "done" }, { kind: "end", carry: null, usage }]])
  await machine.send(main, input.id)
  await machine.idle()
  const stated = states(notices).filter((s) => s.usage !== null).map((s) => s.usage)
  assert.deepEqual(stated, [usage], "the provider's word must reach the surface, not die inside the fold")
  assert.equal(machine.observation.activityOf(main).usage, null, "settlement clears the register, usage included")
})

test("§10.13 THE ROAD IS VISIBLE: a timed-out delivery states retrying with its fault and delay through the in-stream weather, and the next attempt clears it", async () => {
  const { machine, notices, input } = await rig(["throw-timeout", [{ kind: "text", delta: "alive" }, { kind: "end", carry: null, usage: null }]])
  await machine.send(main, input.id)
  await machine.idle()
  const retrying = states(notices).find((s) => s.phase === "retrying")
  assert.ok(retrying !== undefined, "the silent rung must be silent toward the record, never toward the surface")
  assert.equal(retrying.fault?.code, "model_timeout")
  assert.equal(retrying.retryDelayMs, 500) // the carrier's first rung, jitter pinned
  assert.ok(notices.some((n) => n.kind === "settled"))
  assert.deepEqual(machine.observation.activityOf(main).fault, null)
})

test("§10.13 a rested head keeps its stall readable in the register until ingress re-arms it", async () => {
  const good: ModelEvent[] = [{ kind: "text", delta: "re-armed" }, { kind: "end", carry: null, usage: null }]
  const empty: ModelEvent[] = [{ kind: "end", carry: null, usage: null }]
  const { machine, records, input } = await rig([empty, empty, empty, empty, empty, empty, good])
  await machine.send(main, input.id)
  await machine.idle()
  const rested = machine.observation.activityOf(main)
  assert.equal(rested.busy, false)
  assert.equal(rested.phase, "idle")
  assert.equal(rested.fault?.code, "model_stalled", "a head resting behind dead glass is the class this witness pins")
  const prod = msg({ role: "user", parts: [{ kind: "text", text: "are you there" }] })
  await records.commit({ blocks: [prod], headChanges: [] })
  await machine.send(main, prod.id)
  await machine.idle()
  const rearmed = machine.observation.activityOf(main)
  assert.equal(rearmed.fault, null)
  assert.equal(rearmed.busy, false)
})
