import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import type { Walls } from "../../machine/walls.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

type Pass = Readonly<{ events?: readonly ModelEvent[]; error?: string; delayMs?: number; forever?: "reasoning" }>

class ScriptedModel implements Model {
  private readonly passes: Pass[]

  constructor(passes: Pass[]) {
    this.passes = passes
  }

  generate(_config: ModelConfig, _context: unknown, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const pass = this.passes.shift() ?? {}
    return (async function* () {
      if (pass.error !== undefined) throw new Error(pass.error)
      if (pass.delayMs !== undefined) await sleepMs(pass.delayMs)
      if (signal.aborted) throw new Error("aborted")
      if (pass.forever === "reasoning") {
        for (let volume = 1; ; volume += 1) {
          await sleepMs(5)
          if (signal.aborted) throw new Error("aborted")
          yield { kind: "reasoning", volume } as ModelEvent
        }
      }
      yield* pass.events ?? []
    })()
  }
}

const text = (t: string): ModelEvent => ({ kind: "text", delta: t })
const end: ModelEvent = { kind: "end", carry: null }

const rig = async (passes: Pass[], walls?: Walls) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], applyRefs: [], headChanges: [Head.create(main, root.id)] })
  const sleeps: number[] = []
  const machine = new Machine({
    records,
    blobs,
    model: new ScriptedModel(passes),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    baseDelayMs: 10,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    ...(walls === undefined ? {} : { walls }),
  })
  const state = async () => {
    const s = await records.getHead(await records.snapshot(), main)
    assert.ok(s !== undefined)
    return s
  }
  const landedInputs = async (): Promise<readonly JsonValue[]> => {
    const at = await records.snapshot()
    const s = await records.getHead(at, main)
    assert.ok(s !== undefined)
    const landed: JsonValue[] = []
    let cursor: BlockId | undefined = s.tip
    while (cursor !== undefined) {
      const block = at.block(cursor)
      assert.ok(block !== undefined)
      const message = decodeMessage(block.payload)
      if (message.role === "user" && message.parts[0]?.kind === "block") {
        const wrapped = at.block(message.parts[0].block)
        if (wrapped !== undefined) landed.unshift(wrapped.payload)
      }
      cursor = block.parents[0]
    }
    return landed
  }
  const sendUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    await records.commit({ blocks: [block], applyRefs: [], headChanges: [] })
    await machine.send(main, { block: block.id })
    return block
  }
  return { records, machine, sleeps, state, sendUser, landedInputs }
}

const isTeaching = (payload: JsonValue, code: string): boolean => {
  if (!isJsonObject(payload) || !Array.isArray(payload["parts"])) return false
  const part = payload["parts"][0]
  return isJsonObject(part) && isJsonObject(part["value"]) && part["value"]["fault"] === code
}

test("§7.5 send makes an idle head runnable and the machine answers", async () => {
  const { machine, state, sendUser } = await rig([{ events: [text("answered"), end] }])
  await sendUser("hello")
  await machine.quiesce()
  const after = await state()
  assert.deepEqual(after.inputQueue, [])
  assert.equal(after.epoch >= 1, true)
})

test("§10.13 an empty pass costs one silent rung; the second over the same window lands as input", async () => {
  const { machine, sleeps, sendUser, landedInputs } = await rig([{}, {}, { events: [text("recovered"), end] }])
  await sendUser("hello")
  await machine.quiesce()
  assert.deepEqual(sleeps, [10]) // exactly one silent doubling delay
  const landed = await landedInputs()
  assert.ok(landed.some((p) => isTeaching(p, "model_empty_pass"))) // the failure became ordinary input
})

test("§10.13 wire faults retry silently with a doubling delay and never land as input", async () => {
  const { machine, sleeps, sendUser, landedInputs } = await rig([
    { error: "connection reset" },
    { error: "connection reset" },
    { events: [text("back"), end] },
  ])
  await sendUser("hello")
  await machine.quiesce()
  assert.deepEqual(sleeps, [10, 20])
  const landed = await landedInputs()
  assert.ok(!landed.some((p) => isTeaching(p, "model_transport")))
})

test("§10.11/§10.13 model_no_progress skips the silent rung and teaches from the first strike", async () => {
  const { machine, sleeps, sendUser, landedInputs } = await rig(
    [{ forever: "reasoning" }, { events: [text("moving again"), end] }],
    { silenceMs: 1000, progressMs: 40 },
  )
  await sendUser("hello")
  await machine.quiesce()
  assert.deepEqual(sleeps, []) // no silent rung
  const landed = await landedInputs()
  assert.ok(landed.some((p) => isTeaching(p, "model_no_progress")))
})

test("§10.13 the top rung is rest: two unheeded teachings end the loop; user ingress re-arms it", async () => {
  const { machine, state, sendUser } = await rig([
    {}, {}, {}, {}, {}, {}, // silent, teach, silent, teach, silent, rest — exactly six passes
    { events: [text("alive again"), end] },
  ])
  const faults: string[] = []
  machine.observation.subscribe((notice) => {
    if (notice.kind === "fault") faults.push(notice.fault.code)
  })
  await sendUser("hello")
  await machine.quiesce() // resolves BECAUSE the head rests instead of looping forever
  assert.ok(faults.includes("model_stalled"))
  const rested = await state()
  assert.equal(rested.inputQueue.length, 3) // the debt stays readable: the input and both teachings
  await sendUser("wake up")
  await machine.quiesce()
  const woken = await state()
  assert.deepEqual(woken.inputQueue, []) // re-armed: the pass settled and consumed the whole debt
  assert.ok(woken.epoch > rested.epoch)
})

test("§7.7 interrupt fires the running Step's signal and its cause lands through the queue", async () => {
  const { records, machine, sendUser, landedInputs } = await rig([
    { delayMs: 150, events: [text("too late"), end] },
    { events: [text("after the interrupt"), end] },
  ])
  await sendUser("start")
  await sleepMs(30) // the first pass is mid-generation
  const cause = msg({ role: "user", parts: [{ kind: "text", text: "changed my mind" }] })
  await records.commit({ blocks: [cause], applyRefs: [], headChanges: [] })
  await machine.interrupt(main, cause.id)
  await machine.quiesce()
  const landed = await landedInputs()
  const texts = landed
    .filter(isJsonObject)
    .map((p) => (Array.isArray(p["parts"]) && isJsonObject(p["parts"][0]) ? p["parts"][0]["text"] : undefined))
  assert.ok(texts.includes("changed my mind"))
})
