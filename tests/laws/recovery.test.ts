import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import type { BlockId, Bytes } from "../../core/codec.ts"
import { headNameFrom, processIdFor, toolNameFrom } from "../../core/names.ts"
import type { ProcessId } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"
import { decodeMessage } from "../../core/message.ts"
import type { ToolCall, ToolTargets } from "../../core/message.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import type { Computer, Process, ProcessEvent } from "../../ports/computer.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { ProcessManager } from "../../machine/process-manager.ts"
import { AttachRegister } from "../../machine/display/attach.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { Machine } from "../../machine/machine.ts"
import { recoverHead } from "../../machine/recovery.ts"

const model = { kind: "model", data: null }
const machineProv = { kind: "machine", data: { op: "test" } }
const main = headNameFrom("main")
const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }

class FakeModel implements Model {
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

class DeadProcess implements Process {
  writeStdin(bytes: Bytes): Promise<number> {
    return Promise.resolve(bytes.byteLength)
  }
  async closeStdin(): Promise<void> {}
  async stop(): Promise<void> {}
  events(): AsyncIterable<ProcessEvent> {
    return (async function* () {})()
  }
}

class DeadComputer implements Computer {
  async spawn(): Promise<Process> {
    return new DeadProcess()
  }
}

const block = (payload: JsonValue, parents: readonly BlockId[], provenance: JsonValue = machineProv): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance: provenance as never, parents })

const rig = async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = block({ role: "user", parts: [{ kind: "text", text: "identity" }] }, [])
  const state = async (name = main) => {
    const s = (await records.snapshot()).head(name)
    assert.ok(s !== undefined)
    return s
  }
  const tipMessage = async (name = main) => {
    const at = await records.snapshot()
    const s = at.head(name)
    assert.ok(s !== undefined)
    const b = at.block(s.tip)
    assert.ok(b !== undefined)
    return { block: b, message: decodeMessage(b.payload) }
  }
  return { blobs, records, root, state, tipMessage }
}

test("§14.15 an internal systool resumes: the effect and its result commit once, never alone", async () => {
  const { records, root, state, tipMessage } = await rig()
  const content = block({ role: "assistant", parts: [{ kind: "json", value: 1 }] }, [], model)
  const call = block({ role: "tool_call", tool: "sys_store", input: { key: "memory/a", value: 1 }, targets: { block: content.id } }, [root.id, content.id], model)
  await records.commit({ blocks: [root, content, call], headChanges: [Head.create(main, call.id)] })

  const debt = await recoverHead({ records, handlers: SYSTOOL_HANDLERS }, main)
  const { message } = await tipMessage()
  assert.ok(message.role === "tool_result" && message.status === "ok" && message.call === call.id)
  assert.deepEqual(message.extension["store"], { key: "memory/a", block: content.id })
  assert.equal((await state()).status, "open")
  assert.equal(debt.continuation, true) // §16.5: the tip answers a Model-emitted call
})

test("§14.15 a boundary systool terminalizes indeterminate — an uncertain effect is never replayed", async () => {
  const { records, root, tipMessage } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] }, [])
  const call = block({ role: "tool_call", tool: "sys_spawn", input: { value: program.id }, targets: { block: program.id } }, [root.id, program.id], model)
  await records.commit({ blocks: [root, program, call], headChanges: [Head.create(main, call.id)] })

  await recoverHead({ records, handlers: SYSTOOL_HANDLERS }, main)
  const { message } = await tipMessage()
  assert.ok(message.role === "tool_result" && message.status === "indeterminate" && message.call === call.id)
  assert.equal(message.fault.code, "machine_restarted")
})

