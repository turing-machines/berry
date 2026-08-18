import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, PROCESS_TYPE, BLOB_TYPE } from "../../core/block.ts"
import type { Bytes, BlockId } from "../../core/codec.ts"
import { CODEC, blobIdFromText } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import type { HeadName } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { decodeBundle, encodeBundle } from "../../core/bundle.ts"
import type { RecordCommit } from "../../core/store-model.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import type { Process, ProcessEvent, Computer, Program } from "../../ports/computer.ts"
import type { ProcessId } from "../../core/names.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { FileBridge } from "../../adapters/computer/file-bridge.ts"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"
import { decodeTree } from "../../core/tree.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { ProcessManager } from "../../machine/process-manager.ts"
import { COMPUTER_CAPABILITY, SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS, machineStorePair } from "../../machine/systools.ts"
import { computerSystools } from "../../machine/computer-systools.ts"

const utf8 = new TextEncoder()
const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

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

const call = (index: number, tool: string, input: JsonValue): ModelEvent => ({
  kind: "call",
  index,
  tool,
  inputDelta: JSON.stringify(input),
  tokens: 0,
})
const end: ModelEvent = { kind: "end", carry: null, usage: null }

class FakeProcess implements Process {
  readonly writes: Bytes[] = []
  closed = false
  /** Scripts: what the process does when stdin closes. */
  exitOnClose: Readonly<{ code: number | null; signal: string | null }> | undefined
  endOnClose = false
  private readonly queue: ProcessEvent[] = []
  private notify: (() => void) | undefined
  private ended = false

  emit(event: ProcessEvent): void {
    this.queue.push(event)
    this.notify?.()
  }

  endStream(): void {
    this.ended = true
    this.notify?.()
  }

  writeStdin(bytes: Bytes): Promise<number> {
    this.writes.push(bytes)
    return Promise.resolve(bytes.byteLength)
  }

  async closeStdin(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.exitOnClose !== undefined) {
      this.emit({ kind: "exit", ...this.exitOnClose })
      this.exitOnClose = undefined
    }
    if (this.endOnClose) this.endStream()
  }

  stops = 0

  async stop(): Promise<void> {
    this.stops += 1
  }

  /** Scripts: the group-liveness answer after the exit (§11.12). */
  lingersFlag = false

  lingers(): boolean {
    return this.lingersFlag
  }

  events(): AsyncIterable<ProcessEvent> {
    const self = this
    return (async function* () {
      for (;;) {
        while (self.queue.length > 0) {
          const event = self.queue.shift() as ProcessEvent
          yield event
          if (event.kind === "exit") return
        }
        if (self.ended) return
        await new Promise<void>((resolve) => {
          self.notify = resolve
        })
        self.notify = undefined
      }
    })()
  }
}

class FakeComputer implements Computer {
  readonly launches: { id: ProcessId; program: Program; args: readonly string[] }[] = []
  readonly process = new FakeProcess()

  async spawn(id: ProcessId, program: Program, args: readonly string[]): Promise<Process> {
    this.launches.push({ id, program, args })
    return this.process
  }
}

/** Boot a machine whose main head declares tools/run at a message program
 * implementation, with the Computer capability granted. */
