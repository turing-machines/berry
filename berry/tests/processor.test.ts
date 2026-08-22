import { test } from "node:test"
import assert from "node:assert/strict"
import type { Hash } from "../tape/hash.ts"
import type { Call, Completion, Content } from "../tape/block.ts"
import { callsOf, draftOf, idOf } from "../tape/block.ts"
import type { Tape } from "../tape/tape.ts"
import { openTape } from "../tape/tape.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import type { ToolDefinition } from "../processor/tools.ts"
import type { RefStore } from "../processor/ref.ts"
import { handleOf } from "../processor/handles.ts"
import { namesOf } from "../processor/registers.ts"
import { ProcessorException } from "../processor/exceptions.ts"
import { LIMITS } from "../processor/limits.ts"
import { createProcessor } from "../processor/processor.ts"

/**
 * The processor's invariants (P§9), witnessed: the window is a deterministic
 * projection of the registers' closure (I5–I6); a record's parents lie in
 * the visible set (I7); the head write commits the step (I8); replay
 * recomputes every window without the oracle (I9); snapshot = name,
 * restore reads it (I10); one accepted sample per step (I11); an
 * unrecognized output is a trap, never a crash (I12, I23); the base is a
 * second name register and old content is reached only by handle (I14,
 * I15); a terminal record ends the run (I16); the ref survives a restart
 * (I17); equal logs, equal records (I18); extra blocks never change a run
 * (I21); the closed call is the processor's own mechanism.
 */

/** A deterministic oracle — a finite table from the window to an output —
 * that also keeps the windows it was shown, for the replay witness. */
const scripted = (table: (context: Context, turn: number) => Completion): Model & { seen: Context[]; calls: number } => {
  const model = {
    seen: [] as Context[],
    calls: 0,
    async complete(context: Context): Promise<Completion> {
      model.calls += 1
      model.seen.push(context)
      return table(context, model.calls)
    },
  }
  return model
}

const memoryRef = (): RefStore & { value: Hash | undefined } => {
  const ref = { value: undefined as Hash | undefined, read: () => ref.value, write: (hash: Hash) => void (ref.value = hash) }
  return ref
}

const TOOLS: readonly ToolDefinition[] = [
  { name: "load", description: "expand a visible handle into the next window", parameters: { type: "object", properties: { handle: { type: "string" } } } },
  { name: "set_base", description: "move the window's base to a visible handle", parameters: { type: "object", properties: { handle: { type: "string" } } } },
  { name: "call", description: "a closed call: run a child computation with its own system text and return its result", parameters: { type: "object", properties: { system: { type: "string" } } } },
  { name: "echo", description: "a world tool: answers its argument", parameters: { type: "object", properties: { text: { type: "string" } } } },
]

const say = (text: string): Completion => ({ stop: "halt", content: [{ kind: "text", text }] })
const use = (text: string, ...calls: readonly { tool: string; args: Record<string, unknown> }[]): Completion =>
  calls.length === 1 ? { stop: "halt", content: [{ kind: "text", text }], call: { tool: calls[0]!.tool, args: calls[0]!.args as never } } : { stop: "halt", content: [{ kind: "text", text }], calls: calls.map((c) => ({ tool: c.tool, args: c.args as never })) }
/** the adapter could not complete the turn: the wire cut it at the output bound */
const cut = (text: string): Completion => ({ stop: "trap", content: [{ kind: "json", value: { fault: "max_tokens" } }, { kind: "text", text }] })

const echo = async (call: Call): Promise<Content> => [{ kind: "text", text: `echo: ${String((call.args as { text?: string }).text ?? "")}` }]

const rig = (table: (context: Context, turn: number) => Completion, tape: Tape = openTape(new MemoryMedium(), new MemoryBlobStore())) => {
  const model = scripted(table)
  const ref = memoryRef()
  const processor = createProcessor({ tape, ref, model, tools: TOOLS })
  return { tape, model, ref, processor }
}

