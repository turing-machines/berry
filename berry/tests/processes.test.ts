import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { MemoryBlobStore, MemoryTape } from "../adapters/memory-storage.ts"
import { Processor } from "../processor/processor.ts"
import { writeRegister } from "../processor/registers.ts"
import type { HandlerOutcome } from "../processor/handler.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Port } from "../world/port.ts"
import { scrubbedEnv } from "../world/computer.ts"
import { LineFramer, Processes, outstandingSessions, processSpawn, processStdin, processStop, respawnSessions } from "../world/processes.ts"
import { HostComputer } from "../adapters/host-computer.ts"

/**
 * Running processes, observed: the launch watch, the frames as inputs
 * wearing process provenance, the pipe, the stop whose truth is the exit
 * input — the atoms an MCP or ACP client is expressed over, with the
 * machine never learning those words.
 */

const utf8 = new TextEncoder()

const factOf = (outcome: HandlerOutcome): { readonly [key: string]: Json } => {
  const part = outcome.content[0]
  assert.ok(part !== undefined && part.kind === "json" && isJsonRecord(part.value), "the result leads with one json fact")
  return part.value
}

/** Bounded watch over the tape: poll until the predicate holds or the
 * deadline states — a test never hangs. */
const arrives = async (probe: () => boolean, what: string, deadlineMs = 5000): Promise<void> => {
  const started = Date.now()
  while (!probe()) {
    if (Date.now() - started > deadlineMs) throw new Error(`test deadline: ${what} never arrived`)
    await new Promise((wake) => setTimeout(wake, 20))
  }
}

const processInputs = (processor: Processor, tape: MemoryTape): readonly Block[] => {
  const out: Block[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block !== undefined && block.provenance === "process" && block.body.kind === "input") out.push(block)
  }
  return out
}

const writtenInputs = (processor: Processor, tape: MemoryTape): string =>
  JSON.stringify(processInputs(processor, tape).map((held) => held.body))

const fixture = (opts?: Readonly<{ watchMs?: number; inlineLimit?: number }>) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-processes-"))
  const tape = new MemoryTape()
  const processor = new Processor(tape, new ScriptedModel([]), TRAP_TABLE)
  const port = new Port(processor)
  const blobs = new MemoryBlobStore()
  const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []), graceMs: 300 })
  const processes = new Processes({ port, blobs, ...(opts?.inlineLimit === undefined ? {} : { inlineLimit: opts.inlineLimit }) })
  const spawn = processSpawn({ computer, blobs, processes: () => processes, watchMs: opts?.watchMs ?? 300 })
  const stdin = processStdin({ processes: () => processes })
  const stop = processStop({ processes: () => processes })
  const ctx = (args: Json, call: Hash) => ({ read: processor.read, scan: () => [], registers: processor.state().registers, args, call })
  const drop = (): void => {
    processes.suspendAll() // no test leaves a child holding the event loop
    rmSync(workspace, { recursive: true, force: true })
  }
  return { tape, processor, port, blobs, processes, spawn, stdin, stop, ctx, drop }
}

test("the line bridge: lines frame, neighbors coalesce, the tail waits, bytes stay total", () => {
  const bridge = new LineFramer()
  // three lines in one write are ONE frame — twelve commits for a
  // twelve-line crash is the pinned incident
  const frames = bridge.accept({ kind: "stdout", bytes: utf8.encode("a\nb\nc\ntail") })
  assert.equal(frames.length, 1)
  assert.deepEqual(frames[0]?.part, { kind: "text", text: "a\nb\nc" })
  // the unfinished tail waits in the buffer
  assert.deepEqual(bridge.accept({ kind: "stdout", bytes: utf8.encode("-end\n") })[0]?.part, { kind: "text", text: "tail-end" })
  // not-UTF-8 returns as bytes, never dropped or thrown
  const raw = bridge.accept({ kind: "stderr", bytes: new Uint8Array([0xff, 0x00, 0x0a]) })
  assert.equal(raw[0]?.part.kind, "bytes")
  // finish drains what remains and the buffer dies
  bridge.accept({ kind: "stdout", bytes: utf8.encode("last") })
  assert.deepEqual(bridge.finish()[0]?.part, { kind: "text", text: "last" })
  assert.deepEqual(bridge.finish(), [])
})

