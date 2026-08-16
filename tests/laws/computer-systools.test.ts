import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, PROCESS_TYPE, BLOB_TYPE } from "../../core/block.ts"
import type { Bytes, BlockId } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import type { ProcessId } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import type { RecordCommit } from "../../core/store-model.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import type { Process, ProcessEvent, Computer, Program } from "../../ports/computer.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { COMPUTER_CAPABILITY, SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { computerSystools } from "../../machine/computer-systools.ts"
import { ProcessManager } from "../../machine/process-manager.ts"

const utf8 = new TextEncoder()
const utf8Decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
const provenance = { kind: "machine", data: null }
const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

/** Descriptor and bytes are pure values, computable before any store. */
const blobProgram = (text: string) => {
  const bytes = utf8.encode(text)
  return {
    bytes,
    descriptor: Block.create({
      type: BLOB_TYPE,
      payload: { blob: CODEC.blobId(bytes), mediaType: "text/x-shellscript", size: bytes.byteLength },
      provenance,
      parents: [],
    }),
  }
}

class FakeModel implements Model {
  readonly contexts: ModelContext[] = []
  private readonly passes: ModelEvent[][]

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(_config: ModelConfig, context: ModelContext): AsyncIterable<ModelEvent> {
    this.contexts.push(context)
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
  readonly written: Bytes[] = []
  failWrites = false
  onStop: (() => void) | undefined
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
    if (this.failWrites) return Promise.reject(new Error("pipe broke mid-write"))
    this.written.push(bytes)
    return Promise.resolve(bytes.byteLength)
  }

  closed = false

  async closeStdin(): Promise<void> {
    this.closed = true
  }

  async stop(): Promise<void> {
    this.onStop?.()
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
  readonly processes: FakeProcess[] = []

  async spawn(id: ProcessId, program: Program, args: readonly string[]): Promise<Process> {
    this.launches.push({ id, program, args })
    const process = new FakeProcess()
    this.processes.push(process)
    return process
  }
}

const rig = async () => {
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
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const computer = new FakeComputer()
  const manager = new ProcessManager({ records, blobs, computer, bridge: () => new LineBridge(), graceMs: 5 })
  const scripted: ModelEvent[][] = []
  const model = new FakeModel(scripted)
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set([COMPUTER_CAPABILITY])),
    handlers: { ...SYSTOOL_HANDLERS, ...computerSystools(manager, blobs) },
    manager, // §10.9: the PROCESSES region reads the same registry the handlers use
  })
  const state = async () => {
    const s = (await records.snapshot()).head(main)
    assert.ok(s !== undefined)
    return s
  }
  const trajectory = async (): Promise<readonly Block[]> => {
    const at = await records.snapshot()
    const chain: Block[] = []
    let cursor: BlockId | undefined = (await state()).tip
    while (cursor !== undefined) {
      const block = at.block(cursor)
      assert.ok(block !== undefined)
      chain.unshift(block)
      cursor = block.parents[0]
    }
    return chain
  }
  const lastResult = async () => {
    const chain = await trajectory()
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const block = chain[i]
      if (block === undefined || block.type !== MESSAGE_TYPE) continue
      const message = decodeMessage(block.payload)
      if (message.role !== "tool_result") continue
      if (message.status === "ok") return { status: "ok", extension: message.extension, fault: null as JsonValue | null }
      return { status: message.status as string, extension: {} as Readonly<{ [k: string]: JsonValue }>, fault: message.fault as unknown as JsonValue }
    }
    assert.fail("no tool_result on the trajectory")
  }
  const commitBlocks = async (...blocks: Block[]) => {
    await records.commit({ blocks, headChanges: [] })
  }
  const runPass = async (events: ModelEvent[]) => {
    scripted.push(events)
    const outcome = await step.run(main)
    assert.equal(outcome.kind, "settled")
  }
  const until = async (condition: () => Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 200; i += 1) {
      if (await condition()) return
      await sleepMs(2)
    }
    assert.fail("condition never held")
  }
  return { records, blobs, commits, computer, model, step, state, trajectory, lastResult, commitBlocks, runPass, until }
}

