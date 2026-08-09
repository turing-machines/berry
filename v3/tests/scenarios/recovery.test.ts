import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { encodeProcessId } from "../../core/process.ts"
import { createHeadState } from "../../core/head.ts"
import type { Llm, LlmConfig, LlmContext, LlmEvent } from "../../ports/llm.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { Machine } from "../../machine/machine.ts"
import { ScriptedLlm, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"
import { TestStore, userText } from "../helpers/blocks.ts"

test("a debt's status tells the truth about the WORLD: cancelled did nothing, indeterminate cannot say", async () => {
  // The law the carve exposed as unwitnessed. A call that never crossed an
  // external boundary settles `cancelled`: nothing of it survives, and a
  // model may retry it freely. A call that MAY have touched Computer
  // settles `indeterminate`: the machine does not know what happened out
  // there, and claiming "cancelled" would be a statement about a world it
  // cannot see — one a model would act on by retrying a command that may
  // already have run.
  const llm = new ScriptedLlm([turn([say("stranding two calls")]), turn([say("recovered")])])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  const head = (await rig.machine.head(MAIN))!
  const kit = new TestStore()
  // One call that only ever reads the graph, and one that starts a program.
  const reading = kit.message(
    { role: "tool_call", tool: "sys_read", input: { at: { block: head.tip } }, targets: { at: head.tip } },
    head.tip,
  )
  const running = kit.message(
    { role: "tool_call", tool: "sys_exec", input: { at: { block: head.tip } }, targets: { at: head.tip } },
    reading.id,
  )
  await rig.records.commit({
    blocks: [reading, running],
    applyRefs: [],
    headChanges: [
      {
        kind: "advance",
        name: MAIN,
        expectedTip: head.tip,
        expectedEpoch: head.epoch,
        nextTip: running.id,
        dequeueCount: 0,
      },
    ],
  })

  await rig.machine.submit(MAIN, "carry on")
  await waitFor(async () => llm.remaining() <= 1)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const statusOf = (call: string): unknown =>
    (path.find((e) => e.role === "tool_result" && (e.payload as { [k: string]: JsonValue })["call"] === call)
      ?.payload as { [k: string]: JsonValue } | undefined)?.["status"]
  assert.equal(statusOf(reading.id), "cancelled", "a call that touched nothing outside says so")
  assert.equal(statusOf(running.id), "indeterminate", "a call that may have run a program never claims it did not")
})

test("a committed call without a result is a debt: the next Step terminalizes it before the LLM pass", async () => {
  const llm = new ScriptedLlm([
    turn([say("this pass strands its call")]),
    turn([say("recovered")]),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  // Simulate a crash between fencing and results: append a call block with
  // no terminal result directly on the trajectory.
  const head = (await rig.machine.head(MAIN))!
  const kit = new TestStore()
  const strandedCall = kit.message(
    { role: "tool_call", tool: "sys_read", input: { at: { block: head.tip } }, targets: { at: head.tip } },
    head.tip,
  )
  await rig.records.commit({
    blocks: [strandedCall],
    applyRefs: [],
    headChanges: [
      {
        kind: "advance",
        name: MAIN,
        expectedTip: head.tip,
        expectedEpoch: head.epoch,
        nextTip: strandedCall.id,
        dequeueCount: 0,
      },
    ],
  })

  await rig.machine.submit(MAIN, "hello again")
  await waitFor(async () => llm.remaining() <= 1)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const terminal = path.find(
    (e) => e.role === "tool_result" && (e.payload as { [k: string]: JsonValue })["call"] === strandedCall.id,
  )
  assert.ok(terminal, "the stranded call must be terminalized")
  assert.equal((terminal!.payload as { [k: string]: JsonValue })["status"], "cancelled")
  // And the debt settles before the LLM pass: the terminal result precedes
  // the landed input on the trajectory.
  const terminalIndex = path.findIndex((e) => e.id === terminal!.id)
  const landedIndex = path.findIndex((e) => e.role === "user" && e.text.includes("[block]"))
  assert.ok(terminalIndex < landedIndex || landedIndex === -1)
})

class GatedLlm implements Llm {
  started: (() => void) | undefined
  release: (() => void) | undefined
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve
  })
  readonly begun = new Promise<void>((resolve) => {
    this.started = resolve
  })

  async *generate(_config: LlmConfig, _context: LlmContext, _signal: AbortSignal): AsyncIterable<LlmEvent> {
    this.started?.()
    await this.gate
    yield { kind: "text", delta: "stale answer that must never commit" }
  }
}

test("interrupt fences the in-flight Step: aborted output is discarded and inputs stay queued", async () => {
  const llm = new GatedLlm()
  const records = new MemoryRecords()
  const machine = new Machine({
    records,
    blobs: new MemoryBlobs(),
    llm,
    config: { llm: { model: { provider: "gated", model: "test" } }, toolStepLimit: 4, stopGraceMs: 200 },
  })
  await machine.start(testSeed())

  await machine.submit(MAIN, "a question")
  await llm.begun
  await machine.interrupt(MAIN)
  llm.release?.()
  await machine.idle()

  const head = (await machine.head(MAIN))!
  assert.equal(head.epoch, 1, "interrupt must increment the epoch")
  assert.equal(head.inputQueue.length, 1, "the fenced settlement must leave the input queued")
  const path = await walkPath(records, head.tip)
  assert.ok(
    !path.some((e) => e.text.includes("stale answer")),
    "aborted streaming output can never appear as a completed answer",
  )
})

/** Honors the abort signal the way a real adapter does: the stream ends
 * only when the fence trips. An interrupt that never reaches the signal
 * hangs this double — and the test — forever. */
class AbortObservingLlm implements Llm {
  started: (() => void) | undefined
  readonly begun = new Promise<void>((resolve) => {
    this.started = resolve
  })
  tripped = false

  async *generate(_config: LlmConfig, _context: LlmContext, signal: AbortSignal): AsyncIterable<LlmEvent> {
    this.started?.()
    await new Promise<never>((_, reject) => {
      const fail = (): void => {
        this.tripped = true
        reject(new Error("aborted"))
      }
      if (signal.aborted) fail()
      else signal.addEventListener("abort", fail, { once: true })
    })
  }
}

test("interrupt reaches the stream: the Step's fence signal trips and the machine settles by itself", async () => {
  const llm = new AbortObservingLlm()
  const faults: string[] = []
  const machine = new Machine({
    records: new MemoryRecords(),
    blobs: new MemoryBlobs(),
    llm,
    config: { llm: { model: { provider: "gated", model: "test" } }, toolStepLimit: 4, stopGraceMs: 200 },
    observer: (event) => {
      if (event.kind === "fault") faults.push(event.fault.code)
    },
  })
  await machine.start(testSeed())

  await machine.submit(MAIN, "cancel me")
  await llm.begun
  await machine.interrupt(MAIN)
  await machine.idle()

  assert.ok(llm.tripped, "the fence signal must reach the LLM stream")
  assert.equal(machine.activityOf(MAIN).busy, false, "after the abort the machine reads idle")
  const head = (await machine.head(MAIN))!
  assert.equal(head.inputQueue.length, 1, "the cancelled input stays queued, still unanswered")
  assert.deepEqual(faults, [], "a deliberate interrupt is the machine's own act, never a fault report")
})

/** A stream that simply ENDS when the fence trips: no throw, no output.
 * The shape a real provider produces when a request is cancelled mid-flight,
 * and the one that made a cancelled pass indistinguishable from an empty
 * one. */
class QuietOnAbortLlm implements Llm {
  readonly passes: number[] = []
  private release!: () => void
  readonly begun: Promise<void> = new Promise((resolve) => {
    this.release = resolve
  })

  async *generate(_config: LlmConfig, _context: LlmContext, signal: AbortSignal): AsyncIterable<LlmEvent> {
    this.passes.push(Date.now())
    this.release()
    await new Promise<void>((resolve) => {
      if (signal.aborted) return resolve()
      signal.addEventListener("abort", () => resolve(), { once: true })
    })
    // Aborted: the stream ends, saying nothing. It does not throw.
  }
}

test("a cancelled pass is withdrawn, not failed: no fault, no retry, no rerun", async () => {
  // THE CLASS, off a live tape: the user pressed stop and was charged three
  // times for it — a fault in the notice bar for a model that did nothing
  // wrong, a retry that ran the very work they had just stopped, and the
  // machine's report of that retry printed into their chat. An aborted
  // stream does not always throw; when it merely ends, a cancelled pass
  // reads exactly like a pass that produced nothing, and the empty-pass law
  // fires on the user's own decision.
  const llm = new QuietOnAbortLlm()
  const faults: string[] = []
  const store = new MemoryRecords()
  const machine = new Machine({
    records: store,
    blobs: new MemoryBlobs(),
    llm,
    config: { llm: { model: { provider: "gated", model: "test" } }, toolStepLimit: 4, stopGraceMs: 200, retryBaseMs: 20 },
    observer: (event) => {
      if (event.kind === "fault") faults.push(event.fault.code)
    },
  })
  await machine.start(testSeed())
  await machine.submit(MAIN, "make a 3d game")
  await llm.begun
  await machine.interrupt(MAIN)
  await machine.idle()
  // Long enough for a retry ladder to have fired several rungs.
  await new Promise((resolve) => setTimeout(resolve, 200))
  await machine.idle()

  assert.deepEqual(faults, [], "an interrupt IS the answer: nothing failed")
  assert.equal(llm.passes.length, 1, "the work the user stopped is not run again")
  assert.equal(machine.activityOf(MAIN).busy, false, "the machine reads idle, not busy retrying")
  const path = await walkPath(store, (await machine.head(MAIN))!.tip)
  assert.ok(
    !JSON.stringify(path).includes("llm_empty_output"),
    "and no account of a failure the user caused on purpose lands on the record",
  )
  await machine.stop()
})

/** Streams half its answer, then holds the pass open until released. */
class HalfStreamedLlm implements Llm {
  started: (() => void) | undefined
  release: (() => void) | undefined
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve
  })
  readonly begun = new Promise<void>((resolve) => {
    this.started = resolve
  })

  async *generate(_config: LlmConfig, _context: LlmContext, _signal: AbortSignal): AsyncIterable<LlmEvent> {
    yield { kind: "text", delta: "half an answer" }
    this.started?.()
    await this.gate
    yield { kind: "text", delta: " and the rest" }
  }
}