const rig = async (
  options: Readonly<{
    passes: ModelEvent[][]
    descriptor?: Readonly<{ [key: string]: JsonValue }>
    bridge?: boolean
    budgetMs?: number
    engine?: boolean
  }>,
) => {
  const blobs = new MemoryBlobs()
  const inner = new MemoryRecords(blobs)
  const commits: RecordCommit[] = []
  const records: RecordStore = {
    line: inner.line,
    snapshot: () => inner.snapshot(),
    commit: (change) => {
      commits.push(change)
      return inner.commit(change)
    },
  }
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  const implementation = msg({ role: "user", parts: [{ kind: "text", text: "#!/bin/fake\nbody" }] })
  const descriptor = { description: "run the fake program", input: { type: "object" }, ...(options.descriptor ?? {}), body: implementation.id as string }
  const descriptorBlock = msg({ role: "assistant", parts: [{ kind: "json", value: descriptor }] })
  await records.commit({ blocks: [root, implementation, descriptorBlock], headChanges: [Head.create(main, root.id)] })

  const pair = machineStorePair(
    root.id,
    "test-setup",
    { key: "tools/run", value: descriptor },
    { block: descriptorBlock.id },
    { key: "tools/run", block: descriptorBlock.id },
  )
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: [pair.call, pair.result], headChanges: [new Head(state).advance(pair.tip, 0)] })

  const computer = new FakeComputer()
  const woken: HeadName[] = []
  // §7.11 THE RECORD WAKES: the rig observes wakes the way Machine makes
  // them — derived from the commit's own HeadChanges, never a manager dep.
  const waking: typeof records = {
    line: records.line,
    snapshot: () => records.snapshot(),
    commit: async (change) => {
      await records.commit(change)
      for (const held of change.headChanges) woken.push(held.name)
    },
  }
  const manager = new ProcessManager({
    records: waking,
    blobs,
    computer,
    ...(options.bridge === false ? {} : { bridge: (kind: "line" | "file") => (kind === "file" ? new FileBridge() : new LineBridge()) }),
    graceMs: 5,
  })
  const step = new Step({
    records,
    blobs,
    model: new FakeModel(options.passes.map((pass) => [...pass])),
    config,
    table: SystoolTable.build(new Set([COMPUTER_CAPABILITY])),
    handlers: { ...SYSTOOL_HANDLERS, ...computerSystools(manager, blobs) }, // §17.3: a granted contract carries its handler
    ...(options.engine === false ? {} : { manager }),
    ...(options.budgetMs === undefined ? {} : { toolProcessBudgetMs: options.budgetMs }),
  })
  const enqueueUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    const s = (await records.snapshot()).head(main)
    assert.ok(s !== undefined)
    await records.commit({ blocks: [block], headChanges: [new Head(s).enqueue([block.id])] })
  }
  const lastResult = async () => {
    const at = await records.snapshot()
    const s = at.head(main)
    assert.ok(s !== undefined)
    const block = at.block(s.tip)
    assert.ok(block !== undefined)
    return { block, message: decodeMessage(block.payload) }
  }
  const queue = async (): Promise<readonly BlockId[]> => {
    const s = (await records.snapshot()).head(main)
    assert.ok(s !== undefined)
    return s.inputQueue
  }
  const payloadOf = async (id: BlockId): Promise<JsonValue> => {
    const block = (await records.snapshot()).block(id)
    assert.ok(block !== undefined)
    return block.payload
  }
  const until = async (condition: () => Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 500; i += 1) {
      if (await condition()) return
      await sleepMs(2)
    }
    assert.fail("condition never held")
  }
  return { records, blobs, commits, computer, manager, step, enqueueUser, lastResult, queue, payloadOf, until, woken }
}

const runPass: ModelEvent[][] = [[call(0, "run", { word: "hi" }), end]]

test("§14.4/§14.13 a granted program tool runs in Computer: exit 0 settles ok, parts in output order, no Head", async () => {
  const r = await rig({ passes: runPass })
  // §11.6: units of ONE event coalesce, so the order witness spans two events
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("one\n") })
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("two\n") })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")

  const { block, message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  assert.deepEqual(Object.keys(message.extension), ["parts"]) // §14.9: the exact extension, nothing detached
  const parts = message.extension["parts"]
  assert.ok(Array.isArray(parts) && parts.length === 2)
  const texts = await Promise.all(
    parts.map(async (part) => {
      assert.ok(isJsonObject(part) && typeof part["block"] === "string")
      const payload = await r.payloadOf(part["block"] as BlockId)
      assert.ok(isJsonObject(payload) && payload["event"] === "stdout")
      return isJsonObject(payload["part"]) ? payload["part"]["text"] : undefined
    }),
  )
  assert.deepEqual(texts, ["one", "two"]) // §11.11: parts preserve output order

  // §14.13/§11.11: referenced output attaches as ordered parents — no
  // merge; the terminal process block comes last.
  const first = block.parents[0]
  assert.ok(first !== undefined)
  const callPayload = await r.payloadOf(first)
  assert.ok(isJsonObject(callPayload) && callPayload["role"] === "tool_call")
  const trailing = block.parents.slice(1)
  assert.equal(trailing.length, 3)
  assert.deepEqual(trailing.slice(0, 2), parts.map((p) => (isJsonObject(p) ? p["block"] : undefined)))
  const last = trailing[2]
  assert.ok(last !== undefined)
  const terminal = await r.payloadOf(last)
  assert.ok(isJsonObject(terminal) && terminal["event"] === "exit" && terminal["code"] === 0)

  // §14.13: no Head — the machine holds only main.
  const at = await r.records.snapshot()
  assert.deepEqual([...at.headsInNameOrder()].map((h) => h.name), [main])

  // §13.1: the pinned message projected into program bytes.
  const launched = r.computer.launches[0]
  assert.ok(launched !== undefined)
  assert.ok(new TextDecoder().decode(launched.program.bytes).startsWith("#!/bin/fake"))
})