test("§13.1/§15.5 sys_spawn projects blob program bytes and settles the minted ProcessId", async () => {
  const r = await rig()
  const { bytes, descriptor } = blobProgram("#!/bin/sh\necho hi")
  await r.blobs.put(bytes)
  await r.commitBlocks(descriptor)
  await r.runPass([call(0, "sys_spawn", { value: descriptor.id, args: ["a", "b"] }), end])

  const result = await r.lastResult()
  assert.equal(result.status, "ok")
  const chain = await r.trajectory()
  const callBlock = chain.find((b) => b.type === MESSAGE_TYPE && decodeMessage(b.payload).role === "tool_call")
  assert.ok(callBlock !== undefined)
  const pid = processIdFor(main, callBlock.id)
  assert.equal(result.extension["process"], pid)
  // §11.8: the projection carries the descriptor's declared type with the bytes
  assert.deepEqual(r.computer.launches[0], { id: pid, program: { bytes, mediaType: "text/x-shellscript" }, args: ["a", "b"] })
})

test("§13.2 sys_spawn on a fenced message program runs the fence body", async () => {
  const r = await rig()
  const program = msg({
    role: "assistant",
    parts: [{ kind: "text", text: "plan\n```sh\n#!/bin/sh\necho fenced\n```\ndone" }],
  })
  await r.commitBlocks(program)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  assert.equal((await r.lastResult()).status, "ok")
  // §11.8: a message program carries no media type — the fence body alone
  assert.deepEqual(r.computer.launches[0]?.program, { bytes: utf8.encode("#!/bin/sh\necho fenced") })
})

test("§13.1 sys_spawn on a block neither domain projects settles its exact fault", async () => {
  const r = await rig()
  const stray = msg({ role: "tool_call", tool: "sys_load", input: {}, targets: {} })
  await r.commitBlocks(stray)
  await r.runPass([call(0, "sys_spawn", { value: stray.id }), end])
  const result = await r.lastResult()
  assert.equal(result.status, "fault")
  assert.ok(isJsonObject(result.fault))
  assert.equal(result.fault["code"], "program_invalid")
  assert.equal(r.computer.launches.length, 0) // never coerced, never rerouted
})

test("§11.9/§15.6 launched output lands as process records; sys_stdin writes the full materialized length", async () => {
  const r = await rig()
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat" }] })
  await r.commitBlocks(program)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  const pid = (await r.lastResult()).extension["process"] as string

  const fake = r.computer.processes[0]
  assert.ok(fake !== undefined)
  fake.emit({ kind: "stdout", bytes: utf8.encode("line-1\n") })
  await r.until(async () => (await r.state()).inputQueue.length === 1)
  const at = await r.records.snapshot()
  const landedId = (await r.state()).inputQueue[0]
  assert.ok(landedId !== undefined)
  const landed = at.block(landedId)
  assert.ok(landed !== undefined && landed.type === PROCESS_TYPE)

  const value = { say: "hello" }
  const jsonInput = msg({ role: "user", parts: [{ kind: "json", value }] })
  await r.commitBlocks(jsonInput)
  await r.runPass([call(0, "sys_stdin", { process: pid, value: jsonInput.id }), end])
  const result = await r.lastResult()
  assert.equal(result.status, "ok")
  assert.equal(result.extension["written"], CODEC.bytes(value).byteLength) // §15.1: the full materialized length
  assert.deepEqual(fake.written[0], CODEC.bytes(value))
})