const lastUser = (context: Context): string =>
  [...context.messages].reverse().find((m) => m.role === "tool" || m.role === "user")?.blocks.map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? b.content : "")).join("") ?? ""

test("I5/I6 — compile is a deterministic projection of the registers' closure: system = the tag block's text, messages = base..head, handles ⊆ closure, names(R) visible, size ≤ W", async () => {
  const { processor, tape } = rig((_, turn) => (turn === 1 ? use("working", { tool: "echo", args: { text: "one" } }) : say("done")))
  const genesis = processor.genesis("you are a test machine")
  const end = await processor.run(genesis, { serve: echo, budget: 5 })
  const context = processor.compile(end)
  assert.equal(context.system, "you are a test machine")
  assert.deepEqual(context.messages.map((m) => m.role), ["assistant", "tool", "assistant"])
  assert.ok(context.size <= LIMITS.contextWindow)
  for (const name of namesOf(end)) assert.equal(context.handles.get(handleOf(name)), name)
  for (const hash of context.handles.values()) assert.ok(tape.has(hash))
  // deterministic: the same registers compile to the same window, byte for byte
  assert.deepEqual(processor.compile(end), context)
})

test("I7/I8 — the step's record: parents[0] = the previous head, the other parents are the designated blocks, the tag, the base (the frame under a call); the head write commits the step; registers between steps hold names only", async () => {
  const { processor, tape } = rig((_, turn) => (turn === 1 ? say("first") : say("second")))
  const genesis = processor.genesis("sys")
  const one = await processor.step(genesis)
  const record = tape.read(one.record)
  assert.ok(record && record.body.kind === "output")
  assert.equal(record.parents[0], genesis.head)
  assert.deepEqual(new Set(record.parents), new Set([genesis.head, genesis.tag])) // base = tag = genesis here: one name
  assert.equal(one.registers.head, one.record)
  assert.equal(one.registers.base, genesis.base)
  assert.equal(one.registers.tag, genesis.tag)
  for (const value of Object.values(one.registers)) assert.ok(value === undefined || typeof value === "string")
})

test("I9 — replay: every window the oracle saw is recomputed from the log without the oracle; two runs with equal logs are indistinguishable", async () => {
  const table = (_: Context, turn: number): Completion => (turn === 1 ? use("ask", { tool: "echo", args: { text: "x" } }) : turn === 2 ? use("again", { tool: "echo", args: { text: "y" } }) : say("bye"))
  const { processor, model } = rig(table)
  const end = await processor.run(processor.genesis("sys"), { serve: echo, budget: 10 })
  const replayed = processor.replay(end.head)
  assert.equal(replayed.length, model.seen.length)
  replayed.forEach((r, i) => assert.deepEqual(r.context.messages, model.seen[i]!.messages))
  assert.equal(model.calls, 3) // and replay made no further call
})

test("I10/I17 — snapshot = the head's name; restore reads the registers from it; the ref survives a restart (a new processor over the same tape restores the same registers)", async () => {
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const { processor, ref } = rig((_, turn) => (turn === 1 ? use("go", { tool: "echo", args: { text: "a" } }) : say("end")), tape)
  const end = await processor.run(processor.genesis("sys"), { serve: echo, budget: 5 })
  assert.equal(ref.value, processor.snapshot(end))
  assert.deepEqual(processor.restore(processor.snapshot(end)), end)
  const again = createProcessor({ tape, ref, model: scripted(() => say("never")), tools: TOOLS })
  assert.deepEqual(again.restore(ref.value as Hash), end)
})