test("a running process: spawn states the id, stdin feeds it, its messages arrive as inputs, stop's truth is the exit", async () => {
  const { tape, processor, port, spawn, stdin, stop, ctx, processes, drop } = fixture()
  try {
    const call = port.put("spawn frame")
    const spawned = factOf(await spawn(ctx({ program: "cat" }, call)))
    assert.equal(spawned["process"], call as string)
    assert.equal(spawned["command"], "cat")
    assert.ok(processes.session(call) !== undefined)
    // the pipe: cat echoes the line back as an input wearing process
    // provenance. The tool call writes a LINE — the missing terminator is
    // appended (a live model sent initialize three times without one and
    // a line-delimited server sat silent on a full buffer)
    const wrote = factOf(await stdin(ctx({ process: call as string, input: "ping" }, call)))
    assert.equal(wrote["written"], 5)
    await arrives(() => writtenInputs(processor, tape).includes("ping"), "the echo input")
    const echo = processInputs(processor, tape)[0]
    assert.ok(echo !== undefined)
    assert.match(JSON.stringify(echo.body), new RegExp(call.slice(7, 20))) // the frame carries its process id
    // stop: the ack is the ask; the exit input is the truth
    const stopping = factOf(await stop(ctx({ process: call as string }, call)))
    assert.equal(stopping["stopping"], call as string)
    await arrives(() => writtenInputs(processor, tape).includes("SIGTERM"), "the exit input")
    assert.equal(processes.session(call), undefined)
  } finally {
    drop()
  }
})

test("alive is a fact: a program that dies within the watch has its whole story in the result, nothing stands", async () => {
  const { tape, processor, port, spawn, ctx, processes, drop } = fixture()
  try {
    const call = port.put("doa frame")
    const fact = factOf(await spawn(ctx({ program: "echo doa; exit 3" }, call)))
    assert.deepEqual(fact["exit"], { code: 3, signal: null })
    // the one telling: a death inside the watch reads exactly as run reads
    assert.equal(fact["stdout"], "doa\n")
    assert.equal(fact["process"], undefined) // nothing stands
    assert.equal(processes.session(call), undefined)
    assert.equal(processInputs(processor, tape).length, 0) // and the tape carries no orphan frames
  } finally {
    drop()
  }
})

test("the watch's early words flush behind the result — tape order is the story's order", async () => {
  // through the machine: trap → pair → the buffered frame, in that order
  const workspace = mkdtempSync(join(tmpdir(), "berry-processes-"))
  const tape = new MemoryTape()
  const blobs = new MemoryBlobStore()
  const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []), graceMs: 300 })
  const model = new ScriptedModel([trap("spawn", { program: "echo early && sleep 10" })])
  let processes!: Processes
  const table = {
    ...TRAP_TABLE,
    spawn: processSpawn({ computer, blobs, processes: () => processes, watchMs: 300 }),
  }
  const processor = new Processor(tape, model, table)
  const port = new Port(processor)
  processes = new Processes({ port, blobs })
  try {
    port.deliver("go")
    await processor.drain()
    await arrives(() => writtenInputs(processor, tape).includes("early"), "the buffered frame")
    const kinds: string[] = []
    for (const hash of tape.scan()) {
      const block = processor.read(hash)
      if (block?.body.kind === "result") kinds.push("result")
      if (block?.body.kind === "input" && block.provenance === "process") kinds.push("frame")
    }
    assert.deepEqual(kinds, ["result", "frame"]) // the result names the process before its messages arrive
  } finally {
    processes.suspendAll()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a closed pipe is a program's own end: stdin end lets cat finish with exit 0", async () => {
  const { tape, processor, port, spawn, stdin, ctx, drop } = fixture()
  try {
    const call = port.put("end frame")
    factOf(await spawn(ctx({ program: "cat", input: "one\n" }, call)))
    const closed = factOf(await stdin(ctx({ process: call as string, end: true }, call)))
    assert.equal(closed["closed"], true)
    await arrives(() => writtenInputs(processor, tape).includes('"code":0'), "the natural exit")
  } finally {
    drop()
  }
})

test("a large frame rides the blob store — the descriptor draft leads the input that references it", async () => {
  const { port, blobs, spawn, ctx, drop } = fixture({ inlineLimit: 8 })
  try {
    const call = port.put("wide frame")
    const outcome = await spawn(ctx({ program: "printf 'aaaaaaaaaaaaaaaa\\n' && sleep 10" }, call))
    assert.equal(factOf(outcome)["process"], call as string)
    // the watch's frame rides the result's appends: descriptor first, then
    // the input wearing process provenance that references it
    const appends = outcome.appends ?? []
    const descriptor = appends[0]
    const input = appends[1]
    assert.ok(descriptor !== undefined && descriptor.body.kind === "bytes")
    assert.equal(new TextDecoder().decode(blobs.read(descriptor.body.blob)), "aaaaaaaaaaaaaaaa")
    assert.ok(input !== undefined && input.body.kind === "input" && input.provenance === "process")
    assert.ok(input.body.content.some((part) => part.kind === "block"))
  } finally {
    drop()
  }
})

test("stdin is bounded: a full pipe under a deaf program meets the clock, never a wedged step", async () => {
  const { port, processes, spawn, ctx, drop } = fixture()
  const deaf = processStdin({ processes: () => processes, budgetMs: 300 })
  try {
    const call = port.put("deaf frame")
    factOf(await spawn(ctx({ program: "sleep 10" }, call)))
    // 256 KiB into a pipe nobody reads: the write callback never fires —
    // the tool call's own wall clock is the way out
    const fed = factOf(await deaf(ctx({ process: call as string, input: "x".repeat(256 * 1024) }, call)))
    assert.equal(fed["fault"], "stdin_refused")
  } finally {
    drop()
  }
})

