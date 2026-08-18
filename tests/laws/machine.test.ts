import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { fault, isFault } from "../../core/fault.ts"
import { BLOB_TYPE, Block, MESSAGE_TYPE, PROCESS_TYPE, machineProvenance, sendSenderOf } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, processIdFor, mapKeyFrom } from "../../core/names.ts"
import { foldMap } from "../../core/store.ts"
import { decodeMessage } from "../../core/message.ts"
import type { Model, ModelCard, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { bytesToBase64 } from "../../machine/media.ts"
import type { RecordCommit } from "../../core/store-model.ts"
import type { WindowBudget } from "../../core/window.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import type { SystoolHandler } from "../../machine/systools.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { carrier, type CarrierWalls as Walls } from "../../adapters/model/carrier.ts"
import type { Meter } from "../../ports/meter.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")
const worker = headNameFrom("worker")

type Pass = Readonly<{ events?: readonly ModelEvent[]; error?: string; faultCode?: string; delayMs?: number; forever?: "reasoning"; quietAbort?: true }>

class ScriptedModel implements Model {
  private readonly passes: Pass[]
  private readonly zoo: readonly string[]
  readonly contexts: unknown[] = []
  readonly configs: ModelConfig[] = []

  constructor(passes: Pass[], zoo: readonly string[] = []) {
    this.passes = passes
    this.zoo = zoo
  }

  /** §10.22: the rig's card — the scripted model reads whatever the
   * witness declares; no declaration, no card (the whole degrade). */
  card(): Promise<ModelCard | undefined> {
    return Promise.resolve(this.zoo.length === 0 ? undefined : { modalities: this.zoo })
  }

  generate(config: ModelConfig, context: unknown, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.configs.push(config)
    this.contexts.push(context)
    // Exhaustion is TERMINAL (a lawful empty pass), never a zero-event
    // stream: the carrier retries zero-event streams unboundedly, and
    // an injected no-op sleep would spin that retry into a hot loop.
    const pass = this.passes.shift() ?? { events: [{ kind: "end", carry: null, usage: null } as ModelEvent] }
    return (async function* () {
      if (pass.error !== undefined) throw new Error(pass.error)
      if (pass.faultCode !== undefined) throw fault(pass.faultCode, { message: "provider refusal" })
      if (pass.quietAbort === true) {
        // A real provider stream often ends CLEAN under a cancel — no
        // throw, no events: the §10.12 verdict's corpse shape.
        while (!signal.aborted) await sleepMs(5)
        return
      }
      if (pass.delayMs !== undefined) await sleepMs(pass.delayMs)
      if (signal.aborted) throw new Error("aborted")
      if (pass.forever === "reasoning") {
        for (let tokens = 1; ; tokens += 1) {
          await sleepMs(5)
          if (signal.aborted) throw new Error("aborted")
          yield { kind: "reasoning", tokens } as ModelEvent
        }
      }
      yield* pass.events ?? []
    })()
  }
}

const text = (t: string): ModelEvent => ({ kind: "text", delta: t })
const call = (index: number, tool: string, input: JsonValue): ModelEvent => ({
  kind: "call",
  index,
  tool,
  inputDelta: JSON.stringify(input),
  tokens: 0,
})
const end: ModelEvent = { kind: "end", carry: null, usage: null }

type RigOpts = Readonly<{
  handlers?: Readonly<{ [tool: string]: SystoolHandler }>
  /** Interpose on the record door — fence-conflict witnesses inject a
   * competing commit between a handler's read and its settlement. */
  wrapCommit?: (base: MemoryRecords) => (change: RecordCommit) => Promise<void>
  /** Interpose on the snapshot reads — race witnesses fire an interrupt
   * inside the scheduler's own read window. */
  wrapSnapshot?: (base: MemoryRecords) => RecordStore["snapshot"]
  /** A second open head beside main. */
  worker?: boolean
  /** §10.5: what the scripted model reads as input. */
  modalities?: readonly string[]
  /** §10.18: the admitted provider fence behind the config reader. */
  providers?: readonly string[]
  /** §9.5/§10.5: the window budget behind the pool witnesses. */
  budget?: WindowBudget
  /** §10.20: the composition meter behind the scheduler's gate. */
  meter?: Meter
}>

const rig = async (passes: Pass[], walls?: Walls, opts?: RigOpts) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const door: RecordStore =
    opts?.wrapCommit === undefined && opts?.wrapSnapshot === undefined
      ? records
      : {
          line: records.line,
          snapshot: opts?.wrapSnapshot === undefined ? () => records.snapshot() : opts.wrapSnapshot(records),
          commit: opts?.wrapCommit === undefined ? (change) => records.commit(change) : opts.wrapCommit(records),
        }
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({
    blocks: [root],
    headChanges: [Head.create(main, root.id), ...(opts?.worker === true ? [Head.create(worker, root.id)] : [])],
  })
  const sleeps: number[] = []
  const model = new ScriptedModel(passes, opts?.modalities ?? [])
  // THE CARRIER wraps the rig's model exactly as composition wraps the
  // registry: the road (transport retries, walls) lives below the
  // port; its sleeps land in the same recorder, jitter pinned.
  const carried = carrier(model, {
    walls: walls ?? { silenceMs: 5_000, progressMs: 30_000 },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0,
  })
  const machine = new Machine({
    now: () => Date.now(),
    records: door,
    blobs,
    model: carried,
    config,
    table: SystoolTable.build(new Set()),
    handlers: opts?.handlers ?? SYSTOOL_HANDLERS,
    baseDelayMs: 10,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    ...(opts?.budget === undefined ? {} : { budget: opts.budget }),
    ...(opts?.meter === undefined ? {} : { meter: opts.meter }),
    ...(opts?.providers === undefined ? {} : { providers: opts.providers }),
  })
  const state = async () => {
    const s = (await records.snapshot()).head(main)
    assert.ok(s !== undefined)
    return s
  }
  const landedInputs = async (): Promise<readonly JsonValue[]> => {
    const at = await records.snapshot()
    const s = at.head(main)
    assert.ok(s !== undefined)
    const landed: JsonValue[] = []
    let cursor: BlockId | undefined = s.tip
    while (cursor !== undefined) {
      const block = at.block(cursor)
      assert.ok(block !== undefined)
      const message = decodeMessage(block.payload)
      if (message.role === "user" && message.parts[0]?.kind === "block") {
        let wrapped = at.block(message.parts[0].block)
        // §7.5: a send envelope is transparent — the landed INPUT is
        // the sent message, the sender a provenance fact beside it.
        if (wrapped !== undefined && sendSenderOf(wrapped.provenance) !== undefined) {
          const inner = decodeMessage(wrapped.payload)
          if (inner.role === "user" && inner.parts[0]?.kind === "block") wrapped = at.block(inner.parts[0].block)
        }
        if (wrapped !== undefined) landed.unshift(wrapped.payload)
      }
      cursor = block.parents[0]
    }
    return landed
  }
  const sendUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    await records.commit({ blocks: [block], headChanges: [] })
    await machine.send(main, block.id)
    return block
  }
  return { records, blobs, machine, model, sleeps, state, sendUser, landedInputs }
}