test("§6.9 foreign-fence catch-up is BOUNDED: eight recompositions, then the loser stops and reports — a target moving forever is a livelock, not a race", async () => {
  const { FOREIGN_FENCE_RETRY_LIMIT } = await import("../../machine/fence.ts")
  const { fault } = await import("../../core/fault.ts")
  const { records, root } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] }, [])
  const call = block({ role: "tool_call", tool: "sys_spawn", input: { value: program.id }, targets: { block: program.id } }, [root.id, program.id], model)
  await records.commit({ blocks: [root, program, call], headChanges: [Head.create(main, call.id)] })
  // Every recovery commit loses its fence to a FOREIGN head that never
  // stops moving — the one bound is the limit, or this loop never ends.
  let attempts = 0
  const restless: import("../../ports/record-store.ts").RecordStore = {
    line: records.line,
    snapshot: () => records.snapshot(),
    commit: async () => {
      attempts += 1
      throw fault("head_fence_lost", { head: "workers/restless", expected: null, observed: null })
    },
  }
  const debt = await recoverHead({ records: restless, handlers: SYSTOOL_HANDLERS }, main)
  assert.deepEqual(debt, { continuation: false }, "the loser concedes and reports — never a hang")
  assert.equal(attempts, FOREIGN_FENCE_RETRY_LIMIT + 1, "exactly the limit's recompositions, then the stop")
})

test("§14.6 an inert call recovers with its exact recorded admission fault", async () => {
  const { records, root, tipMessage } = await rig()
  const call = block(
    { role: "tool_call", tool: "nope", input: {}, targets: null, fault: { code: "tool_ungranted", detail: { tool: "nope" } } },
    [root.id],
    model,
  )
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, call.id)] })

  await recoverHead({ records, handlers: SYSTOOL_HANDLERS }, main)
  const { message } = await tipMessage()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "tool_ungranted")
})

test("§16.5 boot schedules the continuation a crash stranded; machine-authored results schedule nothing", async () => {
  const { blobs, records, root, tipMessage } = await rig()
  const call = block({ role: "tool_call", tool: "sys_load", input: { block: root.id }, targets: { block: root.id } }, [root.id], model)
  const result = block(
    { role: "tool_result", call: call.id, status: "ok", parts: [{ kind: "block", block: root.id }] },
    [call.id, root.id],
  )
  await records.commit({ blocks: [root, call, result], headChanges: [Head.create(main, result.id)] })

  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new FakeModel([[{ kind: "text", delta: "picked up" }, { kind: "end", carry: null, usage: null }]]),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    sleep: async () => {},
  })
  await machine.start()
  await machine.idle()
  const { message } = await tipMessage()
  assert.ok(message.role === "assistant" && message.parts[0]?.kind === "text" && message.parts[0].text === "picked up")
})

test("§13.3 a machine-authored result at the tip owes no continuation", async () => {
  const { records, root } = await rig()
  const content = block({ role: "assistant", parts: [{ kind: "json", value: 1 }] }, [])
  const call = block({ role: "tool_call", tool: "sys_store", input: { key: "memory/a", value: 1 }, targets: { block: content.id } }, [root.id, content.id])
  const result = block({ role: "tool_result", call: call.id, status: "ok", store: { key: "memory/a", block: content.id } }, [call.id, content.id])
  await records.commit({ blocks: [root, content, call, result], headChanges: [Head.create(main, result.id)] })

  const debt = await recoverHead({ records, handlers: SYSTOOL_HANDLERS }, main)
  assert.equal(debt.continuation, false)
})