test("I11/I12/I23 — exactly one accepted sample per step; an unrecognized output (unknown tool, invisible handle, cut output) is recorded as a trap and answered by a trap-record the executor sees as an error; the run goes on", async () => {
  const outputs: Completion[] = [
    use("bad tool", { tool: "nope", args: {} }),
    use("bad handle", { tool: "load", args: { handle: "#000000000000" } }),
    cut("cut"),
    say("recovered"),
  ]
  const { processor, model, tape } = rig((_, turn) => outputs[turn - 1] as Completion)
  const end = await processor.run(processor.genesis("sys"), { serve: echo, budget: 10 })
  assert.equal(model.calls, 4)
  const classes = model.seen.slice(1).map((c) => c.messages.at(-1)?.blocks[0])
  assert.ok(classes.every((b) => b?.type === "tool_result" && b.is_error === true))
  assert.match((classes[0] as { content: string }).content, /unknown_tool/)
  assert.match((classes[1] as { content: string }).content, /invisible_reference/)
  assert.match((classes[2] as { content: string }).content, /output_overflow/)
  const head = tape.read(end.head)
  assert.ok(head?.body.kind === "output" && head.body.completion.stop === "halt")
  // the raw unparseable outputs stand in the log with stop: "trap"
  const traps = processor.replay(end.head).map((r) => tape.read(r.record)).filter((b) => b?.body.kind === "output" && b.body.completion.stop === "trap")
  assert.equal(traps.length, 3)
})

const handleIn = (text: string): string | undefined => /\[(#[0-9a-f]{12,64})\]/.exec(text)?.[1]

test("I14/I15/I19 — old content is reached only by a visible handle (load expands it into the next window); the base is a second name register: once it moves past a record, that record's references are invisible and a load of them is refused", async () => {
  const store = async (): Promise<Content> => [{ kind: "block", block: secret }]
  let secret: Hash = "" as Hash
  const serve = async (call: Call): Promise<Content> => (call.tool === "store" ? store() : echo(call))
  const tools: readonly ToolDefinition[] = [...TOOLS, { name: "store", description: "the world stores a secret block and answers with its handle", parameters: { type: "object" } }]
  const refOf = (context: Context): string | undefined => {
    // the stored block stands in the window as its handle line inside the tool result
    const result = context.messages.find((m) => m.role === "tool")
    const text = result?.blocks[0]?.type === "tool_result" ? result.blocks[0].content : ""
    return /(#[0-9a-f]{12,64}) data/.exec(text)?.[1]
  }
  // scene A: the handle is visible — load expands the block and the executor reads the secret
  const a = (context: Context, turn: number): Completion =>
    turn === 1 ? use("store it", { tool: "store", args: {} }) : turn === 2 ? use("load it", { tool: "load", args: { handle: refOf(context) ?? "#000000000000" } }) : say(lastUser(context).includes("secret-42") ? "found" : "lost")
  const tapeA = openTape(new MemoryMedium(), new MemoryBlobStore())
  secret = tapeA.append(draftOf({ kind: "data", content: [{ kind: "text", text: "secret-42" }] }, "world"))
  const modelA = scripted(a)
  const procA = createProcessor({ tape: tapeA, ref: memoryRef(), model: modelA, tools })
  const endA = await procA.run(procA.genesis("sys"), { serve, budget: 10 })
  assert.match((tapeA.read(endA.head)!.body as { completion: { content: Content } }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /found/)
  // scene B: the base moves past the result that showed the handle — the reference leaves the window, and the load is invisible_reference
  const b = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("store it", { tool: "store", args: {} })
    if (turn === 2) {
      const result = context.messages.find((m) => m.role === "tool")
      const own = result?.blocks[0]?.type === "tool_result" ? handleIn(result.blocks[0].content) : undefined
      return use("move past it", { tool: "set_base", args: { handle: own ?? "#000000000000" } })
    }
    if (turn === 3) return use("try to load", { tool: "load", args: { handle: remembered ?? "#000000000000" } })
    return say(lastUser(context).includes("invisible_reference") ? "lost" : "found")
  }
  let remembered: string | undefined
  const tapeB = openTape(new MemoryMedium(), new MemoryBlobStore())
  secret = tapeB.append(draftOf({ kind: "data", content: [{ kind: "text", text: "secret-42" }] }, "world"))
  const modelB = scripted((context, turn) => {
    if (turn === 2) remembered = refOf(context)
    return b(context, turn)
  })
  const procB = createProcessor({ tape: tapeB, ref: memoryRef(), model: modelB, tools })
  const genesisB = procB.genesis("sys")
  const endB = await procB.run(genesisB, { serve, budget: 10 })
  assert.ok(remembered) // the handle WAS visible before the base moved
  assert.notEqual(endB.base, genesisB.base) // the base moved (the second name register)
  assert.notEqual(endB.head, endB.base) // and records kept growing at the head
  assert.match((tapeB.read(endB.head)!.body as { completion: { content: Content } }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /lost/)
  assert.ok(!procB.compile(endB).handles.has(remembered as string)) // outside the window: not in the table
})

test("I16 — a terminal record ends the run: stepping a halted head is refused (halted), never asked of the oracle", async () => {
  const { processor, model } = rig(() => say("the end"))
  const end = await processor.run(processor.genesis("sys"), { serve: echo, budget: 3 })
  await assert.rejects(() => processor.step(end), (error: unknown) => error instanceof ProcessorException && error.code === "halted")
  assert.equal(model.calls, 1)
})

test("I18/I21 — equal logs, equal records: two runs from one genesis with one deterministic oracle append the very same records (hash-consing); unrelated blocks on the tape change nothing", async () => {
  const table = (_: Context, turn: number): Completion => (turn === 1 ? use("q", { tool: "echo", args: { text: "z" } }) : say("fin"))
  const a = rig(table)
  const b = rig(table)
  b.tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "unrelated noise" }] }, "world"))
  const endA = await a.processor.run(a.processor.genesis("same"), { serve: echo, budget: 5 })
  const endB = await b.processor.run(b.processor.genesis("same"), { serve: echo, budget: 5 })
  assert.equal(endA.head, endB.head)
  assert.deepEqual(endA, endB)
})