test("§14.13 the input is written once as canonical JSON, then stdin closes", async () => {
  const r = await rig({ passes: runPass })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  assert.equal(r.computer.process.writes.length, 1)
  assert.deepEqual(r.computer.process.writes[0], CODEC.bytes({ word: "hi" }))
  assert.equal(r.computer.process.closed, true)
})

test("§14.13 every other exit faults with the same projection — parts kept as diagnostics", async () => {
  const r = await rig({ passes: runPass })
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("log line\n") })
  r.computer.process.exitOnClose = { code: 3, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "process_exit")
  assert.ok(isJsonObject(message.fault.detail) && message.fault.detail["code"] === 3)
  assert.ok(!("output" in message.fault.detail)) // the parts speak; no silence note over evidence
  assert.ok(message.parts !== undefined && message.parts.length === 1) // §11.11: evidence never vanishes
})

test("§14.13 a silent exit states its silence — a probe's bare non-zero status must never read as a wordless machine failure", async () => {
  // The witness: a live `ls <missing> 2>/dev/null && …` answered its
  // probe honestly (exit 2, zero bytes) and the fault came as a bare
  // {"code":2,"signal":null} — nothing stated that nothing was emitted.
  const r = await rig({ passes: runPass })
  r.computer.process.exitOnClose = { code: 2, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "process_exit")
  assert.ok(isJsonObject(message.fault.detail) && message.fault.detail["code"] === 2)
  const output = message.fault.detail["output"]
  assert.ok(typeof output === "string" && output.includes("emitted nothing"), "the silence is stated in the fault itself")
  // §14.13: the INPUT ROAD is stated — a live client read argv for its
  // input and burned three passes discovering the stdin delivery
  const input = message.fault.detail["input"]
  assert.ok(typeof input === "string" && input.includes("stdin") && input.includes("argv"), "the delivery road is the fault's world")
})

test("§14.13 the exit-data lane: a supervised program's non-zero status rides the OK as data — red is reserved for a broken tool", async () => {
  // The witness: `pgrep -af <absent daemon>` answered "no" with exit 1
  // plus useful output, and the call wore a red process_exit fault the
  // operator read as "the tool did not work" — while the SAME exit on
  // the persistent path was always a calm data record.
  const r = await rig({ passes: runPass, descriptor: { exit: "data" } })
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("evidence line\n") })
  r.computer.process.exitOnClose = { code: 1, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const exit = message.extension["exit"]
  assert.ok(isJsonObject(exit) && exit["code"] === 1 && exit["signal"] === null)
  assert.ok(!("output" in exit)) // the parts speak; no silence note over evidence
  const parts = message.extension["parts"]
  assert.ok(Array.isArray(parts) && parts.length === 1)
})

test("§14.13 exit-data: a signal death states the signal it was, and an unclean silent run states its silence", async () => {
  const r = await rig({ passes: runPass, descriptor: { exit: "data" } })
  r.computer.process.exitOnClose = { code: null, signal: "SIGTERM" }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const exit = message.extension["exit"]
  assert.ok(isJsonObject(exit) && exit["code"] === null && exit["signal"] === "SIGTERM")
  const output = exit["output"]
  assert.ok(typeof output === "string" && output.includes("emitted nothing"))
})

test("§11.12 a dead shell's surviving group is STATED, never a silent ok over escapees", async () => {
  // The witness: a live model ran `cli.js … > log 2>&1 &`, the shell
  // exited 0, the ok said nothing, and the daemon lived (then died)
  // invisibly — the model discovered the escape only by ps archaeology.
  const r = await rig({ passes: runPass, descriptor: { exit: "data" } })
  r.computer.process.lingersFlag = true
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const exit = message.extension["exit"]
  assert.ok(isJsonObject(exit) && exit["code"] === 0)
  const lingering = exit["lingering"]
  assert.ok(typeof lingering === "string" && lingering.includes("STILL RUN") && lingering.includes("sys_spawn"), "the escapees are stated with the living road")
})