test("§11.13 a session the record shows launched without a terminal receives one lost record, once", async () => {
  const { blobs, records, root, state } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\nsleep 999" }] }, [])
  const call = block({ role: "tool_call", tool: "sys_spawn", input: { value: program.id }, targets: { block: program.id } }, [root.id, program.id], model)
  const id: ProcessId = processIdFor(main, call.id)
  const result = block({ role: "tool_result", call: call.id, status: "ok", process: id }, [call.id])
  const frame = Block.create({
    type: PROCESS_TYPE,
    payload: { process: id, event: "stdout", part: { kind: "text", text: "beat" } },
    provenance: { kind: "process", data: null },
    parents: [call.id],
  })
  await records.commit({ blocks: [root, program, call, result], headChanges: [Head.create(main, result.id)] })
  await records.commit({ blocks: [frame], headChanges: [new Head(await state()).enqueue([frame.id])] })

  const woken: string[] = []
  // §7.11 THE RECORD WAKES: wakes derive from commits — the rig watches
  // the manager's store instead of wiring a dep the machine no longer has.
  const waking: import("../../ports/record-store.ts").RecordStore = {
    line: records.line,
    snapshot: () => records.snapshot(),
    commit: async (change) => {
      await records.commit(change)
      for (const held of change.headChanges) woken.push(held.name as string)
    },
  }
  const manager = new ProcessManager({ records: waking, blobs, computer: new DeadComputer() })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager }, main, { scanLost: true })

  const at = await records.snapshot()
  const queue = (await state()).inputQueue
  // §11.13: BOOT IS BOOT — the lost mark is GRAPH evidence: the queue
  // and the feed stay the conversation's, and nobody is woken (a
  // restart once dumped its housekeeping into the chat and narrated
  // itself at the user; whoever cares reads the graph tab).
  assert.equal(queue.length, 1)
  const lost = [...at.blockIds()]
    .map((held) => at.block(held))
    .find((b) => b !== undefined && b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "lost")
  assert.ok(lost !== undefined)
  assert.ok(isJsonObject(lost.payload) && lost.payload["process"] === id)
  assert.ok(!woken.includes(main))

  // idempotent: the lost record is the session's terminal record
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager }, main, { scanLost: true })
  const again = await records.snapshot()
  const lostMarks = [...again.blockIds()]
    .map((held) => again.block(held))
    .filter((b) => b !== undefined && b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "lost")
  assert.equal(lostMarks.length, 1)
})

test("§6.7 sys_close of another Head terminalizes its unfinished calls in the one closing commit", async () => {
  const { records, root, state } = await rig()
  const worker = headNameFrom("worker")
  const workerCall = block({ role: "tool_call", tool: "sys_store", input: { key: "memory/w", value: 1 }, targets: {} }, [root.id], model)
  await records.commit({ blocks: [root, workerCall], headChanges: [Head.create(worker, workerCall.id)] })

  const handler = SYSTOOL_HANDLERS["sys_close"]
  assert.ok(handler !== undefined)
  const closeCall = block({ role: "tool_call", tool: "sys_close", input: { head: worker }, targets: {} }, [root.id], model)
  const message = decodeMessage(closeCall.payload) as ToolCall & { targets: ToolTargets }
  const outcome = await handler({
    call: closeCall,
    message,
    ownHead: main,
    snapshot: () => records.snapshot(),
    block: () => undefined,
    map: () => new Map(),
    signal: new AbortController().signal,
    hasActiveProcess: () => false,
      owed: new Set<string>(),
  })
  assert.ok(!("indeterminate" in outcome))
  await records.commit({ blocks: [...(outcome.extraBlocks ?? [])], headChanges: [...(outcome.headChanges ?? [])] })

  const closed = await state(worker)
  assert.equal(closed.status, "closed")
  const at = await records.snapshot()
  const terminal = at.block(closed.tip)
  assert.ok(terminal !== undefined)
  const m = decodeMessage(terminal.payload)
  assert.ok(m.role === "tool_result" && m.status === "cancelled" && m.call === workerCall.id)
  assert.equal(m.status === "cancelled" ? m.fault.code : "", "head_closed")
})

test("§6.7 a Head owning an active persistent ProcessSession cannot close", async () => {
  const { records, root } = await rig()
  const worker = headNameFrom("worker")
  await records.commit({ blocks: [root], headChanges: [Head.create(worker, root.id)] })
  const handler = SYSTOOL_HANDLERS["sys_close"]
  assert.ok(handler !== undefined)
  const closeCall = block({ role: "tool_call", tool: "sys_close", input: { head: worker }, targets: {} }, [root.id], model)
  const message = decodeMessage(closeCall.payload) as ToolCall & { targets: ToolTargets }
  await assert.rejects(
    handler({
      call: closeCall,
      message,
      ownHead: main,
      snapshot: () => records.snapshot(),
      block: () => undefined,
      map: () => new Map(),
      signal: new AbortController().signal,
      hasActiveProcess: (head) => head === worker,
      owed: new Set<string>(),
    }),
    (e: unknown) => isFault(e) && e.fault.code === "head_has_active_process",
  )
})