test("§15.6 line: true is the declared frame terminator — the machine appends the newline a value lacks, never doubles one it has", async () => {
  // The live tape: a model failed to land a trailing \n inside its
  // value three times in one dialogue — the invisible byte a stochastic
  // emitter drops — and built theories about the machine stripping it.
  const r = await rig()
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat" }] })
  await r.commitBlocks(program)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  const pid = (await r.lastResult()).extension["process"] as string
  const fake = r.computer.processes[0]
  assert.ok(fake !== undefined)
  const bare = msg({ role: "user", parts: [{ kind: "text", text: '{"id":1}' }] })
  const framed = msg({ role: "user", parts: [{ kind: "text", text: '{"id":2}\n' }] })
  await r.commitBlocks(bare, framed)
  await r.runPass([call(0, "sys_stdin", { process: pid, value: bare.id, line: true }), end])
  assert.equal((await r.lastResult()).extension["written"], 9) // 8 chars + the appended terminator
  assert.equal(utf8Decode(fake.written.at(-1) as Uint8Array), '{"id":1}\n')
  await r.runPass([call(0, "sys_stdin", { process: pid, value: framed.id, line: true }), end])
  assert.equal((await r.lastResult()).extension["written"], 9) // already terminated — nothing doubled
  assert.equal(utf8Decode(fake.written.at(-1) as Uint8Array), '{"id":2}\n')
})

test("§15.6 an unknown process faults plainly — nothing crossed the boundary", async () => {
  const r = await rig()
  const ghost = processIdFor(main, msg({ role: "user", parts: [{ kind: "text", text: "x" }] }).id)
  const data = msg({ role: "user", parts: [{ kind: "text", text: "data" }] })
  await r.commitBlocks(data)
  await r.runPass([call(0, "sys_stdin", { process: ghost, value: data.id }), end])
  const result = await r.lastResult()
  assert.equal(result.status, "fault")
  assert.ok(isJsonObject(result.fault))
  assert.equal(result.fault["code"], "process_unknown")
})

test("§15.6 end: true rides the last write — stdin closes, the program finishes on its own, a later write faults", async () => {
  // The live zombie exactly: cat > bg.png received all 2.5 MB and hung
  // forever, because the end was a third, untaught act.
  const r = await rig()
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat > \"$1\"" }] })
  const data = msg({ role: "user", parts: [{ kind: "text", text: "the whole payload" }] })
  await r.commitBlocks(program, data)
  await r.runPass([call(0, "sys_spawn", { value: program.id, args: ["out.bin"] }), end])
  const pid = (await r.lastResult()).extension["process"] as string
  await r.runPass([call(0, "sys_stdin", { process: pid, value: data.id, end: true }), end])
  const written = await r.lastResult()
  assert.equal(written.status, "ok")
  assert.equal(written.extension["written"], "the whole payload".length)
  const fake = r.computer.processes[0]
  assert.ok(fake !== undefined && fake.closed) // EOF delivered — the program can finish
  // the pipe is closed by the declared end: a later write faults, never hangs
  await r.runPass([call(0, "sys_stdin", { process: pid, value: data.id }), end])
  const late = await r.lastResult()
  assert.equal(late.status, "fault")
  assert.ok(isJsonObject(late.fault))
  assert.equal(late.fault["code"], "stdin_closed")
  // §14.10: the refusal TEACHES — a live model closed a shared
  // terminal's keyboard with a stray end:true, read a bare {process}
  // back, and misreported the still-running app as dead.
  const detail = late.fault["detail"]
  assert.ok(isJsonObject(detail) && typeof detail["mend"] === "string")
  assert.match(detail["mend"] as string, /never reopens/)
  assert.match(detail["mend"] as string, /may still RUN/)
  assert.match(detail["mend"] as string, /fresh spawn/)
})

test("§15.6 bytes that may have crossed settle indeterminate, never partial success", async () => {
  const r = await rig()
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat" }] })
  const data = msg({ role: "user", parts: [{ kind: "text", text: "doomed" }] })
  await r.commitBlocks(program, data)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  const pid = (await r.lastResult()).extension["process"] as string
  const fake = r.computer.processes[0]
  assert.ok(fake !== undefined)
  fake.failWrites = true
  await r.runPass([call(0, "sys_stdin", { process: pid, value: data.id }), end])
  const result = await r.lastResult()
  assert.equal(result.status, "indeterminate")
  assert.ok(isJsonObject(result.fault))
  assert.equal(result.fault["code"], "stdin_uncertain")
})