test("the stream register carries the pass in flight: a reconnecting surface reads the streamed text, settlement clears it", async () => {
  const llm = new HalfStreamedLlm()
  const records = new MemoryRecords()
  const machine = new Machine({
    records,
    blobs: new MemoryBlobs(),
    llm,
    config: { llm: { model: { provider: "gated", model: "test" } }, toolStepLimit: 4, stopGraceMs: 200 },
  })
  await machine.start(testSeed())

  await machine.submit(MAIN, "a question")
  await llm.begun
  const mid = machine.activityOf(MAIN)
  assert.equal(mid.busy, true)
  assert.equal(mid.streamed, "half an answer", "the streamed preview must survive a surface reload")

  llm.release?.()
  await machine.idle()
  const after = machine.activityOf(MAIN)
  assert.equal(after.busy, false)
  assert.equal(after.streamed, undefined, "the settled pass leaves no preview — the block is the durable copy")
  const path = await walkPath(records, (await machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "half an answer and the rest")
})

test("the activity register mirrors the machine: busy with a phase mid-Step, idle once settled", async () => {
  const llm = new GatedLlm()
  const machine = new Machine({
    records: new MemoryRecords(),
    blobs: new MemoryBlobs(),
    llm,
    config: { llm: { model: { provider: "gated", model: "test" } }, toolStepLimit: 4, stopGraceMs: 200 },
  })
  await machine.start(testSeed())
  await machine.idle()
  assert.equal(machine.activityOf(MAIN).busy, false, "a settled machine reports idle")

  await machine.submit(MAIN, "a question")
  await llm.begun
  const mid = machine.activityOf(MAIN)
  assert.equal(mid.busy, true, "an in-flight Step must read as busy — a reconnecting surface depends on it")
  assert.equal(mid.phase, "generating")

  llm.release?.()
  await machine.idle()
  assert.equal(machine.activityOf(MAIN).busy, false, "the register never outlives its Step")
})

test("restart recovery emits one terminal lost record for an unrecoverable persistent session", async () => {
  const records = new MemoryRecords()
  const kit = new TestStore()
  const root = kit.message(userText("root"))
  const program = kit.message({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\nsleep 999\n" }] }, root.id)
  const call = kit.message(
    { role: "tool_call", tool: "sys_exec", input: { at: { block: program.id } }, targets: { at: program.id } },
    program.id,
  )
  const pid = encodeProcessId(MAIN, call.id)
  const result = kit.message({ role: "tool_result", call: call.id, status: "ok", process: pid }, call.id)
  await records.commit({
    blocks: [root, program, call, result],
    applyRefs: [],
    headChanges: [{ kind: "create", state: createHeadState(MAIN, result.id) }],
  })

  const llm = new ScriptedLlm([])
  const machine = new Machine({
    records,
    blobs: new MemoryBlobs(),
    llm,
    config: { llm: { model: { provider: "scripted", model: "test" } }, toolStepLimit: 4, stopGraceMs: 200 },
  })
  await machine.start(testSeed())
  await machine.idle()

  const head = (await machine.head(MAIN))!
  assert.ok(head.inputQueue.length >= 1, "the lost record must be enqueued on the launching Head")
  const snapshot = await records.snapshot()
  const queuedBlocks = await Promise.all(head.inputQueue.map((id) => records.getBlock(snapshot, id)))
  assert.ok(
    queuedBlocks.some(
      (b) => b !== undefined && b.type === "process" && (b.payload as { [k: string]: JsonValue })["event"] === "lost",
    ),
    "recovery emits lost rather than fabricating exit",
  )
})