test("§6.7 a self-close commits its own success there and terminalizes only the batch's later calls", async () => {
  const { blobs, records, root, state } = await rig()
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const input = block({ role: "user", parts: [{ kind: "text", text: "wrap up" }] }, [])
  await records.commit({ blocks: [input], headChanges: [new Head(await state()).enqueue([input.id])] })

  const { Step } = await import("../../machine/step.ts")
  const step = new Step({
    records,
    blobs,
    model: new FakeModel([
      [
        { kind: "call", index: 0, tool: "sys_close", inputDelta: JSON.stringify({ head: main }), tokens: 0 },
        { kind: "call", index: 1, tool: "sys_store", inputDelta: JSON.stringify({ key: "memory/late", value: 1 }), tokens: 0 },
        { kind: "end", carry: null, usage: null },
      ],
    ]),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
  })
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")

  const closed = await state()
  assert.equal(closed.status, "closed")
  const at = await records.snapshot()
  const terminal = at.block(closed.tip)
  assert.ok(terminal !== undefined)
  const m = decodeMessage(terminal.payload)
  assert.ok(m.role === "tool_result" && m.status === "cancelled") // the later sys_store never executed
  assert.equal(m.status === "cancelled" ? m.fault.code : "", "head_closed")
  const closeResult = at.block(terminal.parents[0] as BlockId)
  assert.ok(closeResult !== undefined)
  const closeMessage = decodeMessage(closeResult.payload)
  assert.ok(closeMessage.role === "tool_result" && closeMessage.status === "ok") // its own success committed there
})

test("§14.12 recovery cancels an unfinished Model-callee call and closes its callee in the same commit", async () => {
  const { records, root, state, tipMessage } = await rig()
  const prompt = block({ role: "system", parts: [{ kind: "text", text: "You echo." }] }, [])
  const call = block({ role: "tool_call", tool: toolNameFrom("echo"), input: { word: "hi" }, targets: { implementation: prompt.id } }, [root.id, prompt.id], model)
  await records.commit({ blocks: [root, prompt, call], headChanges: [Head.create(main, call.id)] })
  // the callee branched before the crash: its branch-setup pair is its base (§14.11)
  const { mintedHeadName } = await import("../../core/names.ts")
  const { machineStorePair } = await import("../../machine/systools.ts")
  const { BRANCH_OP } = await import("../../core/store.ts")
  const callee = mintedHeadName("call", call.id)
  const pair = machineStorePair(
    call.id,
    BRANCH_OP,
    { key: "notes/entry", block: prompt.id },
    { block: prompt.id },
    { key: "notes/entry", block: prompt.id },
  )
  await records.commit({ blocks: [pair.call, pair.result], headChanges: [Head.create(callee, pair.tip)] })

  const debt = await recoverHead({ records, handlers: SYSTOOL_HANDLERS }, main)
  const { message } = await tipMessage()
  assert.ok(message.role === "tool_result" && message.status === "cancelled" && message.call === call.id)
  assert.equal((await state(callee)).status, "closed")
  assert.equal(debt.continuation, true) // the caller re-decides on its continuation pass
})

test("§14.15 recovery recomposes a refused settlement as the call's fault — a name collision cannot brick boot", async () => {
  const { records, root, state, tipMessage } = await rig()
  const call = block(
    { role: "tool_call", tool: "sys_run", input: { key: root.id, name: "workers/w" }, targets: { block: root.id } },
    [root.id],
    model,
  )
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, call.id)] })
  // a competing instance won the name before this head's resume
  await records.commit({ blocks: [], headChanges: [Head.create(headNameFrom("workers/w"), root.id)] })

  const debt = await recoverHead({ records, handlers: SYSTOOL_HANDLERS }, main) // resolves BECAUSE the refusal recomposes, never rethrows
  const { message } = await tipMessage()
  assert.ok(message.role === "tool_result" && message.status === "fault" && message.call === call.id)
  assert.equal(message.fault.code, "head_name_reused")
  assert.equal((await state()).status, "open")
  assert.equal(debt.continuation, true) // the caller reads the fault on its continuation pass
})