test("§15.6/§6.7 sys_stop ENSURES not-running: a lived process already gone answers ok (a model cleaning up after a detached job lost the race to the job's own exit and was faulted for tidiness); an id the record never saw still refuses teachably", async () => {
  const r = await rig()
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat" }] })
  await r.commitBlocks(program)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  const pid = (await r.lastResult()).extension["process"] as string
  const fake = r.computer.processes[0]
  assert.ok(fake !== undefined)
  fake.emit({ kind: "exit", code: 0, signal: null }) // the job dies on its own
  await r.until(async () => r.commits.some((c) => c.blocks.some((b) => b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "exit")))
  await r.runPass([call(0, "sys_stop", { process: pid }), end])
  assert.equal((await r.lastResult()).status, "ok", "the record knows the call — the register's absence IS the ensured state")
  // A typo the record never saw keeps the §11.1 teaching refusal — a
  // false ok there would leave a humming server behind.
  await r.runPass([call(0, "sys_stop", { process: "proc:main:sha256:" + "e".repeat(64) }), end])
  assert.equal((await r.lastResult()).status, "fault")
})

test("§15.8 sys_stop settles ok only after the exit record and its delivery are durable", async () => {
  const r = await rig()
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat" }] })
  await r.commitBlocks(program)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  const pid = (await r.lastResult()).extension["process"] as string
  const fake = r.computer.processes[0]
  assert.ok(fake !== undefined)
  fake.onStop = () => fake.emit({ kind: "exit", code: 0, signal: null })

  await r.runPass([call(0, "sys_stop", { process: pid }), end])
  const result = await r.lastResult()
  assert.equal(result.status, "ok")
  assert.equal(result.extension["stopped"], pid)

  const exitCommit = r.commits.findIndex((c) =>
    c.blocks.some((b) => b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "exit"),
  )
  const resultCommit = r.commits.findIndex((c) =>
    c.blocks.some((b) => {
      if (b.type !== MESSAGE_TYPE) return false
      const message = decodeMessage(b.payload)
      return message.role === "tool_result" && message.status === "ok" && message.extension["stopped"] !== undefined
    }),
  )
  assert.ok(exitCommit !== -1 && resultCommit !== -1 && exitCommit < resultCommit)
})

test("§15.8 a lost terminal yields indeterminate — lost never proves termination", async () => {
  const r = await rig()
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat" }] })
  await r.commitBlocks(program)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  const pid = (await r.lastResult()).extension["process"] as string
  const fake = r.computer.processes[0]
  assert.ok(fake !== undefined)
  fake.onStop = () => fake.endStream()

  await r.runPass([call(0, "sys_stop", { process: pid }), end])
  const result = await r.lastResult()
  assert.equal(result.status, "indeterminate")
  assert.ok(isJsonObject(result.fault))
  assert.equal(result.fault["code"], "process_lost")
})

test("§10.9 a live process stands in the PROCESSES region and leaves with its exit", async () => {
  const r = await rig()
  const nudge = async (text: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text }] })
    const s = await r.state()
    await r.records.commit({ blocks: [block], headChanges: [new Head(s).enqueue([block.id])] })
  }
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/bin/sh\ncat" }] })
  await r.commitBlocks(program)
  await r.runPass([call(0, "sys_spawn", { value: program.id }), end])
  const pid = (await r.lastResult()).extension["process"] as string
  await nudge("still running?")
  await r.runPass([{ kind: "text", delta: "watching" }, end])
  const during = JSON.stringify(r.model.contexts.at(-1)?.system ?? [])
  assert.ok(during.includes("PROCESSES") && during.includes(`${pid} — LIVE`), "the live process is stated where the model looks")
  assert.ok(during.includes("#!/bin/sh cat"), "the program's face rides beside the id — instances tell apart by what they run")
  r.computer.processes[0]?.emit({ kind: "exit", code: 0, signal: null })
  await r.until(async () =>
    r.commits.some((c) => c.blocks.some((b) => b.type === PROCESS_TYPE && isJsonObject(b.payload) && b.payload["event"] === "exit")),
  )
  await nudge("and now?")
  await r.runPass([{ kind: "text", delta: "checked" }, end])
  const after = JSON.stringify(r.model.contexts.at(-1)?.system ?? [])
  assert.ok(!after.includes("PROCESSES"), "an ended process leaves the region")
})