test("§14.13 exit-data: a clean exit rides the same one shape — never absence-guessing", async () => {
  const r = await rig({ passes: runPass, descriptor: { exit: "data" } })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const exit = message.extension["exit"]
  assert.ok(isJsonObject(exit) && exit["code"] === 0 && exit["signal"] === null && !("output" in exit))
})

test("§14.13 operation-exit: a reported entity failure is data, while the tool remains healthy", async () => {
  const r = await rig({ passes: runPass, descriptor: { exit: "operation" } })
  r.computer.process.emit({
    kind: "stderr",
    bytes: utf8.encode('{"operation":{"status":"error","code":"browser_missing","message":"the requested browser is not installed","detail":{"browser":"chromium"}}}\n'),
  })
  r.computer.process.exitOnClose = { code: 1, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  assert.deepEqual(message.extension["operation"], {
    status: "error",
    code: "browser_missing",
    message: "the requested browser is not installed",
    detail: { browser: "chromium" },
  })
  assert.deepEqual(message.extension["exit"], { code: 1, signal: null })
})

test("§14.13 operation-exit never masks a tool crash or a broken report protocol", async () => {
  for (const output of ["SyntaxError: broken tool\n", '{"operation":{"status":"error","code":"bad"}}\n']) {
    const r = await rig({ passes: runPass, descriptor: { exit: "operation" } })
    r.computer.process.emit({ kind: "stderr", bytes: utf8.encode(output) })
    r.computer.process.exitOnClose = { code: 1, signal: null }
    await r.enqueueUser("use run")
    await r.step.run(main)
    const { message } = await r.lastResult()
    assert.ok(message.role === "tool_result" && message.status === "fault")
    assert.equal(message.fault.code, "process_exit")
    assert.ok(isJsonObject(message.fault.detail) && typeof message.fault.detail["operationReport"] === "string")
  }

  const mismatch = await rig({ passes: runPass, descriptor: { exit: "operation" } })
  mismatch.computer.process.emit({
    kind: "stdout",
    bytes: utf8.encode('{"operation":{"status":"error","code":"refused","message":"reported failure"}}\n'),
  })
  mismatch.computer.process.exitOnClose = { code: 0, signal: null }
  await mismatch.enqueueUser("use run")
  await mismatch.step.run(main)
  const { message } = await mismatch.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "operation_protocol_invalid")
})

test("§11.7/§11.11 byte frames stand as blob descriptors wearing the declared boundary media type", async () => {
  const raw = new Uint8Array([0xff, 0x00, 0x01])
  const r = await rig({ passes: runPass, bridge: false, descriptor: { stream: "stdout", mediaType: "image/png" } })
  r.computer.process.emit({ kind: "stdout", bytes: raw })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { block, message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const parts = message.extension["parts"]
  assert.ok(Array.isArray(parts) && parts.length === 1 && isJsonObject(parts[0]))
  const descriptor = await r.payloadOf(parts[0]["block"] as BlockId)
  assert.ok(isJsonObject(descriptor))
  assert.equal(descriptor["mediaType"], "image/png") // §11.7: declared, never sniffed
  assert.deepEqual(await r.blobs.get(blobIdFromText(descriptor["blob"] as string)), raw)
  // §11.11: the descriptor precedes its process record among the parents.
  const trailing = block.parents.slice(1)
  assert.equal(trailing[0], parts[0]["block"])
  const record = await r.payloadOf(trailing[1] as BlockId)
  assert.ok(isJsonObject(record) && record["event"] === "stdout")
})

test("§11.12 a call that outlives the budget detaches: ok with output so far, process and detached", async () => {
  const r = await rig({ passes: runPass, budgetMs: 50 })
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("early\n") })
  await r.enqueueUser("use run")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  assert.deepEqual(Object.keys(message.extension).sort(), ["detached", "parts", "process"])
  assert.equal(message.extension["detached"], true)
  const parts = message.extension["parts"]
  assert.ok(Array.isArray(parts) && parts.length === 1)

  // §11.12: nothing is killed — the same session now delivers per-frame
  // onto the launching Head, and the registry still knows the process.
  const id = message.extension["process"] as ProcessId
  assert.ok(r.manager.active(id) !== undefined)
  // §10.9: a detached tool run's face is the CALL, not the shared tool
  // body — a live line leaked three pollers all wearing the body's face.
  const live = r.manager.liveFor(main).find((p) => p.process === id)
  assert.ok(live !== undefined && live.face.startsWith("run "), `the face is the call's own gist: ${live?.face}`)
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("late\n") })
  await r.until(async () => (await r.queue()).length === 1)
  const landed = (await r.queue())[0]
  assert.ok(landed !== undefined)
  const payload = await r.payloadOf(landed)
  assert.ok(isJsonObject(payload) && payload["event"] === "stdout")
  assert.ok(r.woken.includes(main))
  r.computer.process.emit({ kind: "exit", code: 0, signal: null })
  await r.until(async () => r.manager.active(id) === undefined)
})