test("§16.5 the overflow record does not strand the continuation: the walk passes machine-minted inerts to the model call beneath", async () => {
  const { blobs, records, root, tipMessage } = await rig()
  // the live §16.1 batch shape: the settlement chains all calls first —
  // the machine-minted overflow call last among them (§17 Priors 5) —
  // and the results chain above the last call
  const content = block({ role: "assistant", parts: [{ kind: "json", value: 1 }] }, [], model)
  const modelCall = block({ role: "tool_call", tool: "sys_store", input: { key: "memory/a", value: 1 }, targets: { block: content.id } }, [root.id, content.id], model)
  const overflowFault = { code: "pass_output_overflow", detail: { limit: 1, dropped: 1 } }
  const overflowCall = block(
    { role: "tool_call", tool: "dropped_tool", input: {}, targets: null, fault: overflowFault },
    [modelCall.id],
    { kind: "machine", data: { op: "overflow" } },
  )
  const modelResult = block(
    { role: "tool_result", call: modelCall.id, status: "ok", store: { key: "memory/a", block: content.id } },
    [overflowCall.id, modelCall.id, content.id],
  )
  await records.commit({ blocks: [root, content, modelCall, overflowCall, modelResult], headChanges: [Head.create(main, modelResult.id)] })

  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new FakeModel([[{ kind: "text", delta: "picked up" }, { kind: "end", carry: null, usage: null }]]),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    sleep: async () => {},
  })
  await machine.start() // settles the overflow inert AND schedules the head
  await machine.idle()
  const { message } = await tipMessage()
  assert.ok(message.role === "assistant" && message.parts[0]?.kind === "text" && message.parts[0].text === "picked up")
})

class AliveProcess implements Process {
  private stopNotify: (() => void) | undefined
  writeStdin(bytes: Bytes): Promise<number> {
    return Promise.resolve(bytes.byteLength)
  }
  async closeStdin(): Promise<void> {}
  async stop(): Promise<void> {
    this.stopNotify?.()
  }
  events(): AsyncIterable<ProcessEvent> {
    const self = this
    return (async function* () {
      await new Promise<void>((resolve) => {
        self.stopNotify = resolve
      })
      yield { kind: "exit", code: null, signal: "SIGTERM" } as ProcessEvent
    })()
  }
}

class AliveComputer implements Computer {
  readonly launches: { program: Uint8Array; args: readonly string[]; env?: Readonly<{ [name: string]: string }> }[] = []
  async spawn(_id: ProcessId, program: Readonly<{ bytes: Bytes }>, args: readonly string[], _signal?: AbortSignal, _home?: "workspace" | "isolated", env?: Readonly<{ [name: string]: string }>): Promise<Process> {
    this.launches.push({ program: new Uint8Array(program.bytes), args, ...(env === undefined ? {} : { env }) })
    return new AliveProcess()
  }
}