const isTeaching = (payload: JsonValue, code: string): boolean => {
  if (!isJsonObject(payload) || !Array.isArray(payload["parts"])) return false
  const part = payload["parts"][0]
  return isJsonObject(part) && isJsonObject(part["value"]) && part["value"]["fault"] === code
}

test("§7.5 send makes an idle head runnable and the machine answers", async () => {
  const { machine, state, sendUser } = await rig([{ events: [text("answered"), end] }])
  await sendUser("hello")
  await machine.idle()
  const after = await state()
  assert.deepEqual(after.inputQueue, [])
  assert.equal(after.epoch >= 1, true)
})

test("§7.7 a refused interrupt performs no act — no stale stop halts a head later born under that name", async () => {
  const { records, machine } = await rig([{ events: [text("first answer"), end] }])
  const late = headNameFrom("late")
  // The interrupt faults head_unknown — and must leave no armed flags behind.
  await assert.rejects(machine.interrupt(late), (e: unknown) => isFault(e) && e.fault.code === "head_unknown")
  // The name is minted fresh later (§6.6: never a reuse — it never
  // existed), BORN WITH ITS DEBT — the dangerous road, because a send
  // would re-arm the flags itself and mask the class.
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hello" }] })
  await records.commit({ blocks: [root, input], headChanges: [Head.create(late, root.id, [input.id])] })
  machine.wake(late)
  await machine.idle()
  // A stale stop pair would consume this very wake and return with the
  // debt standing forever; the healthy machine answers instead.
  const state = (await records.snapshot()).head(late)
  assert.ok(state !== undefined)
  assert.deepEqual(state.inputQueue, [])
  assert.ok(state.epoch >= 1)
})

test("§10.13 an empty pass costs one silent rung; the second over the same window lands as input", async () => {
  const { machine, sleeps, sendUser, landedInputs } = await rig([{ events: [end] }, { events: [end] }, { events: [text("recovered"), end] }])
  await sendUser("hello")
  await machine.idle()
  assert.deepEqual(sleeps, [10]) // exactly one silent doubling delay
  const landed = await landedInputs()
  assert.ok(landed.some((p) => isTeaching(p, "model_empty_pass"))) // the failure became ordinary input
})

test("§10.12 SILENCE ANSWERS RESULTS: an empty continuation pass rests the run — no rung, no teaching, no stalled pill; one head, any modality", async () => {
  // Witnessed live: a voice vendor said everything BEFORE its call,
  // owed no generation for the toolResponse, and the unbounded wait
  // spun "generating" forever. The verdict is the pass's SHAPE — an
  // empty answer to your own results is rest; to delivered input, a
  // fault (the next witness still climbs).
  const { machine, sleeps, sendUser, landedInputs } = await rig([
    { events: [text("noting"), call(0, "sys_store", { key: "notes/x", value: "v" }), end] },
    { events: [end] }, // the continuation answers with lawful silence
  ])
  await sendUser("hello")
  await machine.idle()
  assert.deepEqual(sleeps, [], "silence over results climbs no rung")
  const landed = await landedInputs()
  assert.ok(!landed.some((p) => isTeaching(p, "model_empty_pass")), "no teaching lands — the run simply rests")
  const register = machine.observation.activityOf(main)
  assert.equal(register.busy, false, "the register clears — no eternal spinner")
  assert.equal(register.fault, null, "rest is not a fault")
})

test("§10.13 the carrier retries transport below the port — its own backoff, no machine rung, nothing lands as input", async () => {
  const { machine, sleeps, sendUser, landedInputs } = await rig([
    { error: "connection reset" },
    { error: "connection reset" },
    { events: [text("back"), end] },
  ])
  await sendUser("hello")
  await machine.idle()
  assert.deepEqual(sleeps, [500, 1000], "the carrier's own backoff, jitter pinned — the machine never saw transport")
  const landed = await landedInputs()
  assert.ok(!landed.some((p) => isTeaching(p, "model_transport")))
})

test("§10.11/§10.13 model_no_progress skips the silent rung and teaches from the first strike", async () => {
  const { machine, sleeps, sendUser, landedInputs } = await rig(
    [{ forever: "reasoning" }, { events: [text("moving again"), end] }],
    { silenceMs: 1000, progressMs: 40 },
  )
  await sendUser("hello")
  await machine.idle()
  assert.deepEqual(sleeps, []) // no silent rung
  const landed = await landedInputs()
  assert.ok(landed.some((p) => isTeaching(p, "model_no_progress")))
})

test("§10.13 the top rung is rest: two unheeded teachings end the loop; user ingress re-arms it", async () => {
  const { machine, state, sendUser } = await rig([
    // a lawful stream always carries its end; six empty WORK passes
    { events: [end] }, { events: [end] }, { events: [end] }, { events: [end] }, { events: [end] }, { events: [end] }, // silent, teach, silent, teach, silent, rest
    { events: [text("alive again"), end] },
  ])
  const faults: string[] = []
  machine.observation.subscribe((notice) => {
    if (notice.kind === "fault") faults.push(notice.fault.code)
  })
  await sendUser("hello")
  await machine.idle() // resolves BECAUSE the head rests instead of looping forever
  assert.ok(faults.includes("model_stalled"))
  const rested = await state()
  assert.equal(rested.inputQueue.length, 3) // the debt stays readable: the input and both teachings
  await sendUser("wake up")
  await machine.idle()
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
  await records.commit({ blocks: [cause], headChanges: [] })
  await machine.interrupt(main, cause.id)
  await machine.idle()
  const landed = await landedInputs()
  const texts = landed
    .filter(isJsonObject)
    .map((p) => (Array.isArray(p["parts"]) && isJsonObject(p["parts"][0]) ? p["parts"][0]["text"] : undefined))
  assert.ok(texts.includes("changed my mind"))
})