test("a tool call at a dead or unknown id states, never guesses", async () => {
  const { port, stdin, stop, ctx, drop } = fixture()
  try {
    const ghost = port.put("never spawned")
    const fed = factOf(await stdin(ctx({ process: ghost as string, input: "x" }, ghost)))
    assert.equal(fed["fault"], "stdin_refused")
    const stopped = factOf(await stop(ctx({ process: ghost as string }, ghost)))
    assert.equal(stopped["fault"], "process_unknown")
  } finally {
    drop()
  }
})

/** One powered boot: the model spawns `cat` through the machine, so a
 * REAL pair commits on the chain — the derivation reads the tape, never a
 * handler's return value. */
const bootWithSpawn = async (tape: MemoryTape, blobs: MemoryBlobStore, computer: HostComputer) => {
  let processes: Processes
  const table = { ...TRAP_TABLE, spawn: processSpawn({ computer, blobs, processes: () => processes!, watchMs: 300 }) }
  const processor = new Processor(tape, new ScriptedModel([trap("spawn", { program: "cat" }), say("standing")]), table)
  const port = new Port(processor)
  processes = new Processes({ port, blobs })
  port.deliver("go")
  await processor.drain()
  let spawned: Hash | undefined
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "result") continue
    const record = block.body.content.find((part) => part.kind === "json")
    if (record?.kind === "json" && isJsonRecord(record.value) && typeof record.value["process"] === "string") {
      spawned = record.value["process"] as Hash
    }
  }
  assert.ok(spawned !== undefined, "the spawn pair states the id")
  return { processor, port, processes, spawned }
}

test("power-on respawns the running session — the death is recorded and a new incarnation launches under its own id", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-respawn-"))
  const tape = new MemoryTape()
  const blobs = new MemoryBlobStore()
  const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []), graceMs: 300 })
  const boot1 = await bootWithSpawn(tape, blobs, computer)
  let processes: Processes | undefined
  try {
    assert.ok(boot1.processes.session(boot1.spawned) !== undefined)
    // power-off: the group ends with NO exit recorded — the tape still
    // believes the program stands
    boot1.processes.suspendAll()
    // boot 2: fresh processor (registers die with the power), fresh manager
    const processor = new Processor(tape, new ScriptedModel([]), TRAP_TABLE)
    const port = new Port(processor)
    processes = new Processes({ port, blobs })
    const outstanding = outstandingSessions(tape, processor.read)
    assert.equal(outstanding.length, 1)
    assert.equal(outstanding[0]?.origin, boot1.spawned)
    const respawned = await respawnSessions({
      tape,
      read: processor.read,
      registers: () => processor.state().registers,
      chain: () => processor.state().chain,
      bind: (name, block) => writeRegister(processor.state().registers, { name, block }),
      port,
      blobs,
      computer,
      processes: () => processes!,
      watchMs: 300,
    })
    assert.equal(respawned, 1)
    // the power death and the respawn stand as records, in one vocabulary
    const written = writtenInputs(processor, tape)
    assert.match(written, /did not survive/)
    assert.match(written, /"respawn"/)
    // the origin still stands — as its NEW incarnation, alive in the manager
    const after = outstandingSessions(tape, processor.read)
    assert.equal(after.length, 1)
    assert.equal(after[0]?.origin, boot1.spawned)
    assert.notEqual(after[0]?.incarnation, boot1.spawned)
    assert.ok(processes!.session(after[0]?.incarnation as Hash) !== undefined)
    // the current fact lives in the registers, never only in prose: the
    // respawned session binds under a name the tool calls resolve
    const bound = [...processor.state().registers.bindings.entries()].find(([, block]) => block === after[0]?.incarnation)
    assert.ok(bound !== undefined, "the respawn bound a register to the new incarnation")
    assert.match(bound[0], /^cat-[0-9a-f]{6}$/)
  } finally {
    processes?.suspendAll() // the respawned child must not outlive a FAILED test either
    boot1.processes.suspendAll()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("a recorded exit settles the session — a terminated program is not respawned", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-respawn-exit-"))
  const tape = new MemoryTape()
  const blobs = new MemoryBlobStore()
  const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []), graceMs: 300 })
  const boot1 = await bootWithSpawn(tape, blobs, computer)
  try {
    // an orderly stop: TERM goes out and the exit input — the one truth
    // of termination — commits on the tape before the power goes
    assert.ok(boot1.processes.stop(boot1.spawned))
    await arrives(() => writtenInputs(boot1.processor, tape).includes('"exit"'), "the exit input")
    assert.equal(outstandingSessions(tape, boot1.processor.read).length, 0)
  } finally {
    boot1.processes.suspendAll()
    rmSync(workspace, { recursive: true, force: true })
  }
})