test("§11.13 restart revives: a suspended session relaunches from the record; the revival is GRAPH evidence, never the head's input", async () => {
  const { blobs, records, root, state } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\nsleep 999" }] }, [])
  const call = block(
    { role: "tool_call", tool: "sys_spawn", input: { value: program.id, args: ["a"] }, targets: { block: program.id } },
    [root.id, program.id],
    model,
  )
  const id: ProcessId = processIdFor(main, call.id)
  const result = block({ role: "tool_result", call: call.id, status: "ok", process: id }, [call.id])
  const paused = Block.create({
    type: PROCESS_TYPE,
    payload: { process: id, event: "suspended" },
    provenance: { kind: "process", data: null } as never,
    parents: [call.id],
  })
  await records.commit({ blocks: [root, program, call, result], headChanges: [Head.create(main, result.id)] })
  await records.commit({ blocks: [paused], headChanges: [new Head(await state()).enqueue([paused.id])] })

  const computer = new AliveComputer()
  const manager = new ProcessManager({ records, blobs, computer, launchWindowMs: 0 })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager, blobs }, main, { scanLost: true })

  // the successor runs the same program with the same args
  assert.equal(computer.launches.length, 1)
  assert.equal(new TextDecoder().decode(computer.launches[0]?.program), "#!/bin/sh\nsleep 999")
  assert.deepEqual(computer.launches[0]?.args, ["a"])
  // §11.13: BOOT IS BOOT — the revival lands in the graph, the queue
  // and the feed stay the conversation's (a restart once dumped its
  // housekeeping into the chat; whoever cares reads the graph tab).
  const at = await records.snapshot()
  const queue = (await state()).inputQueue
  assert.deepEqual([...queue], [paused.id], "the legacy-enqueued pause alone — boot added nothing to the input")
  const revival = [...at.blockIds()].map((held) => at.block(held)).find((b) => b !== undefined && b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "revived")
  assert.ok(revival !== undefined && revival.type === PROCESS_TYPE)
  assert.ok(isJsonObject(revival.payload))
  assert.equal(revival.payload["event"], "revived")
  assert.equal(revival.payload["process"], id)
  assert.equal(revival.payload["program"], program.id)
  assert.deepEqual(revival.payload["args"], ["a"])
  // the successor id derives from the revival block and is LIVE
  const successor = processIdFor(main, revival?.id as BlockId)
  assert.ok(manager.liveFor(main).some((live) => live.process === successor))
  // idempotent within one machine: a rescan revives nothing new
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager, blobs }, main, { scanLost: true })
  assert.equal(computer.launches.length, 1)
})

test("§12.8 revival RE-PROVISIONS the attach view before relaunching: fresh capabilities in the successor's environment, the ask riding the revival record", async () => {
  const { blobs, records, root, state } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\nsleep 999" }] }, [])
  const call = block(
    { role: "tool_call", tool: "sys_spawn", input: { value: program.id, view: { transport: "attach", offer: "desktop-pane", label: "Browser", raise: true } }, targets: { block: program.id } },
    [root.id, program.id],
    model,
  )
  const id: ProcessId = processIdFor(main, call.id)
  const result = block({ role: "tool_result", call: call.id, status: "ok", process: id }, [call.id])
  const paused = Block.create({
    type: PROCESS_TYPE,
    payload: { process: id, event: "suspended" },
    provenance: { kind: "process", data: null } as never,
    parents: [call.id],
  })
  await records.commit({ blocks: [root, program, call, result], headChanges: [Head.create(main, result.id)] })
  await records.commit({ blocks: [paused], headChanges: [new Head(await state()).enqueue([paused.id])] })

  const computer = new AliveComputer()
  let minted = 0
  const attaches = new AttachRegister({ now: () => Date.now(), mint: () => `revivetoken-${(minted += 1)}-0123456789ab` })
  const manager = new ProcessManager({ records, blobs, computer, launchWindowMs: 0, attaches, doorUrl: "http://127.0.0.1:7" })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager, blobs }, main, { scanLost: true })

  // Provisioning happened BEFORE the relaunch — the environment holds
  // FRESH capabilities (the two-process era once raced a revived
  // driver against a stale endpoint file and drove a dead token).
  assert.equal(computer.launches.length, 1)
  assert.equal(computer.launches[0]?.env?.["BERRY_VIEW_WIRE"], "ws://127.0.0.1:7/attach/revivetoken-1-0123456789ab")
  assert.equal(computer.launches[0]?.env?.["BERRY_VIEW_GUARD"], "http://127.0.0.1:7/attach/revivetoken-1-0123456789ab/guard")
  // The view stands for the SUCCESSOR, and the revival record carries
  // the ask so a chain of revivals stays self-sufficient.
  const at = await records.snapshot()
  const revival = [...at.blockIds()].map((held) => at.block(held)).find((b) => b !== undefined && b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "revived")
  assert.ok(revival !== undefined)
  assert.ok(isJsonObject(revival.payload))
  // §12.8: the RESERVATION rides the revival record verbatim — recovery
  // re-reserves the recorded offer, never weakened to "any".
  assert.deepEqual(revival.payload["view"], { transport: "attach", offer: "desktop-pane", label: "Browser", raise: true })
  const views = manager.liveViewsFor(main)
  assert.equal(views.length, 1)
  assert.equal(views[0]?.transport, "attach")
  assert.equal(views[0]?.title, "Browser")
  assert.equal(views[0]?.url, "/attach/revivetoken-2-0123456789ab")
  // The capability never landed on the record — by construction.
  const rendered = JSON.stringify([...at.blockIds()].map((held) => at.block(held)?.payload))
  assert.ok(!rendered.includes("revivetoken-1-0123456789ab"), "the drive token is unrepresentable on the record")
})