test("§10.13 a compose fault is deterministic: no silent rung, teaching from the first strike, rest after two", async () => {
  const { records, blobs, machine, sleeps, state, sendUser } = await rig([]) // the provider is never reached
  // an already-declared prompt entry over binary bytes: the door cannot
  // read blob bytes at admission, so projection is where it faults —
  // deterministically, the same way on every rerun
  const before = await state()
  const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x81])
  const blob = await blobs.put(bytes)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "application/octet-stream", size: bytes.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const declaration = msg({ role: "system", parts: [{ kind: "block", block: descriptor.id }] }, [descriptor.id])
  const call = msg(
    { role: "tool_call", tool: "sys_store", input: { key: "system", value: [descriptor.id] }, targets: { block: declaration.id } },
    [before.tip, declaration.id],
  )
  const result = msg({ role: "tool_result", call: call.id, status: "ok", store: { key: "system", block: declaration.id } }, [call.id, declaration.id])
  await records.commit({ blocks: [descriptor, declaration, call, result], headChanges: [new Head(before).advance(result.id, 0)] })
  const faults: string[] = []
  machine.observation.subscribe((notice) => {
    if (notice.kind === "fault") faults.push(notice.fault.code)
  })
  await sendUser("hello")
  await machine.idle() // resolves BECAUSE the head rests instead of retrying the identical composition forever
  assert.deepEqual(sleeps, []) // the silent rung is skipped: an unchanged rerun ends identically by construction
  assert.ok(faults.includes("context_blob_not_text"))
  assert.ok(faults.includes("model_stalled")) // the top rung
  const rested = await state()
  assert.equal(rested.inputQueue.length, 3) // the input and both teachings stay readable
})

test("§10.13 an output fault takes the empty class: one silent rung, then the fault lands as teaching input", async () => {
  const big = "x".repeat(300_000) // beyond the codec's block bound
  const { machine, sleeps, sendUser, landedInputs } = await rig([
    { events: [text(big), end] },
    { events: [text(big), end] },
    { events: [text("recovered"), end] },
  ])
  await sendUser("hello")
  await machine.idle()
  assert.deepEqual(sleeps, [10]) // exactly one silent doubling delay — a rerun samples anew
  const landed = await landedInputs()
  assert.ok(landed.some((p) => isTeaching(p, "block_too_large"))) // the failure became ordinary input naming the bound
})

/** Every payload on the head's first-parent path, oldest first. */
const payloads = async (records: MemoryRecords, head = main): Promise<readonly JsonValue[]> => {
  const at = await records.snapshot()
  const s = at.head(head)
  assert.ok(s !== undefined)
  const chain: JsonValue[] = []
  let cursor: BlockId | undefined = s.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    assert.ok(block !== undefined)
    chain.unshift(block.payload)
    cursor = block.parents[0]
  }
  return chain
}

test("§9.4 the write refuses an off-path window boundary — the projection wedge is unconstructible", async () => {
  // an arrival listing once handed a foreign trajectory's window/after
  // to a machine taught to re-emit what it reads; bound, every later
  // pass would fault BEFORE generation with no gesture left to repair it
  const stray = msg({ role: "user", parts: [{ kind: "text", text: "foreign" }] })
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] }) // the rig's own genesis block
  const { records, machine, sendUser } = await rig([
    { events: [text("bounding"), call(0, "sys_store", { key: "window/after", value: stray.id }), end] },
    { events: [text("repairing"), call(0, "sys_store", { key: "window/after", value: root.id }), end] },
    { events: [text("rested"), end] },
  ])
  await records.commit({ blocks: [stray], headChanges: [] })
  await sendUser("bound the window")
  await machine.idle()
  const chain = await payloads(records)
  const results = chain.filter((p): p is { [k: string]: JsonValue } => isJsonObject(p) && p["role"] === "tool_result")
  // the foreign boundary refused at the write, teaching the hint
  const refused = results.find((r) => r["status"] === "fault")
  assert.ok(refused !== undefined && isJsonObject(refused["fault"]))
  assert.equal(refused["fault"]["code"], "window_after_off_path")
  // it never settled — the same store to the head's own history lands
  const settled = results.find((r) => r["status"] === "ok" && isJsonObject(r["store"]) && r["store"]["key"] === "window/after")
  assert.ok(settled !== undefined)
  assert.deepEqual(settled["store"], { key: "window/after", block: root.id })
})

const mediaPartsOf = (context: unknown): readonly JsonValue[] => {
  const window = (context as { window: readonly ({ projected?: readonly { kind: string }[] } & JsonValue)[] }).window
  return window.flatMap((entry) => (entry.projected ?? []).filter((part) => part.kind === "media")) as JsonValue[]
}

test("§10.3/§10.5 the prepared input materializes media the adapter's model reads; a text-only model keeps the compact descriptor", async () => {
  const bytes = new Uint8Array([1, 2, 3])
  const attach = async (rigged: Awaited<ReturnType<typeof rig>>) => {
    const blob = await rigged.blobs.put(bytes)
    const descriptor = Block.create({
      type: BLOB_TYPE,
      payload: { blob, mediaType: "image/png", size: bytes.byteLength },
      provenance: { kind: "adapter", data: { via: "http", name: "shot.png" } },
      parents: [],
    })
    const message = msg({ role: "user", parts: [{ kind: "text", text: "what is this?" }, { kind: "block", block: descriptor.id }] }, [descriptor.id])
    await rigged.records.commit({ blocks: [descriptor, message], headChanges: [] })
    await rigged.machine.send(main, message.id)
    await rigged.machine.idle()
  }

  // the adapter declares image input for its model — the pass sees the pixels
  const seeing = await rig([{ events: [text("a red square"), end] }, { events: [text("still here"), end] }], undefined, { modalities: ["image/*"] })
  await attach(seeing)
  const media = mediaPartsOf(seeing.model.contexts[0])
  assert.deepEqual(media, [{ kind: "media", mediaType: "image/png", data: bytesToBase64(bytes), name: "shot.png" }])
  // §10.3: history returns to the compact descriptor — the next pass carries no bytes
  await seeing.sendUser("and now?")
  await seeing.machine.idle()
  assert.deepEqual(mediaPartsOf(seeing.model.contexts[1]), [])
  assert.ok(JSON.stringify(seeing.model.contexts[1]).includes('"type":"blob"')) // the address and preview remain

  // a text-only model materializes nothing — visible degradation, never a guess
  const blind = await rig([{ events: [text("I hold a descriptor"), end] }])
  await attach(blind)
  assert.deepEqual(mediaPartsOf(blind.model.contexts[0]), [])
  assert.ok(JSON.stringify(blind.model.contexts[0]).includes('"mediaType":"image/png"'))
})

test("§10.3/§10.5 the continued sys_load of accepted binary bytes rides as media beside the rendered result", async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) // not UTF-8 — text materialization cannot hold it
  const blob = await new MemoryBlobs().put(bytes) // ids are pure of any store
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "image/jpeg", size: bytes.byteLength },
    provenance: { kind: "adapter", data: { via: "http", name: "photo.jpg" } },
    parents: [],
  })
  const rigged = await rig(
    [
      { events: [text("reading"), call(0, "sys_load", { block: descriptor.id }), end] },
      { events: [text("looked at it"), end] },
    ],
    undefined,
    { modalities: ["image/*"] },
  )
  await rigged.blobs.put(bytes)
  await rigged.records.commit({ blocks: [descriptor], headChanges: [] })
  await rigged.sendUser("look at the photo")
  await rigged.machine.idle()
  const continuation = rigged.model.contexts[1] as { window: readonly ({ media?: readonly JsonValue[] } & JsonValue)[] }
  const carried = continuation.window.flatMap((entry) => entry.media ?? [])
  assert.deepEqual(carried, [{ kind: "media", mediaType: "image/jpeg", data: bytesToBase64(bytes), name: "photo.jpg" }])
})