test("§14.15 a lost terminal settles indeterminate — an uncertain Computer effect is never replayed", async () => {
  const r = await rig({ passes: runPass })
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("partial\n") })
  r.computer.process.endOnClose = true
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "indeterminate")
  assert.equal(message.fault.code, "process_lost")
  assert.ok(message.parts !== undefined && message.parts.length === 1)
})

test("§11.7/§11.11 files framing: every unit names its path and type, the exact files field pairs paths with blocks", async () => {
  const r = await rig({ passes: runPass, descriptor: { files: true } })
  r.computer.process.emit({
    kind: "stdout",
    bytes: utf8.encode(
      '{"path":"a.txt","text":"alpha"}\n{"path":"b.bin","mediaType":"image/png","base64":"AAEC"}\nplain note\n',
    ),
  })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { block, message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  assert.deepEqual(Object.keys(message.extension).sort(), ["files", "parts"])
  const files = message.extension["files"]
  assert.ok(isJsonObject(files) && typeof files["a.txt"] === "string" && typeof files["b.bin"] === "string")
  const alpha = await r.payloadOf(files["a.txt"] as BlockId)
  assert.ok(isJsonObject(alpha))
  assert.equal(alpha["mediaType"], "application/octet-stream") // §11.7: defaulted, never sniffed
  const bin = await r.payloadOf(files["b.bin"] as BlockId)
  assert.ok(isJsonObject(bin))
  assert.equal(bin["mediaType"], "image/png") // the unit's own declared type
  assert.deepEqual(await r.blobs.get(blobIdFromText(bin["blob"] as string)), new Uint8Array([0, 1, 2]))
  const parts = message.extension["parts"]
  assert.ok(Array.isArray(parts) && parts.length === 3) // two file descriptors and the plain line
  // §11.7: the record keeps the unit's own path beside the delivered part.
  const withPath = await Promise.all(block.parents.slice(1).map((id) => r.payloadOf(id)))
  const named = withPath.filter((p) => isJsonObject(p) && typeof p["path"] === "string").map((p) => (p as { path: string }).path)
  assert.deepEqual(named, ["a.txt", "b.bin"])
})

test("§11.10/§11.11 tree framing: one minted manifest is the one address; the later unit wins its path", async () => {
  const r = await rig({ passes: runPass, descriptor: { tree: true } })
  r.computer.process.emit({
    kind: "stdout",
    bytes: utf8.encode('{"path":"a.txt","text":"alpha"}\n{"path":"b.txt","text":"beta"}\n{"path":"a.txt","text":"rewritten"}\n'),
  })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { block, message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  assert.deepEqual(Object.keys(message.extension).sort(), ["parts", "tree"])
  const parts = message.extension["parts"]
  assert.ok(Array.isArray(parts) && parts.length === 1 && isJsonObject(parts[0])) // one address, never N loose parts
  const manifestId = parts[0]["block"]
  assert.equal(message.extension["tree"], manifestId)
  const manifest = await r.payloadOf(manifestId as BlockId) // committed atomically with the result
  const entries = decodeTree(manifest)
  assert.deepEqual(entries.map((e) => e.path), ["a.txt", "b.txt"]) // first appearance keeps the order
  const rewritten = await r.payloadOf(entries[0]?.block as BlockId)
  assert.ok(isJsonObject(rewritten))
  assert.deepEqual(await r.blobs.get(blobIdFromText(rewritten["blob"] as string)), utf8.encode("rewritten")) // the later unit wins
  assert.equal(block.parents.at(-1), manifestId) // the manifest attaches as the last ordered parent
})

test("§11.11 a failed framed call keeps the loose parts — evidence never vanishes into an undelivered tree", async () => {
  const r = await rig({ passes: runPass, descriptor: { tree: true } })
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode('{"path":"a.txt","text":"alpha"}\n') })
  r.computer.process.exitOnClose = { code: 2, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.ok(message.parts !== undefined && message.parts.length === 1) // the loose descriptor stays
})

test("§14.4 dispatch rechecks authority: an admitted computer route without an engine faults", async () => {
  const r = await rig({ passes: runPass, engine: false })
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { block, message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "tool_route_ungranted")
  // Admission admitted the pin — the refusal is dispatch's, not admission's.
  const first = block.parents[0]
  assert.ok(first !== undefined)
  const callPayload = await r.payloadOf(first)
  assert.ok(isJsonObject(callPayload) && isJsonObject(callPayload["targets"]))
})

test("§7.10/§11.11 an abort requests a stop and keeps the loose parts; the drain continues to the exit record", async () => {
  const r = await rig({ passes: runPass })
  r.computer.process.emit({ kind: "stdout", bytes: utf8.encode("one\n") })
  await r.enqueueUser("use run")
  const controller = new AbortController()
  const running = r.step.run(main, controller.signal)
  await r.until(async () => r.commits.some((c) => c.blocks.some((b) => b.type === PROCESS_TYPE)))
  controller.abort()
  const outcome = await running
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "cancelled")
  assert.equal(message.fault.code, "call_interrupted")
  assert.ok(message.parts !== undefined && message.parts.length === 1)
  // §7.10: the stop sequence escalates past the grace period
  await r.until(async () => r.computer.process.stops > 0)
  // the drain continues to its exit record — landed as evidence, never
  // enqueued on the head whose wait was cancelled
  r.computer.process.emit({ kind: "exit", code: 0, signal: null })
  await r.until(async () =>
    r.commits.some((c) => c.blocks.some((b) => b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "exit")),
  )
  assert.equal((await r.queue()).length, 0)
})