test("the closed call is the processor's mechanism: the call record is the child's head, base and frame under the caller's own tag (a subroutine, not a process); the child's end_turn writes the resume record on the caller's chain with the value as a link and restores the caller's registers", async () => {
  const table = (context: Context, turn: number): Completion => {
    if (context.system === "child") return say("child says hi")
    return turn === 1 ? use("delegating", { tool: "call", args: { system: "child" } }) : say(`parent got: ${lastUser(context)}`)
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis("parent")
  const end = await processor.run(genesis, { serve: echo, budget: 10 })
  // windows seen: parent (turn 1), child (its own system), parent again with the resume
  assert.deepEqual(model.seen.map((c) => c.system), ["parent", "child", "parent"])
  const last = tape.read(end.head)
  assert.ok(last?.body.kind === "output" && last.body.tag === genesis.tag && last.body.frame === undefined)
  // the child's record wears the call record as tag and frame
  const childRecord = model.seen[1]
  assert.ok(childRecord)
  const resume = tape.read(last.parents[0] as Hash)
  assert.ok(resume?.body.kind === "result") // the resume record precedes the parent's last output
  assert.match(lastUser(model.seen[2] as Context), /child says hi/)
  // the child's terminal record: the caller's tag (one computation), the call record as its frame
  const callRecord = resume.body.kind === "result" ? tape.read(resume.body.call) : undefined
  assert.ok(callRecord?.body.kind === "output")
  if (callRecord.body.kind === "output") assert.equal(callsOf(callRecord.body.completion).length, 1)
  const childTerminal = resume.parents.find((p) => p !== callRecord.id && tape.read(p)?.body.kind === "output") as Hash
  const childBody = tape.read(childTerminal)!.body as { tag: Hash; frame?: Hash }
  assert.equal(childBody.tag, genesis.tag) // CALL keeps the tag — no new process
  assert.equal(childBody.frame, callRecord.id) // the frame tells the callee's records apart
  assert.equal(last.body.frame, undefined) // and the caller is back at the top
  assert.equal(idOf({ parents: resume.parents, body: resume.body, provenance: resume.provenance }), resume.id)
})