test("§7.7 the user's interrupt is an ACT, never a failure: a pass folding EMPTY under its own cancel is not judged — no fault notice, no stalled pill, and the next ask runs clean", async () => {
  // The live glass: a message sent then cancelled mid-pass showed
  // `model_empty_pass · stalled` over an empty feed — the wire ended
  // clean under the abort, the pass folded empty, and the §10.12
  // verdict judged the corpse of the user's own act.
  const { machine, state, sendUser } = await rig([
    { quietAbort: true },
    { events: [text("answered at last"), end] },
  ])
  const notices: string[] = []
  const unsubscribe = machine.observation.subscribe((notice) => notices.push(notice.kind))
  await sendUser("start")
  await sleepMs(30) // the first pass is mid-generation
  await machine.interrupt(main) // the stop button: no cause
  await machine.idle()
  unsubscribe()
  assert.ok(!notices.includes("fault"), "a cancel is never dressed as model_empty_pass")
  assert.equal(machine.observation.activityOf(main).fault, null, "no stalled pill stands on a healthy line")
  await sendUser("continue")
  await machine.idle()
  assert.deepEqual((await state()).inputQueue, [], "the next ask ran clean — no ladder, no rest")
})

test("§7.7/§16.3 a bare interrupt cancels the WHOLE debt: the queue flushes, nothing restarts, new ingress runs only the new input", async () => {
  // the live glass, twice: the stop button once restarted the very
  // generation the user had just cancelled; fixed, it then left the
  // cancelled input queued forever — the glass spun on the count, and
  // the next ingress (or boot) fired the cancelled question and burned
  // a pass the user never asked for
  const { machine, model, state, sendUser, landedInputs } = await rig([
    { delayMs: 150, events: [text("too late"), end] },
    { events: [text("answered at last"), end] },
  ])
  await sendUser("start")
  await sleepMs(30) // the first pass is mid-generation
  await machine.interrupt(main) // the stop button: no cause
  await machine.idle() // resolves BECAUSE the head idles instead of re-running the pass
  const rested = await state()
  assert.deepEqual(rested.inputQueue, []) // §7.7: the cancel flushed the debt — nothing left to fire later
  assert.equal(model.contexts.length, 1) // the cancelled generation was not restarted
  await sendUser("continue")
  await machine.idle()
  const landed = await landedInputs()
  const texts = landed
    .filter(isJsonObject)
    .map((p) => (Array.isArray(p["parts"]) && isJsonObject(p["parts"][0]) ? p["parts"][0]["text"] : undefined))
  assert.ok(texts.includes("continue")) // the new question is answered input (§7.6)
  assert.ok(!texts.includes("start")) // the cancelled one never lands — the flush was the user's own loud act
  assert.deepEqual((await state()).inputQueue, [])
})

test("§7.7/§5.12 a stop survives restart: boot re-arms nothing the cancel flushed or terminalized", async () => {
  // the leak the flush exists to kill: a stopped head with a queued
  // debt — or a cancelled strand at its tip, which the §16.5 walk once
  // read as a continuation owed — woke at the next boot and burned a
  // pass with nobody watching
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let entered: () => void = () => {}
  const running = new Promise<void>((resolve) => {
    entered = resolve
  })
  const inner = SYSTOOL_HANDLERS["sys_store"]
  assert.ok(inner !== undefined)
  const slow: SystoolHandler = async (ctx) => {
    entered()
    await gate
    return inner(ctx)
  }
  const { records, blobs, machine, model, sendUser } = await rig(
    [{ events: [text("working"), call(0, "sys_store", { key: "memory/cut", value: 1 }), end] }],
    undefined,
    { handlers: { ...SYSTOOL_HANDLERS, sys_store: slow } },
  )
  await sendUser("go")
  await running // the settlement committed; the call is executing
  await machine.interrupt(main) // the stop button: no cause
  release()
  await machine.idle() // the strand settles call_interrupted; the queue flushed with the fence
  const calls = model.contexts.length
  // a fresh machine over the same record — the §5.12 boot path
  const reborn = new Machine({ now: () => Date.now(), records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS, baseDelayMs: 10 })
  await reborn.start()
  await reborn.idle()
  assert.equal(model.contexts.length, calls) // boot scheduled no pass: the record itself carries the cancel
  const after = (await records.snapshot()).head(main)
  assert.ok(after !== undefined)
  assert.deepEqual(after.inputQueue, [])
})

test("§7.7/§7.9 an interrupt fences the executing batch: the fenced result never lands, the strand settles cancelled, the head rests", async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let entered: () => void = () => {}
  const running = new Promise<void>((resolve) => {
    entered = resolve
  })
  const inner = SYSTOOL_HANDLERS["sys_store"]
  assert.ok(inner !== undefined)
  const slow: SystoolHandler = async (ctx) => {
    entered()
    await gate
    return inner(ctx)
  }
  const { records, machine, sendUser } = await rig(
    [
      {
        events: [
          text("two stores"),
          call(0, "sys_store", { key: "memory/a", value: 1 }),
          call(1, "sys_store", { key: "memory/b", value: 2 }),
          end,
        ],
      },
      { events: [text("acknowledged"), end] },
    ],
    undefined,
    { handlers: { ...SYSTOOL_HANDLERS, sys_store: slow } },
  )
  await sendUser("go")
  await running // the settlement committed; the first barrier is executing
  await machine.interrupt(main) // the epoch bump is the fence (§7.7)
  release()
  await machine.idle() // resolves BECAUSE the bare interrupt rests the head after terminalizing (§7.7)
  const chain = await payloads(records)
  const results = chain.filter((p): p is { [k: string]: JsonValue } => isJsonObject(p) && p["role"] === "tool_result")
  // the ok result composed under the stale fence never landed — both
  // calls settle by the §7.9 table, flavored by what severed them
  assert.equal(results.filter((r) => r["status"] === "cancelled").length, 2)
  assert.ok(results.every((r) => r["status"] !== "ok"))
  assert.ok(results.every((r) => isJsonObject(r["fault"]) && r["fault"]["code"] === "call_interrupted"))
  // a stop must stop: the continuation is a debt the next ingress pays,
  // never a pass the cancelled head runs on its own
  assert.ok(!chain.some((p) => isJsonObject(p) && p["role"] === "assistant" && Array.isArray(p["parts"]) && isJsonObject(p["parts"][0]) && p["parts"][0]["text"] === "acknowledged"))
  await sendUser("go on")
  await machine.idle()
  const after = await payloads(records)
  // the re-armed pass read the cancellations and the new input together
  assert.ok(after.some((p) => isJsonObject(p) && p["role"] === "assistant" && Array.isArray(p["parts"]) && isJsonObject(p["parts"][0]) && p["parts"][0]["text"] === "acknowledged"))
})