test("§14.13 a whole-field graph: pointer materializes into the program's stdin; the call block keeps the pointer", async () => {
  // The live class: a model named an image's canonical descriptor id as
  // write_file content and the workspace received 71 bytes of text — the
  // machine's address vocabulary died at the tool-input seam.
  const content = msg({ role: "assistant", parts: [{ kind: "text", text: "the inserted content" }] })
  const pointer = `graph:${content.id}`
  const r = await rig({ passes: [[call(0, "run", { word: pointer, literal: "graph: not an address" }), end]] })
  await r.records.commit({ blocks: [content], headChanges: [] })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const written = JSON.parse(new TextDecoder().decode(r.computer.process.writes[0])) as { [key: string]: unknown }
  assert.equal(written["word"], "the inserted content") // the program received the content
  assert.equal(written["literal"], "graph: not an address") // not an address shape — literal forever
  // never retyped: the committed call still holds the pointer, not the content
  const { block, message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const first = block.parents[0]
  assert.ok(first !== undefined)
  const callPayload = await r.payloadOf(first)
  assert.ok(isJsonObject(callPayload) && isJsonObject(callPayload["input"]))
  assert.equal(callPayload["input"]["word"], pointer)
  // §14.13: the insertion is a STATED act — the result names the field,
  // the pointer it carried and the size of the text it became.
  assert.deepEqual(message.extension["materialized"], { word: { pointer, chars: "the inserted content".length } })
})

test("§14.13 an insertion into a path-shaped field is a stated act: the process-exit fault names what the machine did", async () => {
  // The live class: read_file(file: "sha256:…") — the insertion silently
  // rewrote the path field into 1587 chars of source, the program saw a
  // garbage path, and only its own ENOENT teaching rescued the pass.
  const content = msg({ role: "assistant", parts: [{ kind: "text", text: "def add(a, b): return a + b" }] })
  const r = await rig({ passes: [[call(0, "run", { file: content.id as string }), end]] })
  await r.records.commit({ blocks: [content], headChanges: [] })
  r.computer.process.exitOnClose = { code: 1, signal: null }
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "process_exit")
  const detail = message.fault.detail as { [key: string]: unknown }
  assert.deepEqual(detail["materialized"], { file: { pointer: content.id, chars: "def add(a, b): return a + b".length } })
})