test("§11.13 the revival CHAIN closes over the graph: a second restart revives the revived — self-sufficiency across generations", async () => {
  const { blobs, records, root, state } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\nsleep 999" }] }, [])
  const call = block(
    { role: "tool_call", tool: "sys_spawn", input: { value: program.id }, targets: { block: program.id } },
    [root.id, program.id],
    model,
  )
  const id: ProcessId = processIdFor(main, call.id)
  const result = block({ role: "tool_result", call: call.id, status: "ok", process: id }, [call.id])
  const paused = Block.create({
    type: PROCESS_TYPE,
    payload: { process: id, event: "suspended" },
    provenance: { kind: "process", data: null } as never,
    parents: [call.id],
  })
  await records.commit({ blocks: [root, program, call, result], headChanges: [Head.create(main, result.id)] })
  await records.commit({ blocks: [paused], headChanges: [] }) // graph evidence, as the shutdown lands it

  // First restart: the original revives into successor S1.
  const first = new AliveComputer()
  const managerOne = new ProcessManager({ records, blobs, computer: first, launchWindowMs: 0 })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager: managerOne, blobs }, main, { scanLost: true })
  assert.equal(first.launches.length, 1)
  let at = await records.snapshot()
  const revivalOne = [...at.blockIds()]
    .map((held) => at.block(held))
    .find((b) => b !== undefined && b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "revived")
  assert.ok(revivalOne !== undefined)
  const successor = processIdFor(main, revivalOne.id)

  // The machine dies again: S1's pause lands as graph evidence.
  const pausedAgain = Block.create({
    type: PROCESS_TYPE,
    payload: { process: successor, event: "suspended" },
    provenance: { kind: "process", data: null } as never,
    parents: [revivalOne.id],
  })
  await records.commit({ blocks: [pausedAgain], headChanges: [] })

  // Second restart, a FRESH machine: the family closure walks the
  // revival chain from the trajectory's one spawn ack — S1 is found
  // and revived although no queue and no delivery ever named it.
  const second = new AliveComputer()
  const managerTwo = new ProcessManager({ records, blobs, computer: second, launchWindowMs: 0 })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager: managerTwo, blobs }, main, { scanLost: true })
  assert.equal(second.launches.length, 1)
  assert.equal(new TextDecoder().decode(second.launches[0]?.program), "#!/bin/sh\nsleep 999")
  at = await records.snapshot()
  const revivals = [...at.blockIds()]
    .map((held) => at.block(held))
    .filter((b) => b !== undefined && b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "revived")
  assert.equal(revivals.length, 2) // one per generation — the chain, not a re-run of generation one
  assert.deepEqual([...(await state()).inputQueue], []) // and the input stayed the conversation's
})