test("§7.5 a send to the sending head itself is one advance carrying its own arrival — settled ok, landed next pass", async () => {
  const { machine, state, sendUser, landedInputs } = await rig([
    { events: [text("note to self"), call(0, "sys_send", { to: "main", value: "note to self" }), end] },
    { events: [text("read it"), end] },
  ])
  await sendUser("go")
  await machine.idle() // resolves BECAUSE the commit carries one change for the one name — never commit_head_repeated
  const landed = await landedInputs()
  assert.ok(
    landed.some(
      (p) => isJsonObject(p) && p["role"] === "assistant" && Array.isArray(p["parts"]) && isJsonObject(p["parts"][0]) && p["parts"][0]["text"] === "note to self",
    ),
  ) // the pinned words came back as the head's own next input
  assert.equal((await state()).inputQueue.length, 0)
})

test("§7.5/§21 a settled sys_send wakes the idle target: the second head answers with no external ingress", async () => {
  const { records, machine, sendUser } = await rig(
    [
      { events: [text("for worker"), call(0, "sys_send", { to: "worker", value: "for worker" }), end] },
      { events: [text("done"), end] },
      { events: [text("done"), end] },
    ],
    undefined,
    { worker: true },
  )
  await sendUser("go")
  await machine.idle()
  const w = (await records.snapshot()).head(worker)
  assert.ok(w !== undefined)
  assert.equal(w.inputQueue.length, 0) // delivered AND consumed: the woken target ran its own pass
  assert.ok(w.epoch >= 1)
})

test("§7.5 a target that advanced between the handler's read and the commit loses nothing: the foreign fence recomposes", async () => {
  let raced = false
  const { records, machine, sendUser } = await rig(
    [
      { events: [text("for worker"), call(0, "sys_send", { to: "worker", value: "for worker" }), end] },
      { events: [text("done"), end] },
      { events: [text("done"), end] },
    ],
    undefined,
    {
      worker: true,
      wrapCommit: (base) => async (change) => {
        if (!raced && change.headChanges.some((c) => c.name === worker && c.enqueued.length > 0)) {
          raced = true
          // the target settles a pass of its own between read and commit
          const s = (await base.snapshot()).head(worker)
          assert.ok(s !== undefined)
          const moved = msg({ role: "assistant", parts: [{ kind: "text", text: "worker moved" }] }, [s.tip])
          await base.commit({ blocks: [moved], headChanges: [new Head(s).advance(moved.id, 0)] })
        }
        await base.commit(change)
      },
    },
  )
  await sendUser("go")
  await machine.idle()
  assert.equal(raced, true)
  // the message landed despite the race — the send settled ok, nothing stranded
  const chain = await payloads(records)
  assert.ok(chain.some((p) => isJsonObject(p) && p["role"] === "tool_result" && p["status"] === "ok" && isJsonObject(p["enqueued"])))
  const w = await payloads(records, worker)
  assert.ok(
    w.some((p) => {
      if (!isJsonObject(p) || p["role"] !== "user" || !Array.isArray(p["parts"])) return false
      const part = p["parts"][0]
      return isJsonObject(part) && part["kind"] === "block"
    }),
  ) // the sent block landed on the target's trajectory
})

test("§11.13 boot is boot: the machine's housekeeping LEAVES the input queue at boot — the graph keeps the block, no pass wakes, the next word carries no echo", async () => {
  // The live scenario: a machine restart revived two adapters, their
  // suspended marks and boot lines woke the model, and it narrated
  // itself at the user unprompted — with a hundred services, a storm.
  const { records, blobs, model } = await rig([{ events: [text("caught up"), end] }])
  const at = await records.snapshot()
  const state = at.head(main)
  assert.ok(state !== undefined)
  const spawn = msg({ role: "tool_call", tool: "sys_spawn", input: {}, targets: {} }, [state.tip])
  const suspended = Block.create({
    type: PROCESS_TYPE,
    payload: { process: processIdFor(main, spawn.id), event: "suspended" },
    provenance: machineProvenance("test"),
    // §4.7: a process record exposes its launching call as a parent.
    parents: [spawn.id],
  })
  await records.commit({ blocks: [spawn, suspended], headChanges: [new Head(state).enqueue([suspended.id])] })
  // A fresh machine over the same record — the §5.12 boot path.
  const reborn = new Machine({ now: () => Date.now(), records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS, baseDelayMs: 10, sleep: async () => {} })
  await reborn.start()
  await reborn.idle()
  assert.equal(model.contexts.length, 0) // the machine kept quiet — data in the graph, nobody poked
  // §11.13: BOOT HEALS the queue by reading — the housekeeping entry
  // left it at start(), so every reader of the bare length (the feed,
  // the pulse, the badge) is truthful by construction, and the graph
  // still keeps the block whole.
  const healed = (await records.snapshot()).head(main)
  assert.ok(healed !== undefined)
  assert.deepEqual(healed.inputQueue, [], "the healed queue holds no housekeeping")
  assert.ok((await records.snapshot()).block(suspended.id) !== undefined, "the graph keeps every block — healing drops queue entries, never facts")
  // The next user word wakes ONE pass that carries NO housekeeping echo.
  const word = msg({ role: "user", parts: [{ kind: "text", text: "are we back?" }] })
  await records.commit({ blocks: [word], headChanges: [] })
  await reborn.send(main, word.id)
  await reborn.idle()
  assert.equal(model.contexts.length, 1)
  const window = JSON.stringify(model.contexts[0])
  assert.ok(!window.includes('"suspended"'), "housekeeping lives in the graph, never in the pass")
  const after = (await records.snapshot()).head(main)
  assert.ok(after !== undefined)
  assert.deepEqual(after.inputQueue, [])
})

test("§10.8 an announced client enters the system region as ANNOUNCEMENTS, keyed by name — the latest statement replaces; nothing of it settles", async () => {
  const { records, machine, model, sendUser, state } = await rig([{ events: [text("seen"), end] }])
  machine.announce("glass", "renders plaintext only")
  machine.announce("glass", "renders markdown and images")
  await sendUser("hello")
  await machine.idle()
  const composed = JSON.stringify(model.contexts[0])
  assert.ok(composed.includes("ANNOUNCEMENTS"))
  assert.ok(composed.includes("glass: renders markdown and images"))
  // keyed by client name: one entry per client, the latest statement.
  assert.ok(!composed.includes("renders plaintext only"))
  // the statement is runtime memory, never a record
  const at = await records.snapshot()
  let cursor: BlockId | undefined = (await state()).tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    assert.ok(block !== undefined)
    assert.ok(!JSON.stringify(block.payload).includes("renders markdown"))
    cursor = block.parents[0]
  }
})