test("§14.13 a dangling graph: pointer faults the call before any process spawns", async () => {
  const r = await rig({ passes: [[call(0, "run", { word: `graph:sha256:${"a".repeat(64)}` }), end]] })
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(r.computer.launches.length, 0) // no process ever spawned

  // a key-shaped pointer that is not standing faults with its own lesson,
  // wearing the key_unknown identity the §8.3 set round retries
  const keyed = await rig({ passes: [[call(0, "run", { word: "graph:keys/nothing" }), end]] })
  await keyed.enqueueUser("use run")
  await keyed.step.run(main)
  const { message: keyedMessage } = await keyed.lastResult()
  assert.ok(keyedMessage.role === "tool_result" && keyedMessage.status === "fault")
  assert.equal(keyedMessage.fault.code, "key_unknown")
})

test("§14.13 binary bytes cannot ride a JSON string — the fault names the bytes road, never mints mojibake", async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]) // a PNG lead, not UTF-8
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: CODEC.blobId(bytes) as string, mediaType: "image/png", size: bytes.byteLength },
    provenance,
    parents: [],
  })
  const r = await rig({ passes: [[call(0, "run", { word: `graph:${descriptor.id}` }), end]] })
  await r.blobs.put(bytes)
  await r.records.commit({ blocks: [descriptor], headChanges: [] })
  await r.enqueueUser("use run")
  await r.step.run(main)
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "graph_pointer_not_text")
  assert.ok(JSON.stringify(message.fault.detail).includes("sys_stdin"))
  assert.equal(r.computer.launches.length, 0)
})

test("§14.13 a bare strict digest is a pointer by prior — it inserts; whitespace un-collides the literal", async () => {
  // Three fresh lines in a row wrote a bare id as write_file content:
  // the machine's own acks and files fields teach exactly that spelling,
  // so refusing it was strictness against the prior the machine minted.
  const content = msg({ role: "assistant", parts: [{ kind: "text", text: "the pointed content" }] })
  const r = await rig({
    passes: [[call(0, "run", { word: content.id, escaped: `${content.id}\n`, hex: "a".repeat(64) }), end]],
  })
  await r.records.commit({ blocks: [content], headChanges: [] })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const written = JSON.parse(new TextDecoder().decode(r.computer.process.writes[0])) as { [key: string]: unknown }
  assert.equal(written["word"], "the pointed content") // the bare digest inserted
  assert.equal(written["escaped"], `${content.id}\n`) // whitespace keeps the literal id text
  assert.equal(written["hex"], "a".repeat(64)) // bare hex without sha256: stays literal here
  // the committed call still holds the digest, never the content
  const { block } = await r.lastResult()
  const first = block.parents[0]
  assert.ok(first !== undefined)
  const callPayload = await r.payloadOf(first)
  assert.ok(isJsonObject(callPayload) && isJsonObject(callPayload["input"]))
  assert.equal(callPayload["input"]["word"], content.id)
})

test("§14.13 a declared payload field rides RAW after the input line — binary writes by pointer in one call", async () => {
  // The last teaching fault of the image scenario dies here: base64
  // died unminted, and the cat ritual died for files.
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: CODEC.blobId(bytes) as string, mediaType: "image/png", size: bytes.byteLength },
    provenance,
    parents: [],
  })
  const r = await rig({
    passes: [[call(0, "run", { file: "bg.png", content: descriptor.id }), end]],
    descriptor: { stdin: "content" },
  })
  await r.blobs.put(bytes)
  await r.records.commit({ blocks: [descriptor], headChanges: [] })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("use run")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const written = r.computer.process.writes[0]
  assert.ok(written !== undefined)
  const newline = written.indexOf(0x0a)
  assert.ok(newline > 0)
  const doc = JSON.parse(new TextDecoder().decode(written.subarray(0, newline))) as { [key: string]: unknown }
  assert.equal(doc["file"], "bg.png")
  assert.equal(doc["content"], undefined) // the payload field is stripped from the document
  assert.deepEqual(new Uint8Array(written.subarray(newline + 1)), bytes) // raw bytes, no encoding
  // a literal payload rides the same frame as its UTF-8
  const literal = await rig({
    passes: [[call(0, "run", { file: "a.txt", content: "plain words\nwith a newline" }), end]],
    descriptor: { stdin: "content" },
  })
  literal.computer.process.exitOnClose = { code: 0, signal: null }
  await literal.enqueueUser("use run")
  await literal.step.run(main)
  const framed = literal.computer.process.writes[0]
  assert.ok(framed !== undefined)
  const cut = framed.indexOf(0x0a)
  assert.equal(new TextDecoder().decode(framed.subarray(cut + 1)), "plain words\nwith a newline")
})