test("§11.13 revival accepts the same one-line spawn shorthand as a fresh sys_spawn", async () => {
  const { blobs, records, root, state } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "node server.js --serve" }] }, [])
  const call = block(
    { role: "tool_call", tool: "sys_spawn", input: { value: program.id, args: ["--port", "4312"] }, targets: { block: program.id } },
    [root.id, program.id],
    model,
  )
  const id: ProcessId = processIdFor(main, call.id)
  const result = block({ role: "tool_result", call: call.id, status: "ok", process: id }, [call.id])
  const paused = Block.create({
    type: PROCESS_TYPE,
    payload: { process: id, event: "suspended" },
    provenance: { kind: "process", data: null } as never,
    parents: [call.id],
  })
  await records.commit({ blocks: [root, program, call, result], headChanges: [Head.create(main, result.id)] })
  await records.commit({ blocks: [paused], headChanges: [new Head(await state()).enqueue([paused.id])] })

  const computer = new AliveComputer()
  const manager = new ProcessManager({ records, blobs, computer, launchWindowMs: 0 })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager, blobs }, main, { scanLost: true })

  assert.equal(computer.launches.length, 1)
  assert.equal(new TextDecoder().decode(computer.launches[0]?.program), '#!/bin/sh\nexec node server.js --serve "$@"\n')
  assert.deepEqual(computer.launches[0]?.args, ["--port", "4312"])
})

test("§11.13 deliberate endings stay ended — an exited session never revives", async () => {
  const { blobs, records, root, state } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\ntrue" }] }, [])
  const call = block(
    { role: "tool_call", tool: "sys_spawn", input: { value: program.id }, targets: { block: program.id } },
    [root.id, program.id],
    model,
  )
  const id: ProcessId = processIdFor(main, call.id)
  const result = block({ role: "tool_result", call: call.id, status: "ok", process: id }, [call.id])
  const exited = Block.create({
    type: PROCESS_TYPE,
    payload: { process: id, event: "exit", code: 0, signal: null },
    provenance: { kind: "process", data: null } as never,
    parents: [call.id],
  })
  await records.commit({ blocks: [root, program, call, result], headChanges: [Head.create(main, result.id)] })
  await records.commit({ blocks: [exited], headChanges: [new Head(await state()).enqueue([exited.id])] })

  const computer = new AliveComputer()
  const manager = new ProcessManager({ records, blobs, computer })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager, blobs }, main, { scanLost: true })
  assert.equal(computer.launches.length, 0)
  assert.equal((await state()).inputQueue.length, 1) // nothing new landed
})

test("§11.13 a crash-cut session is marked lost AND revived — uncertainty stated, service restored", async () => {
  const { blobs, records, root, state } = await rig()
  const program = block({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\nsleep 999" }] }, [])
  const call = block(
    { role: "tool_call", tool: "sys_spawn", input: { value: program.id }, targets: { block: program.id } },
    [root.id, program.id],
    model,
  )
  const id: ProcessId = processIdFor(main, call.id)
  const result = block({ role: "tool_result", call: call.id, status: "ok", process: id }, [call.id])
  await records.commit({ blocks: [root, program, call, result], headChanges: [Head.create(main, result.id)] })

  const computer = new AliveComputer()
  const manager = new ProcessManager({ records, blobs, computer, launchWindowMs: 0 })
  await recoverHead({ records, handlers: SYSTOOL_HANDLERS, manager, blobs }, main, { scanLost: true })

  assert.equal(computer.launches.length, 1)
  // §11.13: BOOT IS BOOT — uncertainty and continuation are stated in
  // the GRAPH (lost first, revived second), while the head's input and
  // the feed stay the conversation's.
  const at = await records.snapshot()
  assert.deepEqual([...(await state()).inputQueue], [])
  const events = [...at.blockIds()]
    .map((held) => at.block(held))
    .filter((b) => b !== undefined && b.type === PROCESS_TYPE && isJsonObject(b.payload))
    .map((b) => (b as Block).payload as { [key: string]: unknown })
    .filter((payload) => payload["event"] === "lost" || payload["event"] === "revived")
    .map((payload) => payload["event"])
  assert.deepEqual(events.sort(), ["lost", "revived"]) // both stated, once each
})