test("§14.15 a settlement the store refuses settles as the call's own fault — the name race's loser keeps running and the store boots clean", async () => {
  // two heads emit sys_run(name: "workers/w") concurrently; the loser's
  // settlement commit throws head_name_reused at the store — once, that
  // rethrow looped the scheduler forever and a restart could not boot
  const input = msg({ role: "user", parts: [{ kind: "text", text: "start" }] }) // sendUser("start") mints this exact id
  let raced = false
  const { records, blobs, machine, sendUser } = await rig(
    [
      { events: [text("spawning"), call(0, "sys_run", { name: "workers/w", value: input.id }), end] },
      { events: [text("noted"), end] },
    ],
    undefined,
    {
      wrapCommit: (base) => async (change) => {
        if (!raced && change.headChanges.some((c) => (c.name as string) === "workers/w" && c.expect === null)) {
          raced = true
          const s = (await base.snapshot()).head(main)
          assert.ok(s !== undefined)
          await base.commit({ blocks: [], headChanges: [Head.create(headNameFrom("workers/w"), s.tip)] })
        }
        await base.commit(change)
      },
    },
  )
  await sendUser("start")
  await machine.idle() // resolves BECAUSE the refused settlement recomposed instead of rethrowing forever
  assert.equal(raced, true)
  const chain = await payloads(records)
  const results = chain.filter((p): p is { [k: string]: JsonValue } => isJsonObject(p) && p["role"] === "tool_result")
  const lost = results.find((r) => r["status"] === "fault")
  assert.ok(lost !== undefined && isJsonObject(lost["fault"]))
  assert.equal(lost["fault"]["code"], "head_name_reused")
  // the machine kept running: the continuation pass answered the fault
  assert.ok(
    chain.some(
      (p) => isJsonObject(p) && p["role"] === "assistant" && Array.isArray(p["parts"]) && isJsonObject(p["parts"][0]) && p["parts"][0]["text"] === "noted",
    ),
  )
  // a restart over the same store boots cleanly — recovery keeps the settled fault, no throw
  const restarted = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new ScriptedModel([]),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    sleep: async () => {},
  })
  await restarted.start()
  await restarted.idle()
})

test("§7.7 an interrupt landing between loop entry and Step start prevents the pass — the flags are re-checked once the live controller registers", async () => {
  // the race: the loop consumed the flags, then the interrupt landed
  // while the loop was still reading state — it aborted a dead
  // controller, bumped the epoch BEFORE the Step captured its snapshot,
  // and the pass the user had just cancelled ran to completion
  let reads = 0
  let armed: (() => Promise<void>) | undefined
  const { machine, model, state, sendUser } = await rig(
    [{ events: [text("too late"), end] }, { events: [text("resumed"), end] }],
    undefined,
    {
      wrapSnapshot: (base) => async () => {
        const result = await base.snapshot()
        reads += 1
        // reads 1-2 are the send's own (target resolve, fence retry);
        // read 3 is the scheduler's recovery read: after the flag
        // consumption, before the Step — the interrupt lands inside the
        // window
        if (reads === 3 && armed !== undefined) {
          const fire = armed
          armed = undefined
          await fire()
        }
        return result
      },
    },
  )
  armed = () => machine.interrupt(main)
  await sendUser("start")
  await machine.idle() // resolves BECAUSE the re-check rests the head instead of running the cancelled pass
  assert.equal(armed, undefined) // the interrupt fired inside the window
  assert.equal(model.contexts.length, 0) // the cancelled pass never started — no provider spend, no settled assistant
  assert.deepEqual((await state()).inputQueue, []) // §7.7: the cancel flushed the debt with its own fence
})

test("§7.7/§10.13 an interrupt cuts a ladder delay — a stop never waits out the backoff", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new ScriptedModel([{ error: "connection reset" }]),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    baseDelayMs: 60_000, // the real sleep: only the interrupt can end this test in time
  })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hello" }] })
  await records.commit({ blocks: [input], headChanges: [] })
  const started = Date.now()
  await machine.send(main, input.id)
  for (let i = 0; i < 500 && machine.observation.activityOf(main).phase !== "retrying"; i += 1) await sleepMs(2)
  assert.equal(machine.observation.activityOf(main).phase, "retrying") // the wire rung began its 60s delay
  await machine.interrupt(main)
  await machine.idle() // resolves BECAUSE the interrupt cut the sleep
  assert.ok(Date.now() - started < 5_000)
})

test("§16.4 a scheduler failure states its fault before the idle notification", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  // §7.11 THE RECORD WAKES: the loop starts on the commit itself, so the
  // explosion arms ON the commit — the woken loop's first snapshot read
  // is then deterministically the one that rejects.
  let armed = false
  let explode = false
  const door: RecordStore = {
    line: records.line,
    snapshot: async () => {
      if (explode) {
        explode = false
        throw new Error("store exploded")
      }
      return records.snapshot()
    },
    commit: async (change) => {
      await records.commit(change)
      if (armed) {
        armed = false
        explode = true
      }
    },
  }
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({
    now: () => Date.now(),
    records: door,
    blobs,
    model: new ScriptedModel([]),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    sleep: async () => {},
  })
  const notices: string[] = []
  machine.observation.subscribe((notice) => notices.push(notice.kind))
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hello" }] })
  await records.commit({ blocks: [input], headChanges: [] })
  armed = true // the send's commit arms it; the woken loop's snapshot read rejects the whole loop
  await machine.send(main, input.id)
  await machine.idle()
  assert.ok(notices.includes("fault"))
  // §16.4: the structured fault lands BEFORE the idle notification — the
  // register never reads clean-idle ahead of the failure it swallowed.
  // (The send's own §10.6 queue notice lawfully precedes both.)
  assert.equal(notices.filter((kind) => kind !== "queue")[0], "fault")
  const after = machine.observation.activityOf(main)
  assert.equal(after.busy, false)
  assert.equal(after.fault?.code, "scheduler_failed") // the governing fault survives idlence
})

test("§14.11/§7.5 the scheduler never runs a driven callee — a send to call/ enqueues, and no pass starts", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  const callee = headNameFrom("call/" + "a".repeat(8))
  await records.commit({ blocks: [root], headChanges: [Head.create(callee, root.id)] })
  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new ScriptedModel([]), // any pass would fault loudly — the witness is that none begins
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    sleep: async () => {},
  })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "for the callee" }] })
  await records.commit({ blocks: [input], headChanges: [] })
  await machine.send(callee, input.id)
  await machine.idle()
  // The enqueue landed — the DRIVER's next pass reads it (§14.11); the
  // scheduler's wake gate refused, so no second stepper raced it.
  const state = (await records.snapshot()).head(callee)
  assert.equal(state?.inputQueue.length, 1)
  assert.equal(machine.observation.activityOf(callee).busy, false)
  assert.equal(machine.observation.activityOf(callee).fault, null)
})