test("§14.13 the closure payload form: the declared pointer materializes as the §5.6 bundle — byte-identical to the closure door's answer", async () => {
  // the rig's blocks are content-addressed, so the descriptor block's id
  // is knowable before the rig exists — the pass can name it
  const implementation = msg({ role: "user", parts: [{ kind: "text", text: "#!/bin/fake\nbody" }] })
  const stdinDecl = { stdin: { field: "bundle", form: "closure" } } as const
  const descriptor = { description: "run the fake program", input: { type: "object" }, ...stdinDecl, body: implementation.id as string }
  const descriptorBlock = msg({ role: "assistant", parts: [{ kind: "json", value: descriptor }] })
  const r = await rig({
    passes: [[call(0, "run", { peer: "http://far.example", bundle: descriptorBlock.id as string }), end]],
    descriptor: stdinDecl,
  })
  r.computer.process.exitOnClose = { code: 0, signal: null }
  await r.enqueueUser("deliver")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  // stdin = the input document (payload field stripped) + newline + the
  // whole bundle: the descriptor root carries its implementation parent,
  // and the bytes equal what GET /closure would serve for the same root.
  const at = await r.records.snapshot()
  const bundle = await encodeBundle(
    (id) => at.block(id),
    (blob) => r.blobs.get(blob),
    [descriptorBlock.id],
  )
  const written = r.computer.process.writes.reduce((all, w) => {
    const next = new Uint8Array(all.byteLength + w.byteLength)
    next.set(all, 0)
    next.set(w, all.byteLength)
    return next
  }, new Uint8Array(0))
  const doc = CODEC.bytes({ peer: "http://far.example" })
  const expected = new Uint8Array(doc.byteLength + 1 + bundle.byteLength)
  expected.set(doc, 0)
  expected[doc.byteLength] = 0x0a
  expected.set(bundle, doc.byteLength + 1)
  assert.deepEqual(written, expected)
  // the bundle round-trips whole on the far side — self-verifying §5.6
  // (the rig mints its descriptor without the door's body parent, so
  // this closure is exactly the one root)
  const decoded = decodeBundle(written.subarray(doc.byteLength + 1))
  assert.deepEqual(decoded.blocks.map((b) => b.id), [descriptorBlock.id])
  // §14.13/§10.14: the result states the measure of what left — the
  // same numbers the closure door's ?measure answers for this root, so
  // the sender reads the cost of its root where it reads the receipt.
  assert.deepEqual(message.extension["payload"], { closure: { blocks: 1, blobs: 0, bytes: bundle.byteLength } })
})

test("§14.13/§14.10 a refused letter still states its measure — the fault detail carries what the pipe fed the program", async () => {
  // the refusal is where the teaching matters most: a letter measuring
  // the sender's whole line means the sender rooted at its tip.
  const letter = msg({ role: "assistant", parts: [{ kind: "text", text: "a letter refused afar" }] })
  const stdinDecl = { stdin: { field: "bundle", form: "closure" } } as const
  const r = await rig({
    passes: [[call(0, "run", { bundle: letter.id as string }), end]],
    descriptor: stdinDecl,
  })
  await r.records.commit({ blocks: [letter], headChanges: [] })
  r.computer.process.exitOnClose = { code: 22, signal: null }
  await r.enqueueUser("deliver")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "process_exit")
  const at = await r.records.snapshot()
  const bundle = await encodeBundle(
    (id) => at.block(id),
    (blob) => r.blobs.get(blob),
    [letter.id],
  )
  const detail = message.fault.detail as { [key: string]: unknown }
  assert.deepEqual(detail["payload"], { closure: { blocks: 1, blobs: 0, bytes: bundle.byteLength } })
})

test("§14.13 the closure form is explicit intent: a payload naming no block refuses toward the pointer, no process spawned", async () => {
  const stdinDecl = { stdin: { field: "bundle", form: "closure" } } as const
  const r = await rig({ passes: [[call(0, "run", { bundle: "just words" }), end]], descriptor: stdinDecl })
  await r.enqueueUser("deliver")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "payload_not_closure")
  assert.equal(r.computer.launches.length, 0) // faulted before any launch (§14.13: pointers materialize BEFORE the spawn)
})