test("§10.13 model_rejected skips the silent rung — a provider's 4xx refusal teaches from the first strike, never spins", async () => {
  const { machine, sleeps, sendUser, landedInputs } = await rig([
    { faultCode: "model_rejected" },
    { events: [text("repaired"), end] },
  ])
  await sendUser("hello")
  await machine.idle()
  assert.deepEqual(sleeps, []) // no silent doubling delay: deterministic, not the wire's
  const landed = await landedInputs()
  assert.ok(landed.some((p) => isTeaching(p, "model_rejected")))
})

test("§18.3 stop(): scheduling ends before the drains — the live pass aborts, stop resolves, and no wake schedules after", async () => {
  const { machine, model, sendUser } = await rig([{ forever: "reasoning" }, { events: [text("never"), end] }])
  await sendUser("work")
  await sleepMs(30)
  assert.equal(model.contexts.length, 1) // the pass is live and streaming
  await machine.stop() // the abort ends the loop; a live machine once started a fresh model call after the signal
  machine.wake(main)
  await sleepMs(30)
  assert.equal(model.contexts.length, 1) // nothing scheduled under the drains
})

test("§10.20 an exhausted budget rests the head BEFORE any spend; a topped-up ceiling resumes without restart and the meter hears the pass", async () => {
  let spent = 10
  let budget: number | null = 10
  const meter: Meter = {
    record: (_model, usage) => {
      spent += usage.input + usage.output
    },
    reading: () => ({ spent, budget, unit: "tokens" }),
  }
  const { machine, state, sendUser, landedInputs } = await rig(
    [{ events: [text("answered"), { kind: "end", carry: null, usage: { input: 7, output: 3, reasoning: null } }] }],
    undefined,
    { meter },
  )
  const before = await state()
  await sendUser("hello")
  await machine.idle()
  // the gate refused before the provider: nothing settled, the debt
  // stays owed and readable, no teaching landed
  const rested = await state()
  assert.equal(rested.tip, before.tip)
  assert.equal(rested.inputQueue.length, 1)
  assert.equal(machine.observation.activityOf(main).fault?.code, "model_budget_exhausted")
  assert.equal((await landedInputs()).length, 0)
  // top up — a live reading is composition's — and wake: the pass runs,
  // the meter hears the provider's word
  budget = null
  machine.wake(main)
  await machine.idle()
  const after = await state()
  assert.deepEqual(after.inputQueue, [])
  assert.ok(after.epoch > rested.epoch)
  assert.equal(spent, 20) // 10 seeded + 7 in + 3 out
})

test("§10.5 the whole image prices from one pool: an over-window literal prompt entry skips, a fat tool omits, the listing elides — each with its stated notice", async () => {
  const sizeOf = (block: Block): number => JSON.stringify(block.payload).length
  const { records, machine, model, state, sendUser } = await rig([{ events: [text("ok"), end] }], undefined, {
    budget: { max: 1_200, sizeOf, unit: "chars", perToken: 3 },
  })
  const before = await state()
  // an already-standing map: one committed chain of call/result pairs
  const blocks: Block[] = []
  let cursor = before.tip
  const pair = (key: string, target: Block): void => {
    const call = msg({ role: "tool_call", tool: "sys_store", input: { key, value: target.id }, targets: { block: target.id } }, [cursor, target.id])
    const result = msg({ role: "tool_result", call: call.id, status: "ok", store: { key, block: target.id } }, [call.id, target.id])
    blocks.push(target, call, result)
    cursor = result.id
  }
  const keep = msg({ role: "assistant", parts: [{ kind: "text", text: "keep this rule close" }] })
  const flood = msg({ role: "assistant", parts: [{ kind: "text", text: "flood ".repeat(1_000) }] }) // ~6k chars — over the whole pool
  blocks.push(keep, flood)
  pair("system", msg({ role: "system", parts: [{ kind: "block", block: keep.id }, { kind: "block", block: flood.id }] }, [keep.id, flood.id]))
  pair("tools/fat", msg({ role: "assistant", parts: [{ kind: "json", value: { description: "fat ".repeat(1_500), input: { type: "object" }, body: `sha256:${"ab".repeat(32)}` } }] }))
  for (let i = 0; i < 12; i += 1) {
    pair(`notes/${String(i).padStart(2, "0")}`, msg({ role: "assistant", parts: [{ kind: "text", text: `standing note number ${i} with enough words to carry a preview` }] }))
  }
  // §19.2-style boundary: composition starts past the setup, so the
  // pairs above are store, not window — the pool is the wall's own
  const bcall = msg({ role: "tool_call", tool: "sys_store", input: { key: "window/after", value: cursor }, targets: { block: cursor } }, [cursor])
  const bresult = msg({ role: "tool_result", call: bcall.id, status: "ok", store: { key: "window/after", block: cursor } }, [bcall.id, cursor])
  blocks.push(bcall, bresult)
  await records.commit({ blocks, headChanges: [new Head(before).advance(bresult.id, 0)] })

  await sendUser("hello")
  await machine.idle()
  const context = model.contexts[0] as Readonly<{ system: readonly JsonValue[]; tools: readonly { name: string }[]; brief: string }> | undefined
  assert.ok(context !== undefined)
  const system = JSON.stringify(context.system)
  assert.ok(system.includes("keep this rule close")) // the fitting entry stands
  assert.ok(!system.includes("flood flood")) // the over-window literal is out of the image
  assert.ok(system.includes("system_over_window")) // the skip is a stated notice naming the declaration slot
  assert.ok(!context.tools.some((t) => t.name === "fat")) // the fat declaration is omitted from projection...
  assert.ok(context.tools.some((t) => t.name === "sys_store")) // ...while the kernel's vectors never price
  assert.ok(system.includes("tool_over_window"))
  assert.ok((system.match(/notes\//g) ?? []).length < 12) // the listing's tail elided...
  assert.ok(system.includes("store_listing_elided")) // ...with a stated count
  assert.match(context.brief, /Window: \d+ of 1200 chars/) // the gauge states the same pool the lanes drew
})

test("§10.14 eviction states itself: history the size cut removed is a NOTICE, never a silently comfortable window", async () => {
  const sizeOf = (block: Block): number => JSON.stringify(block.payload).length
  const { records, machine, model, state, sendUser } = await rig([{ events: [text("ok"), end] }], undefined, {
    budget: { max: 900, sizeOf, unit: "chars" },
  })
  const before = await state()
  const blocks: Block[] = []
  let cursor = before.tip
  for (let i = 0; i < 8; i += 1) {
    const held = msg({ role: "user", parts: [{ kind: "text", text: `history ${i} ${"x".repeat(200)}` }] }, [cursor])
    blocks.push(held)
    cursor = held.id
  }
  await records.commit({ blocks, headChanges: [new Head(before).advance(cursor, 0)] })
  await sendUser("now")
  await machine.idle()
  const context = model.contexts[0] as Readonly<{ system: readonly JsonValue[] }> | undefined
  assert.ok(context !== undefined)
  const system = JSON.stringify(context.system)
  assert.ok(system.includes("window_evicted"), "the loss is a stated notice")
  assert.match(system, /\\?"blocks\\?":\d/) // the count of what left rides the notice
  assert.ok(system.includes("declare it in `system`"), "the notice teaches the compaction road")
})

test("§10.6 the event model is TOTAL over the queue: send, a landed teaching and an interrupt's flush each fire a queue notice — a silent write strands every mirror", async () => {
  // The 628-second class: a live glass showed the flushed queue aging
  // past ten minutes over an idle machine — no settlement ever follows
  // a bare interrupt, so nothing told any subscriber to look again,
  // and the user read a healthy cancel as a blocked system.
  const { machine, model, sendUser } = await rig([
    { delayMs: 150, events: [text("too late"), end] },
    { events: [end] }, // empty pass: one silent rung...
    { events: [end] }, // ...then the failure lands as a teaching — a silent enqueue
    { events: [text("after teaching"), end] },
  ])
  const queueNotices: string[] = []
  machine.observation.subscribe((notice) => {
    if (notice.kind === "queue") queueNotices.push(notice.head as string)
  })
  // 1. Ingress: a SECOND glass on this head learns the enqueue at once,
  //    never at the settlement.
  await sendUser("start")
  assert.equal(queueNotices.length, 1, "send fires the queue notice")
  // 2. The interrupt's flush — the silent write that bought this law.
  await sleepMs(30)
  await machine.interrupt(main)
  assert.equal(queueNotices.length, 2, "the flush is announced, not silent")
  await machine.idle()
  // 3. A landed teaching enqueues machine-authored input — same law.
  await sendUser("again")
  await machine.idle()
  assert.ok(queueNotices.length >= 4, `the teaching's enqueue notified too (saw ${queueNotices.length})`)
  assert.ok(queueNotices.every((head) => head === "main"))
  void model
})

test("§14.3 THE BIRTH IS A MAP at the door: a fresh head's standing state is EMPTY — its caller constructs it, wider table included", async () => {
  const { machine, records, sendUser } = await rig([
    { events: [call(0, "sys_store", { key: "table/held", value: ["sys_close"] }), end] },
  ])
  await sendUser("hold the narrow table")
  await machine.idle()
  // "Only a freshly spawned head can hold a wider table" — the law's
  // own sentence: birth grants are the caller's CONSTRUCTION of a new
  // head, judged against the child's EMPTY standing state, never the
  // caller's own attenuation (the old door refused exactly this). The
  // monotone law still binds the child's OWN later life — pinned by
  // the §14.3 model-path witnesses in step.test.ts.
  const born = await machine.ingressRun(main, {
    map: [
      { key: "system", value: ["w"] },
      { key: "table/held", value: ["sys_send", "sys_store", "sys_close"] },
    ],
    input: "x",
  })
  const at = await records.snapshot()
  const child = at.head(born.head)
  assert.ok(child !== undefined, "the wider-held child was born")
  const fold = foldMap((id) => at.block(id), child.tip)
  assert.ok(fold.get(mapKeyFrom("table/held")) !== undefined, "the birth bound the held table")
})

test("§10.22 THE CLIENT SELECTS THE MODEL: the door writes model/config through the ONE store mechanism — the next pass rides the selection, the fence refuses an unmounted provider, and clear returns the default", async () => {
  const { machine, model, sendUser } = await rig(
    [{ events: [text("one"), end] }, { events: [text("two"), end] }, { events: [text("three"), end] }],
    undefined,
    { providers: ["fake"] },
  )
  // The fence is the SAME reader the model's own sys_store gesture
  // rides (§10.18) — a second validation path could drift.
  await assert.rejects(
    machine.ingressModel(main, { model: { provider: "ghost", model: "g-1" } }),
    (error: unknown) => isFault(error) && error.fault.code === "model_provider_unadmitted",
  )
  const picked = await machine.ingressModel(main, { model: { provider: "fake", model: "fake-2" } })
  assert.deepEqual(picked.model, { provider: "fake", model: "fake-2" })
  await sendUser("go")
  await machine.idle()
  assert.equal(model.configs.at(-1)?.model.model, "fake-2", "the pass composed the client's selection — one resolution, applied at once")
  const served = await machine.headModels()
  assert.deepEqual(served.get("main"), { provider: "fake", model: "fake-2" }, "the index door serves the same resolved fact the pass composes")
  const cleared = await machine.ingressModel(main, null)
  assert.equal(cleared.model, null)
  await sendUser("again")
  await machine.idle()
  assert.equal(model.configs.at(-1)?.model.model, "fake-1", "the clear returns the composition default")
})

test("§13.3 the prompt is a birth statement: a child's declaration shadows the inherited one — its prompt is exactly what its birth declared", async () => {
  const { records, machine, sendUser, state } = await rig([
    {
      events: [
        text("equipping"),
        call(0, "sys_store", { key: "notes/guide", value: "the long workspace manual" }),
        call(1, "sys_store", { key: "notes/keep", value: "keep me standing" }),
        call(2, "sys_store", { key: "system", value: ["notes/guide"] }),
        end,
      ],
    },
    { events: [text("noted"), end] },
    {
      events: [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["notes/keep", "You are the worker."] }], name: "workers/w" }), end],
    },
    { events: [text("spawned"), end] },
  ])
  await sendUser("equip the ground")
  await machine.idle()
  await sendUser("now spawn")
  await machine.idle()
  const at = await records.snapshot()
  const child = at.head(headNameFrom("workers/w"))
  assert.ok(child !== undefined, "the child was born")
  const read = (id: BlockId) => at.block(id)
  const fold = foldMap(read, child.tip)
  const declared = fold.get(mapKeyFrom("system"))
  assert.ok(declared !== undefined, "the setup declared the child's prompt")
  const declaration = decodeMessage(at.block(declared.block)!.payload)
  assert.ok(declaration.role === "system")
  const pins = declaration.parts.flatMap((part) => (part.kind === "block" ? [part.block] : []))
  const parentAt = await state()
  const callerFold = foldMap(read, parentAt.tip)
  const keep = callerFold.get(mapKeyFrom("notes/keep"))
  assert.ok(keep !== undefined && pins[0] === keep.block, "the declared reference LINKS the caller's block — resolved at birth, zero copies")
  assert.equal(pins.length, 3, "prompt = [declared ref, literal, note]")
  assert.equal(fold.get(mapKeyFrom("notes/guide")), undefined, "nothing crosses the birth base — data is handed by NAME or not at all")
  assert.equal(fold.get(mapKeyFrom("notes/keep")), undefined, "a declaration pin is a PROMPT seat, never a map entry")
  // the parent's own declaration is untouched
  const parent = await state()
  const parentFold = foldMap(read, parent.tip)
  const parentDeclared = parentFold.get(mapKeyFrom("system"))
  assert.ok(parentDeclared !== undefined && parentDeclared.block !== declared.block)
})

