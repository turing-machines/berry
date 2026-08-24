import { test } from "node:test"
import assert from "node:assert/strict"
import type { Hash } from "../tape/hash.ts"
import type { Completion, Content } from "../tape/block.ts"
import type { Draft } from "../tape/block.ts"
import { callsOf, draftOf, idOf } from "../tape/block.ts"
import { bundleOf } from "../tape/bundle.ts"
import { reach } from "../tape/closure.ts"
import { treeOf } from "../tape/tree.ts"
import { importBundle } from "../world/bundle.ts"
import type { Tape } from "../tape/tape.ts"
import { openTape } from "../tape/tape.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import { descriptorOf } from "../tape/blob-store.ts"
import type { Context, MessageBlock } from "../processor/compile.ts"
import { compile } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import type { Handler, Handlers, ToolDefinition } from "../processor/tools.ts"
import type { RefStore } from "../processor/ref.ts"
import { addressOf, addressTokensOf, collapse } from "../processor/address.ts"
import { namesOf } from "../processor/registers.ts"
import { ProcessorException } from "../processor/exceptions.ts"
import { LIMITS } from "../processor/limits.ts"
import { addressesOf } from "../processor/address.ts"
import { createProcessor } from "../processor/processor.ts"

/**
 * The processor's invariants (P§9), witnessed: the window is a deterministic
 * projection of the registers' closure (I5–I6); a record's parents lie in
 * the visible set (I7); the head write commits the step (I8); replay
 * recomputes every window without the oracle (I9); snapshot = name,
 * restore reads it (I10); one accepted sample per step (I11); an
 * unrecognized output is a trap, never a crash (I12, I23); the base is a
 * second name register and old content is reached only by address (I14,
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
  { name: "echo", description: "a world tool: answers its argument", parameters: { type: "object", properties: { text: { type: "string" } } } },
]

/** the first block's content: a system text alone */
const sys = (text: string): Content => [{ kind: "text", text }]
const say = (text: string): Completion => ({ stop: "halt", content: [{ kind: "text", text }] })
const use = (text: string, ...calls: readonly { tool: string; args: Record<string, unknown> }[]): Completion =>
  calls.length === 1 ? { stop: "halt", content: [{ kind: "text", text }], call: { tool: calls[0]!.tool, args: calls[0]!.args as never } } : { stop: "halt", content: [{ kind: "text", text }], calls: calls.map((c) => ({ tool: c.tool, args: c.args as never })) }
/** the adapter could not complete the turn: the wire cut it at the output bound */
const cut = (text: string): Completion => ({ stop: "trap", content: [{ kind: "json", value: { fault: "max_tokens" } }, { kind: "text", text }] })

const echo: Handler = ({ args }) => ({ content: [{ kind: "text", text: `echo: ${String((args as { text?: string }).text ?? "")}` }] })

const rig = (table: (context: Context, turn: number) => Completion, tape: Tape = openTape(new MemoryMedium(), new MemoryBlobStore())) => {
  const model = scripted(table)
  const ref = memoryRef()
  const processor = createProcessor({ tape, ref, model, tools: TOOLS })
  return { tape, model, ref, processor }
}

/** a closure's byte form from drafts alone (no leaves): the stream the import law reads */
const encodeDrafts = (drafts: readonly Draft[]): AsyncIterable<Uint8Array> => bundleOf(drafts)

const lastUser = (context: Context): string =>
  [...context.messages].reverse().find((m) => m.role === "tool" || m.role === "user")?.blocks.map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? b.content : "")).join("") ?? ""

test("I5/I6 — compile is a deterministic projection of the registers' closure: system = the tag block's text, messages = base..head, addresses ⊆ closure, names(R) visible, size ≤ W", async () => {
  const { processor, tape } = rig((_, turn) => (turn === 1 ? use("working", { tool: "echo", args: { text: "one" } }) : say("done")))
  const genesis = processor.genesis(sys("you are a test machine"))
  const end = await processor.run(genesis, { handlers: { echo }, budget: 5 })
  const context = processor.compile(end)
  // the declaration, then the roles the genesis says — `tools`, the declarations record (the device table in memory) — as addresses
  assert.match(context.system, /^you are a test machine \{"tools":"#[0-9a-f]{12}"\} \[#[0-9a-f]{12} data \d+ch\]$/)
  assert.deepEqual(context.tools.map((t) => t.name), ["load", "store", "set_base", "call", "echo"]) // read off the tape, not the composition
  assert.deepEqual(context.messages.map((m) => m.role), ["assistant", "tool", "assistant"])
  assert.ok(context.size <= LIMITS.contextWindow)
  for (const name of namesOf(end)) assert.equal(context.addresses.get(addressOf(name)), name)
  for (const hash of context.addresses.values()) assert.ok(tape.has(hash))
  for (const address of addressTokensOf(context.system + JSON.stringify(context.tools) + JSON.stringify(context.messages))) assert.ok(context.addresses.has(address), `${address} has operand syntax without a typed edge`)
  // deterministic: the same registers compile to the same window, byte for byte
  assert.deepEqual(processor.compile(end), context)
})

test("I7/I8 — the step's record: parents[0] = the previous head, the other parents are the designated blocks, the tag, the base (the frame under a call); the head write commits the step; registers between steps hold names only", async () => {
  const { processor, tape } = rig((_, turn) => (turn === 1 ? say("first") : say("second")))
  const genesis = processor.genesis(sys("sys"))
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
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: { echo }, budget: 10 })
  const replayed = processor.replay(end.head)
  assert.equal(replayed.length, model.seen.length)
  replayed.forEach((r, i) => assert.deepEqual(r.context.messages, model.seen[i]!.messages))
  assert.equal(model.calls, 3) // and replay made no further call
  // THE DECLARATIONS ARE DATA OF THE LOG: a processor composed over the same tape with NO tools at all replays the very same
  // windows — tools included — because the step's list is read off the record the genesis names, never off the composition
  const other = createProcessor({ tape: processor.deps.tape, ref: memoryRef(), model: scripted(table), tools: [] })
  other.replay(end.head).forEach((r, i) => {
    assert.deepEqual(r.context.tools, model.seen[i]!.tools)
    assert.equal(r.context.system, model.seen[i]!.system)
  })
})

test("I10/I17 — snapshot = the head's name; restore reads the registers from it; the ref survives a restart (a new processor over the same tape restores the same registers)", async () => {
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const { processor, ref } = rig((_, turn) => (turn === 1 ? use("go", { tool: "echo", args: { text: "a" } }) : say("end")), tape)
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: { echo }, budget: 5 })
  assert.equal(ref.value, processor.snapshot(end))
  assert.deepEqual(processor.restore(processor.snapshot(end)), end)
  const again = createProcessor({ tape, ref, model: scripted(() => say("never")), tools: TOOLS })
  assert.deepEqual(again.restore(ref.value as Hash), end)
  // I10 structurally: on a run with moves and a closed call, every record of the lineage restores to the registers the
  // step compiled under — the registers are nodes (the output carries base/frame/tag), restore reads one record and the
  // results after it; replay's registers agree, window by window
  let declaration: string | undefined
  const rich = rig((context, turn) => {
    if (context.system === "declaration") return say("child done")
    if (turn === 1) return use("keep", { tool: "store", args: { text: "declaration" } })
    if (turn === 2) {
      declaration = addressIn(toolText(context))
      return use(`move, keeping ${declaration}`, { tool: "set_base", args: { address: declaration ?? "#000000000000" } })
    }
    if (turn === 3) return use("", { tool: "call", args: { system: declaration ?? "#000000000000", base: "head", input: "go" } })
    return say("parent done")
  })
  const endRich = await rich.processor.run(rich.processor.genesis(sys("top")), { handlers: {}, budget: 10 })
  assert.ok(rich.model.seen.some((c) => c.system === "declaration")) // the call ran: a child under the stored declaration stands in the lineage
  for (const r of rich.processor.replay(endRich.head)) {
    const block = rich.tape.read(r.record)!
    assert.ok(block.body.kind === "output")
    const before = { head: block.parents[0] as Hash, base: block.body.base, tag: block.body.tag, frame: block.body.frame }
    assert.deepEqual(rich.processor.restore(before.head), before) // restore(snapshot(c)) = c, at every step of the lineage
    assert.deepEqual(rich.processor.snapshot(before), before.head)
  }
})

test("I11/I12/I23 — exactly one accepted sample per step; an unrecognized output (unknown tool, invisible address as an operand or written inside a note, cut output) is recorded as a trap and answered by a trap-record the executor sees as an error; the run goes on", async () => {
  const outputs: Completion[] = [
    use("bad tool", { tool: "nope", args: {} }),
    use("bad address", { tool: "load", args: { from: "#000000000000" } }),
    use("a note with an invented name", { tool: "store", args: { text: "queue:\nitem-01 #000000000001" } }),
    use("the refused address again", { tool: "load", args: { from: "#000000000000" } }), // the window shows it now (the trap quoted it) — a dereference of a non-name is refused all the same
    cut("cut"),
    say("recovered"),
  ]
  const { processor, model, tape } = rig((_, turn) => outputs[turn - 1] as Completion)
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: { echo }, budget: 10 })
  assert.equal(model.calls, 6)
  const classes = model.seen.slice(1).map((c) => c.messages.at(-1)?.blocks[0])
  assert.ok(classes.every((b) => b?.type === "tool_result" && b.is_error === true))
  assert.match((classes[0] as { content: string }).content, /unknown_tool/)
  assert.match((classes[1] as { content: string }).content, /address_not_found: address-like\(000000000000\) stands nowhere in your window — a guess/) // the raw trap keeps the guess; VIEW removes operand syntax from the diagnostic
  assert.match((classes[2] as { content: string }).content, /address_not_found: address-like\(000000000001\) stands nowhere in your window — a guess/) // the note was never stored: no record with an invented name
  assert.match((classes[3] as { content: string }).content, /address_not_found: address-like\(000000000000\) stands nowhere in your window — a guess/) // quoting a guess never promotes it into the address table
  assert.match((classes[4] as { content: string }).content, /output_overflow/)
  const head = tape.read(end.head)
  assert.ok(head?.body.kind === "output" && head.body.completion.stop === "halt")
  // the raw unparseable outputs stand in the log with stop: "trap" — the turn AS SPOKEN, its calls included: the operator
  // reads what was asked, and the executor's next window shows its own call (a tool_use) beside the refusal that answers it
  const traps = processor.replay(end.head).map((r) => tape.read(r.record)).filter((b) => b?.body.kind === "output" && b.body.completion.stop === "trap")
  assert.equal(traps.length, 5)
  assert.deepEqual(traps.map((b) => (b?.body.kind === "output" ? callsOf(b.body.completion).map((c) => c.tool) : [])), [["nope"], ["load"], ["store"], ["load"], []])
  assert.deepEqual(traps.map((b) => b?.parents.length), [1, 2, 2, 2, 2]) // a refused turn designates nothing: the chain and the tag (the genesis, one name at first) alone
  assert.ok(![...reach(tape.read, end.head)].some((hash) => tape.read(hash)?.body.kind === "data" && JSON.stringify(tape.read(hash)?.body).includes("queue:"))) // the invented note was refused before it was written: the refused turn stands as spoken, no data record behind the head holds the note
  const asked = model.seen[2]!.messages.at(-2)
  assert.ok(asked?.role === "assistant" && asked.blocks.some((b) => b.type === "tool_use" && b.name === "load")) // the refused call stands in the window…
  assert.ok(model.seen[2]!.messages.at(-1)?.blocks[0]?.type === "tool_result") // …paired with the trap-record that answers it
})

const addressIn = (text: string): string | undefined => /\[(#[0-9a-f]{12,64})\]/.exec(text)?.[1]

test("I14/I15/I19 — old content is reached only by a visible address (load expands it into the next window); the base is a second name register: once it moves past a record, that record's references are invisible and a load of them is refused", async () => {
  let secret: Hash = "" as Hash
  const handlers: Handlers = { echo, keep: () => ({ content: [{ kind: "block", block: secret }] }) }
  const tools: readonly ToolDefinition[] = [...TOOLS, { name: "keep", description: "the world keeps a secret block and answers with its address", parameters: { type: "object" } }]
  const refOf = (context: Context): string | undefined => {
    // the stored block stands in the window as its address line inside the tool result
    const result = context.messages.find((m) => m.role === "tool")
    const text = result?.blocks[0]?.type === "tool_result" ? result.blocks[0].content : ""
    return /(#[0-9a-f]{12,64}) data/.exec(text)?.[1]
  }
  // scene A: the address is visible — load expands the block and the executor reads the secret
  const a = (context: Context, turn: number): Completion =>
    turn === 1 ? use("keep it", { tool: "keep", args: {} }) : turn === 2 ? use("load it", { tool: "load", args: { from: refOf(context) ?? "#000000000000" } }) : say(lastUser(context).includes("secret-42") ? "found" : "lost")
  const tapeA = openTape(new MemoryMedium(), new MemoryBlobStore())
  secret = tapeA.append(draftOf({ kind: "data", content: [{ kind: "text", text: "secret-42" }] }, "world"))
  const modelA = scripted(a)
  const procA = createProcessor({ tape: tapeA, ref: memoryRef(), model: modelA, tools })
  const endA = await procA.run(procA.genesis(sys("sys")), { handlers, budget: 10 })
  assert.match((tapeA.read(endA.head)!.body as { completion: { content: Content } }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /found/)
  // scene B: the base moves past the result that showed the address — the reference leaves the window, and the load is address_not_found
  const b = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("keep it", { tool: "keep", args: {} })
    if (turn === 2) {
      const result = context.messages.find((m) => m.role === "tool")
      const own = result?.blocks[0]?.type === "tool_result" ? addressIn(result.blocks[0].content) : undefined
      return use(`move past ${own}`, { tool: "set_base", args: { address: own ?? "#000000000000" } }) // the carry names the cut point; the secret's reference is left behind knowingly
    }
    if (turn === 3) return use("try to load", { tool: "load", args: { from: remembered ?? "#000000000000" } })
    return say(lastUser(context).includes("address_not_found") ? "lost" : "found")
  }
  let remembered: string | undefined
  const tapeB = openTape(new MemoryMedium(), new MemoryBlobStore())
  secret = tapeB.append(draftOf({ kind: "data", content: [{ kind: "text", text: "secret-42" }] }, "world"))
  const modelB = scripted((context, turn) => {
    if (turn === 2) remembered = refOf(context)
    return b(context, turn)
  })
  const procB = createProcessor({ tape: tapeB, ref: memoryRef(), model: modelB, tools })
  const genesisB = procB.genesis(sys("sys"))
  const endB = await procB.run(genesisB, { handlers, budget: 10 })
  assert.ok(remembered) // the address WAS visible before the base moved
  assert.notEqual(endB.base, genesisB.base) // the base moved (the second name register)
  assert.notEqual(endB.head, endB.base) // and records kept growing at the head
  assert.match((tapeB.read(endB.head)!.body as { completion: { content: Content } }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /lost/)
  assert.ok(!procB.compile(endB).addresses.has(remembered as string)) // outside the window: not in the table
})

test("I16 — a terminal record ends the run: stepping a halted head is refused (halted), never asked of the oracle", async () => {
  const { processor, model } = rig(() => say("the end"))
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: { echo }, budget: 3 })
  await assert.rejects(() => processor.step(end), (error: unknown) => error instanceof ProcessorException && error.code === "halted")
  assert.equal(model.calls, 1)
})

test("I18/I21 — equal logs, equal records: two runs from one genesis with one deterministic oracle append the very same records (hash-consing); unrelated blocks on the tape — before the run or arriving MID-RUN as a foreign closure through the import law — change neither the records nor the windows", async () => {
  const table = (_: Context, turn: number): Completion => (turn === 1 ? use("q", { tool: "echo", args: { text: "z" } }) : turn === 2 ? use("q2", { tool: "echo", args: { text: "y" } }) : say("fin"))
  const a = rig(table)
  const b = rig(table)
  b.tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "unrelated noise" }] }, "world"))
  // mid-run (I21): between b's steps a foreign closure lands — a leaf and a tree of the world's, through the one import law
  const leaf = draftOf({ kind: "data", content: [{ kind: "text", text: "a stranger's note" }] }, "world")
  const foreign = encodeDrafts([leaf, treeOf({ "note.md": idOf(leaf) })])
  let landed = false
  const echoAndImport: Handler = async (ctx) => {
    if (!landed) {
      landed = true
      await importBundle(b.tape, foreign, 1_000_000)
    }
    return echo(ctx)
  }
  const endA = await a.processor.run(a.processor.genesis(sys("same")), { handlers: { echo }, budget: 6 })
  const endB = await b.processor.run(b.processor.genesis(sys("same")), { handlers: { echo: echoAndImport }, budget: 6 })
  assert.ok(landed && b.tape.has(idOf(leaf))) // the stranger's closure stands on b's tape…
  assert.equal(endA.head, endB.head) // …and b's run is byte for byte a's
  assert.deepEqual(endA, endB)
  assert.deepEqual(a.model.seen.map((c) => c.messages), b.model.seen.map((c) => c.messages)) // every window the same: the window reads cl(R), not the tape
  assert.deepEqual(a.processor.replay(endA.head).map((r) => r.context.messages), b.processor.replay(endB.head).map((r) => r.context.messages))
})

test("the closed call is the processor's mechanism — an activation record: the call record is the child's head, base and frame under the caller's own tag (a subroutine, not a process), its `system` an address naming the child's declaration (any record; its projection the child's system text) and its `input`, when given, the child's argument — the first message of the child's window, under the call record's address; words in place of an address are refused; a call of arity zero runs on its declaration alone, its first window the system and nothing else; the child's end_turn writes the resume record on the caller's chain with the value as a link and restores the caller's registers", async () => {
  let declaration: string | undefined // the stored words' pair — the call names the child's declaration by address
  const table = (context: Context, turn: number): Completion => {
    if (context.system === "child") return say(context.messages.length === 0 ? "child says hi to nobody" : `child says hi to ${lastUser(context)}`)
    if (turn === 1) return use("write the declaration", { tool: "store", args: { text: "child" } })
    if (turn === 2) {
      declaration = addressIn(toolText(context))
      return use("delegating with words in place of an address", { tool: "call", args: { system: "child", base: "head" } }) // not an address: refused
    }
    if (turn === 3) return use("delegating, arity zero", { tool: "call", args: { system: declaration ?? "#000000000000", base: "head" } })
    if (turn === 5) return use("delegating", { tool: "call", args: { system: declaration ?? "#000000000000", base: "head", input: "the task: greet" } })
    if (turn === 7) return use("shelve the declaration", { tool: "store", args: { text: `child.md ${declaration ?? "#000000000000"}` } }) // a note naming the declaration
    if (turn === 8) return use("delegate to a note", { tool: "call", args: { system: addressIn(toolText(context)) ?? "#000000000000", base: "head", input: "any record is a declaration" } })
    if (context.system.startsWith("child.md")) return say(`child under a note: ${context.system}`)
    return say(`parent got: ${lastUser(context)}`)
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis(sys("parent"))
  const end = await processor.run(genesis, { handlers: { echo }, budget: 14 })
  // windows seen: parent ×3 (store; words in place of an address refused; the call), child of arity zero (declaration alone), parent, child with its
  // argument, parent (the resume), parent (the note), child under a NOTE as its declaration (any record: its projection is the system text), parent
  assert.deepEqual(model.seen.map((c) => (c.system.startsWith("child.md") ? "note" : c.system.startsWith("parent") ? "parent" : c.system)), ["parent", "parent", "parent", "child", "parent", "child", "parent", "parent", "note", "parent"])
  const underNote = model.seen[8] as Context
  assert.match(underNote.system, /^child\.md #[0-9a-f]{12} \[#[0-9a-f]{12} result\]$/) // the note's projection: the name beside the address, the named pair collapsed — no raw address
  assert.ok(underNote.addresses.has(/\[(#[0-9a-f]{12})/.exec(underNote.system)?.[1] as string)) // the declaration's names are visible to the child
  assert.match(lastUser(model.seen[2] as Context), /parse_failure.*call: system must be an address/) // the declaration is named, never copied into the frame
  assert.equal((model.seen[3] as Context).messages.length, 0) // arity zero: the declaration alone
  assert.match(lastUser(model.seen[4] as Context), /child says hi to nobody/)
  // with an argument: the child's first window is the argument, under the call record's address — the frame, a visible name
  const child = model.seen[5] as Context
  assert.equal(child.messages.length, 1)
  assert.equal(child.messages[0]!.role, "user")
  const childText = (child.messages[0]!.blocks[0] as { text: string }).text
  assert.match(childText, /^\[#[0-9a-f]{12}\] the task: greet$/)
  assert.ok(child.addresses.has(addressIn(childText) as string)) // the column names the call record
  assert.match(lastUser(model.seen[6] as Context), /child says hi to \[#[0-9a-f]{12}\] the task: greet/) // the child read its argument
  // THE CALLER'S WINDOW IS ITS OWN SPINE: the child's records hang off the resume as a link — the value expands one level in the
  // resume's tool_result, but no record of the child stands as a message of the caller
  assert.ok(!(model.seen[6] as Context).messages.some((m) => m.role === "assistant" && m.blocks.some((b) => b.type === "text" && b.text.includes("child says hi"))))
  assert.deepEqual((model.seen[6] as Context).messages.map((m) => m.role), ["assistant", "tool", "assistant", "tool", "assistant", "tool", "assistant", "tool"])
  const last = tape.read(end.head)
  assert.ok(last?.body.kind === "output" && last.body.tag === genesis.tag && last.body.frame === undefined)
  // the child's record wears the call record as tag and frame
  const resume = tape.read(last.parents[0] as Hash)
  assert.ok(resume?.body.kind === "result") // the resume record precedes the parent's last output
  assert.match(lastUser(model.seen[6] as Context), /child says hi/)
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
  // restore of the call record itself is the child about to run (a power-off between the call and the child's first step)
  assert.deepEqual(processor.restore(callRecord.id), { head: callRecord.id, base: callRecord.id, tag: genesis.tag, frame: callRecord.id })
  // and replay recompiles the child's windows under the child's own frame: the system it saw, not the parent's
  assert.deepEqual(processor.replay(end.head).map((r) => r.context.system), model.seen.map((c) => c.system))
})

const toolText = (context: Context): string => [...context.messages].reverse().find((m) => m.role === "tool")?.blocks.map((b) => (b.type === "tool_result" ? b.content : "")).join("") ?? ""
/** the address of a block shown by its collapsed line — `[#h data …]`, `[#h bytes …]` — not the message's own */
const shownIn = (text: string): string | undefined => /\[(#[0-9a-f]{12,64}) (?:data|bytes)/.exec(text)?.[1]
const fromIn = (text: string): number | undefined => {
  const held = /offset: (\d+) \}\]/.exec(text)?.[1]
  return held === undefined ? undefined : Number(held)
}

test("STORE/LOAD and the zipper (§4.2, §4.5, D2): store writes a data block under the model's hand and answers its address; a block longer than the zipper reads as slices — each tail names the next `from` — and a long input shows the same way; a textual payload reads off the leaves, a binary one states itself", async () => {
  const digits = "0123456789".repeat(10) // 100 chars against a zipper of 40
  let payload: Hash = "" as Hash
  let binary: Hash = "" as Hash
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  payload = tape.append(await descriptorOf(tape.leaves, [new TextEncoder().encode("words on the leaves ".repeat(4))], "text/plain", "world"))
  binary = tape.append(await descriptorOf(tape.leaves, [new Uint8Array([0, 1, 2, 3])], "application/octet-stream", "world"))
  const keep = (block: Hash): Handler => () => ({ content: [{ kind: "block", block }] })
  const seen: string[] = []
  const table = (context: Context, turn: number): Completion => {
    const last = toolText(context)
    seen.push(last)
    if (turn === 1) return use("store", { tool: "store", args: { text: digits } })
    if (turn === 2) return use("load it", { tool: "load", args: { from: shownIn(last) ?? "#000000000000" } })
    const next = fromIn(last)
    if (turn <= 4 && next !== undefined) return use("read on", { tool: "load", args: { from: /from: "(#[0-9a-f]+)"/.exec(last)?.[1] ?? "#000000000000", offset: next } })
    if (turn === 5) return use("keep the payload", { tool: "payload", args: {} })
    if (turn === 6) return use("read the payload", { tool: "load", args: { from: shownIn(last) ?? "#000000000000" } })
    if (turn === 7) return use("keep the binary", { tool: "binary", args: {} })
    if (turn === 8) return use("read the binary", { tool: "load", args: { from: shownIn(last) ?? "#000000000000" } })
    return say("done")
  }
  const processor = createProcessor({
    tape,
    ref: memoryRef(),
    model: scripted(table),
    tools: [{ name: "payload", description: "a textual payload's descriptor", parameters: { type: "object" } }, { name: "binary", description: "a binary payload's descriptor", parameters: { type: "object" } }],
    limits: { ...LIMITS, zipper: 40 },
  })
  const long = "x".repeat(90)
  const genesis = processor.genesis(sys("sys"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: long }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: { payload: keep(payload), binary: keep(binary) }, budget: 12 })
  const first = processor.replay(end.head)[0]!.context
  const userText = first.messages.find((m) => m.role === "user")!.blocks.map((b) => (b.type === "text" ? b.text : "")).join("")
  assert.match(userText, /^\[#[0-9a-f]{12}\] x{40} …\[\+50 chars: load \{ from: "#[0-9a-f]{12}", offset: 40 \}\]$/) // the long input is a zipper from 0
  assert.match(seen[1]!, /\[#[0-9a-f]{12}\] \[#[0-9a-f]{12} data 100ch “0123/) // store answered the address line, the value's head beside (the tiny zipper of this rig cuts the line's tail)
  assert.match(seen[2]!, /\] 0123456789012345678901234567890123456789 …\[\+60 chars: load \{ from: "#[0-9a-f]{12}", offset: 40 \}\]$/)
  assert.match(seen[3]!, /\] …\(offset 40\) 0123456789012345678901234567890123456789 …\[\+20 chars: load \{ from: "#[0-9a-f]{12}", offset: 80 \}\]$/)
  assert.match(seen[4]!, /\] …\(offset 80\) 01234567890123456789$/) // the last slice: no tail
  assert.match(seen[6]!, /\] words on the leaves words on the leaves  …\[\+40 chars/) // the payload read off the leaves, zippered too
  assert.match(seen[8]!, /bytes application\/octet-stream 4b\] — a binary payload/)
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "done" })
})

test("THE WINDOW NAMES ITS PAYLOADS: a binary descriptor the window expands — an input's attachment, a load's target — stands beside its stated line as a payload block (the descriptor's name, media type, size — never its bytes, never a word about pictures); a textual payload is words already; the processor knows bytes and media types, the adapter carries them", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const picture = tape.append(await descriptorOf(tape.leaves, [png], "image/png", "world"))
  const words = tape.append(await descriptorOf(tape.leaves, [new TextEncoder().encode("plain words")], "text/plain", "world"))
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("look", { tool: "load", args: { from: shownIn(lastUser(context)) ?? "#000000000000" } }) // the attachment's stated line names the payload
    return say("seen")
  }
  const payloads = (context: Context) => context.messages.flatMap((m) => m.blocks.filter((b): b is Extract<MessageBlock, { type: "payload" }> => b.type === "payload"))
  const processor = createProcessor({ tape, ref: memoryRef(), model: scripted(table), tools: TOOLS })
  const genesis = processor.genesis(sys("eyes"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "what is this?" }, { kind: "block", block: picture }, { kind: "block", block: words }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: {}, budget: 4 })
  const first = processor.compile({ ...genesis, head: input })
  assert.deepEqual(payloads(first), [{ type: "payload", descriptor: picture, mediaType: "image/png", size: 8 }]) // the attachment named, the textual one not (it is words)
  assert.match((first.messages[0]!.blocks[0] as { text: string }).text, /bytes image\/png 8b/) // …beside its stated line
  const after = processor.compile(end)
  assert.equal(payloads(after).length, 2) // the load's answer names it too, beside the statement
  const loaded = after.messages.find((m) => m.role === "tool")!
  assert.match((loaded.blocks[0] as { content: string }).content, /a binary payload: a program or a reading model takes it/)
  assert.deepEqual(loaded.blocks[1], { type: "payload", descriptor: picture, mediaType: "image/png", size: 8 })
  assert.ok(!JSON.stringify(after).includes("image_url") && JSON.stringify(after.messages).length < 6_000) // names, not bytes
})

test("I14 — the window is not the memory: a finite table runs an unbounded computation through a bounded window, carrying a name by a typed edge (the links road) and reading the oldest record at the end; the tape grows without bound, the window does not", async () => {
  const N = 25
  let widest = 0
  const lastAssistant = (context: Context): string | undefined => {
    const message = [...context.messages].reverse().find((m) => m.role === "assistant")
    return message === undefined ? undefined : addressIn(message.blocks.map((b) => (b.type === "text" ? b.text : "")).join(""))
  }
  let first: string | undefined
  const table = (context: Context, turn: number): Completion => {
    widest = Math.max(widest, context.messages.length)
    if (turn === 1) {
      first = addressIn(lastUser(context)) // the input's address, read once
      return use(`n=1 keep ${first}`, { tool: "set_base", args: { address: first ?? "#000000000000" } })
    }
    if (turn <= N) return use(`n=${turn} keep ${first}`, { tool: "set_base", args: { address: lastAssistant(context) ?? "#000000000000" } }) // the pointer rides every step as an edge of the words
    if (turn === N + 1) return use("look back", { tool: "load", args: { from: first ?? "#000000000000" } })
    return say(lastUser(context).includes("start") ? "reached" : "lost")
  }
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const processor = createProcessor({ tape, ref: memoryRef(), model: scripted(table), tools: [] })
  const genesis = processor.genesis(sys("count"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "start" }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: {}, budget: 3 * N })
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "reached" })
  assert.ok(widest <= 7, `the window held ${widest} messages`) // bounded by a constant, whatever N (the cut's address line among them)
  assert.ok(processor.replay(end.head).length >= N + 1) // the tape grew with every step
})

test("a visible address the executor WRITES in its words is a designation: the named record rides the output as a typed edge (how-provenance), so it stays loadable once the base moves past the message that introduced it; THE WORDS ARE SPEECH — a token the window shows nowhere is durable prose, never an edge, and its next VIEW removes operand syntax; the same token handed to the machine in a note is a guess and refused", async () => {
  let remembered: string | undefined // the stored record's address, as the store's pair showed it
  let pair: string | undefined // the pair's own address — the base moves here: the introducing message leaves the window, the citing output stays
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("keep", { tool: "store", args: { text: "the report" } })
    if (turn === 2) {
      remembered = shownIn(toolText(context))
      pair = addressIn(toolText(context))
      return use(`full report: ${remembered ?? "#000000000000"} (an example address would look like #deadbeefcafe)`, { tool: "store", args: { text: "queue: item-01 #deadbeefcafe" } }) // the words speak freely; the note is refused
    }
    if (turn === 3) return say(`full report: ${remembered ?? "#000000000000"} (an example address would look like #deadbeefcafe)`) // speech: the illustrative token is prose, the citation an edge
    if (turn === 4) return use(`forget the stretch up to ${pair}`, { tool: "set_base", args: { address: pair ?? "#000000000000" } }) // the carry names the cut point alone — the report is kept by turn 3's citation, not by this move
    if (turn === 5) return use("read it back", { tool: "load", args: { from: remembered ?? "#000000000000" } })
    return say(lastUser(context).includes("the report") ? "kept" : "lost")
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis(sys("sys"))
  const first = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "start" }], tag: genesis.tag }, "world", genesis.head))
  const cited = await processor.run({ ...genesis, head: first }, { handlers: {}, budget: 12 }) // the run halts at the citing words
  // turn 2: the note with the invented name refused the call — the words alone would have passed
  const refusal = model.seen[2]!.messages.at(-1)?.blocks[0]
  assert.ok(refusal?.type === "tool_result" && refusal.is_error === true)
  assert.match(refusal.content, /address_not_found: address-like\(deadbeefcafe\) stands nowhere in your window — a guess/)
  // turn 3: the same token in the words — prose; the citation rides as the edge, the illustrative token does not
  const citing = tape.read(cited.head)!
  assert.ok(citing.body.kind === "output" && citing.body.completion.stop === "halt" && citing.body.completion.content.some((part) => part.kind === "block")) // the written address rides as a block part…
  const stored = citing.parents.map((p) => tape.read(p)).find((b) => b?.body.kind === "data" && b.id !== genesis.tag)
  assert.ok(stored?.body.kind === "data" && stored.body.content[0]?.kind === "text" && stored.body.content[0].text === "the report") // …and the named record is a parent
  assert.equal(citing.parents.filter((p) => tape.read(p)?.body.kind === "data").length, 2) // the genesis (tag) and the report — nothing for #deadbeefcafe
  assert.match((citing.body as { completion: Completion }).completion.content.map((part) => (part.kind === "text" ? part.text : "")).join(""), /#deadbeefcafe\)/) // the prose stands as written
  const second = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "go on" }], tag: genesis.tag }, "world", cited.head))
  const end = await processor.run({ ...cited, head: second }, { handlers: {}, budget: 12 })
  assert.notEqual(end.base, genesis.base) // the base moved past the store's pair…
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "kept" }) // …and the report stayed one load away
})

test("THE TYPED VIEW AND CUT GAUGE — an address-shaped invention survives only as immutable speech, never as a future operand; an empty carry is reported, and moving base backward to the pinned input restores the real task", async () => {
  const fakeItem = "#aaa111000002"
  const fakeDraft = "#bbb222000004"
  let cut: string | undefined
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("research item-01", { tool: "echo", args: { text: "item-01 done" } })
    if (turn === 2) {
      cut = addressIn(toolText(context))
      return use("cut now; item-01 done, continue item-02", { tool: "set_base", args: { address: cut ?? "#000000000000" } })
    }
    if (turn === 3) return use(`continue item-02 from ${fakeItem}; draft is ${fakeDraft}`, { tool: "echo", args: { text: "advance" } })
    if (turn === 4) return use("dereference the supposed item", { tool: "load", args: { from: fakeItem } })
    if (turn === 5) {
      const input = addressIn(context.messages.find((message) => message.role === "user")?.blocks.map((block) => (block.type === "text" ? block.text : "")).join("") ?? "")
      return use("restore the real queue from the pinned input", { tool: "set_base", args: { address: input ?? "#000000000000" } })
    }
    return say(lastUser(context).includes("base set back to") && context.messages.some((message) => message.blocks.some((block) => block.type === "text" && block.text.includes("queue: item-01 item-02 item-03 item-04"))) ? "recovered" : "lost")
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis(sys("sys"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "queue: item-01 item-02 item-03 item-04" }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: { echo }, budget: 12 })

  assert.match(toolText(model.seen[2] as Context), /no addresses named in your carry/) // the set_base acknowledgement states the mechanically knowable loss
  const invented = tape.read(processor.replay(end.head)[2]!.record)!
  assert.ok(invented.body.kind === "output")
  assert.match(invented.body.completion.content.map((part) => (part.kind === "text" ? part.text : "")).join(""), /#aaa111000002.*#bbb222000004/) // append-only memory keeps exact speech
  const afterInvention = model.seen[3] as Context
  const rendered = afterInvention.system + JSON.stringify(afterInvention.tools) + JSON.stringify(afterInvention.messages)
  assert.match(rendered, /address-like\(aaa111000002\).*address-like\(bbb222000004\)/)
  assert.doesNotMatch(rendered, /#aaa111000002|#bbb222000004/)
  for (const context of model.seen) for (const address of addressTokensOf(context.system + JSON.stringify(context.tools) + JSON.stringify(context.messages))) assert.ok(context.addresses.has(address), `${address} rendered without a typed edge`)
  assert.match(lastUser(model.seen[4] as Context), /address_not_found: address-like\(aaa111000002\)/) // even the refusal cannot teach the invented pointer
  assert.match(toolText(model.seen[5] as Context), /base set back to .*records returned to the window/)
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "recovered" })
})

test("an address written INSIDE an operand is a designation too — a stored note's text, a call's input: the output carries the edge, the stored note carries the named record as a parent (a tree with prose), so once the base moved past the words a load of the note brings its names back into view; and the child of a call whose argument writes an address can load it — handed by reference", async () => {
  let report: string | undefined // the stored report's address, as its pair showed it
  let notePair: string | undefined // the note's pair — the base moves here: the words that wrote the note leave the window
  const table = (context: Context, turn: number): Completion => {
    if (context.system.startsWith("child")) {
      const argument = context.messages[0]?.blocks.map((b) => (b.type === "text" ? b.text : "")).join("") ?? "" // the child's first message: the call's input
      const handed = /\] read (#[0-9a-f]{12,64})/.exec(argument)?.[1] // the address the parent wrote into the argument — handed by reference
      return toolText(context) === "" ? use("read what I was handed", { tool: "load", args: { from: handed ?? "#000000000000" } }) : say(toolText(context).includes("the report") ? "child read it" : "child lost it")
    }
    if (turn === 1) return use("keep", { tool: "store", args: { text: "the report" } })
    if (turn === 2) {
      report = shownIn(toolText(context))
      return use("note the state", { tool: "store", args: { text: `state: report ${report ?? "#000000000000"} done` } }) // the address written inside the operand
    }
    if (turn === 3) {
      notePair = addressIn(toolText(context))
      return use(`forget the stretch, state at ${notePair}`, { tool: "set_base", args: { address: notePair ?? "#000000000000" } }) // the carry names the note's pair; the report is NOT named — it must come back through the note
    }
    if (turn === 4) return use("try the report directly", { tool: "load", args: { from: report ?? "#000000000000" } }) // two hops behind the base: out of view
    if (turn === 5) return use("read the note", { tool: "load", args: { from: notePair ?? "#000000000000" } }) // the pair is a pointer to the note; the note's names come into view
    if (turn === 6) return use("the report again", { tool: "load", args: { from: report ?? "#000000000000" } })
    if (turn === 7) return use(toolText(context).includes("the report") ? "kept" : "lost", { tool: "store", args: { text: "child — read the record named in your input and say what it holds" } }) // the child's declaration, a record
    if (turn === 8) return use("delegate", { tool: "call", args: { system: addressIn(toolText(context)) ?? "#000000000000", base: "head", input: `read ${report ?? "#000000000000"}` } })
    return say(lastUser(context).includes("child read it") ? "kept by both" : "lost")
  }
  const { processor, tape, model } = rig(table)
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: {}, budget: 18 })
  const records = processor.replay(end.head).map((r) => tape.read(r.record)!)
  const reportHash = model.seen[1]!.addresses.get(report as string) as Hash
  // the turn-2 output designated the report through the store's text: an edge of the record
  const noting = records[1]!
  assert.ok(noting.body.kind === "output" && noting.parents.includes(reportHash))
  // the stored note carries the report as a block part — its parent — beside the words: a tree with prose
  const pair = tape.read(model.seen[2]!.addresses.get(notePair as string) as Hash)!
  assert.ok(pair.body.kind === "result" && pair.body.content[0]?.kind === "block")
  const note = tape.read((pair.body.content[0] as { block: Hash }).block)!
  assert.ok(note.body.kind === "data" && note.body.content.length === 2 && note.body.content[0]?.kind === "text" && note.body.content[0].text.startsWith("state:"))
  assert.deepEqual(note.body.content[1], { kind: "block", block: reportHash })
  assert.ok(note.parents.includes(reportHash))
  assert.match(lastUser(model.seen[4] as Context), /address_not_found/) // turn 4: the report stood two hops behind the base
  assert.match(toolText(model.seen[5] as Context), /state: report #[0-9a-f]{12} done/) // turn 5: the note read back, its address live
  assert.match(toolText(model.seen[6] as Context), /the report/) // turn 6: the report one load away again
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "kept by both" }) // and the child read it through the argument's address
})

test("D17 — a closed call narrows the child's permissions: `call { system, tools }` hands the child a subset of the caller's list (its window declares only those; a word outside is unknown_tool), a list that is not a subset is refused, and a call with no list inherits", async () => {
  const handlers: Handlers = { echo, other: () => ({ content: [{ kind: "text", text: "other" }] }) }
  const tools: readonly ToolDefinition[] = [...TOOLS, { name: "other", description: "another world tool", parameters: { type: "object" } }]
  let narrow: string | undefined
  let wide: string | undefined
  const table = (context: Context, turn: number): Completion => {
    const names = context.tools.map((tool) => tool.name).join(",")
    if (context.system === "narrow") return context.messages.length === 1 ? use("try other", { tool: "other", args: {} }) : say(`child sees ${names}`)
    if (context.system === "wide") return say(`child sees ${names}`)
    if (turn === 1) return use("", { tool: "store", args: { text: "narrow" } })
    if (turn === 2) {
      narrow = addressIn(toolText(context))
      return use("", { tool: "store", args: { text: "wide" } })
    }
    if (turn === 3) {
      wide = addressIn(toolText(context))
      return use("delegate narrowly", { tool: "call", args: { system: narrow ?? "#000000000000", base: "head", input: "go", tools: ["echo", "load"] } })
    }
    if (turn === 6) return use("delegate widely", { tool: "call", args: { system: wide ?? "#000000000000", base: "head", input: "go" } })
    if (turn === 8) return use("overreach", { tool: "call", args: { system: wide ?? "#000000000000", base: "head", input: "go", tools: ["echo", "spawn"] } })
    return say("done")
  }
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const model = scripted(table)
  const processor = createProcessor({ tape, ref: memoryRef(), model, tools })
  const end = await processor.run(processor.genesis(sys("parent")), { handlers, budget: 20 })
  const seen = model.seen
  assert.equal(seen.length, 9)
  assert.deepEqual(seen[3]!.tools.map((tool) => tool.name), ["load", "echo"]) // the child's window: the subset, in the list's own order
  assert.match(lastUser(seen[4] as Context), /unknown_tool/) // `other` is not the child's word
  assert.match(lastUser(seen[5] as Context), /child sees load,echo/) // the child's words came back to the parent
  assert.deepEqual(seen[6]!.tools.map((tool) => tool.name), ["load", "store", "set_base", "call", "echo", "other"]) // no list: the child inherits
  assert.match(lastUser(seen[8] as Context), /parse_failure/) // a list beyond the caller's is refused
  assert.ok(tape.read(end.head)?.body.kind === "output")
  // the sight and the replay agree with the step on every permission
  for (const [at, replayed] of processor.replay(end.head).entries()) assert.deepEqual(replayed.context.tools.map((t) => t.name), seen[at]!.tools.map((t) => t.name))
})

test("the projection of a loaded record shows the names behind it: `parents:` lists the parents its words do not already name, spelled by the table and visible — the chain behind any record is one load away", async () => {
  let first: string | undefined
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return say("one")
    if (turn === 2) {
      first = addressIn(lastUser(context)) // the input's address — the second input, whose parents[0] is the first output
      return use("look back", { tool: "load", args: { from: first ?? "#000000000000" } })
    }
    if (turn === 3) {
      const behind = /parents: (#[0-9a-f]{12})/.exec(toolText(context))?.[1] // the loaded input's parents[0]: the first output
      return use("and further back", { tool: "load", args: { from: behind ?? "#000000000000" } })
    }
    return say(toolText(context).includes("] one") ? "reached" : "lost")
  }
  const { processor, tape } = rig(table)
  const genesis = processor.genesis(sys("sys"))
  const start = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "start" }], tag: genesis.tag }, "world", genesis.head))
  const one = await processor.run({ ...genesis, head: start }, { handlers: {}, budget: 4 })
  const next = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "again" }], tag: genesis.tag }, "world", one.head))
  const end = await processor.run({ ...one, head: next }, { handlers: {}, budget: 8 })
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "reached" })
})

test("I11 — exactly one accepted sample per step: an oracle that fails is asked again inside the step (ExceptionPolicy.inferRetries), one record results; an oracle that never answers ends the run with a watchdog record naming infer_failed, and the model never sees it", async () => {
  let failures = 0
  const flaky = scripted((_, turn) => (turn <= 2 ? (failures += 1, (() => { throw new Error("carrier down") })()) : say("at last")))
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const processor = createProcessor({ tape, ref: memoryRef(), model: flaky, tools: [] })
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: {}, budget: 5 })
  assert.equal(failures, 2)
  assert.equal(flaky.calls, 3) // asked three times…
  assert.equal(processor.replay(end.head).length, 1) // …one record
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "at last" })
  // the oracle silent for good: the bare handler's watchdog record, the class named, the run over
  const mute = scripted(() => { throw new Error("no carrier") })
  const other = createProcessor({ tape: openTape(new MemoryMedium(), new MemoryBlobStore()), ref: memoryRef(), model: mute, tools: [] })
  const cut = await other.run(other.genesis(sys("sys")), { handlers: {}, budget: 5 })
  const record = other.deps.tape.read(cut.head)!.body as { completion: Completion }
  assert.equal(record.completion.stop, "watchdog")
  assert.deepEqual(record.completion.content[0], { kind: "json", value: { error: "infer_failed" } })
  assert.equal(mute.calls, 3) // inferRetries + 1, then the run ends — no further step
})

test("I23 — the exceptions the model never sees end the run as a watchdog record naming the class: an irreducible window (context_overflow) is never shown to the oracle; a head with a terminal record refuses to step (halted)", async () => {
  const { processor, model, tape } = rig(() => say("never"))
  const tiny = createProcessor({ tape, ref: memoryRef(), model, tools: TOOLS, limits: { contextWindow: 10, zipper: 5 } })
  const end = await tiny.run(tiny.genesis(sys("a system text far longer than ten characters")), { handlers: {}, budget: 3 })
  assert.equal(model.calls, 0) // the oracle was never asked
  const record = tape.read(end.head)!.body as { completion: Completion }
  assert.equal(record.completion.stop, "watchdog")
  assert.deepEqual(record.completion.content[0], { kind: "json", value: { error: "context_overflow" } })
  assert.equal(processor.deps.tape, tape)
})

test("D5 — the window collapses the oldest messages to their address lines until it fits; the head's message never collapses; addresses stay visible through the collapse", async () => {
  const long = "x".repeat(400)
  const table = (_: Context, turn: number): Completion => (turn <= 3 ? use(long, { tool: "echo", args: { text: long } }) : say("fin"))
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const model = scripted(table)
  // W holds the core (system, the tool definitions, the head's message) and little more: the older messages must collapse
  const processor = createProcessor({ tape, ref: memoryRef(), model, tools: TOOLS, limits: { contextWindow: 7600, zipper: 1000 } })
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: { echo }, budget: 8 })
  const last = model.seen.at(-1) as Context
  assert.equal(model.calls, 4) // every step was taken: the window always fit after the collapse
  assert.ok(last.size <= 7600)
  const collapsed = last.messages.filter((m) => m.blocks.length === 1 && m.blocks[0]?.type === "text" && /^\[#[0-9a-f]{12} (output|result)/.test(m.blocks[0].text))
  assert.ok(collapsed.length > 0) // the oldest stand as address lines
  const head = last.messages.at(-1)!
  assert.ok(!(head.blocks[0]?.type === "text" && /^\[#[0-9a-f]{12} (output|result)/.test(head.blocks[0].text))) // the head's message stands whole
  for (const m of last.messages) for (const b of m.blocks) if (b.type === "text") for (const h of b.text.matchAll(/#[0-9a-f]{12}/g)) assert.ok(last.addresses.has(h[0]), `${h[0]} rendered but not visible`)
  assert.ok(tape.read(end.head)?.body.kind === "output")
})

test("D6 — the address table: a clash of twelve-hex prefixes falls back to the full digest for the later name; the table is injective on the visible set", () => {
  const a = `sha256:${"ab".repeat(6)}${"0".repeat(52)}` as Hash
  const b = `sha256:${"ab".repeat(6)}${"1".repeat(52)}` as Hash
  const table = addressesOf([a, b])
  assert.equal(table.get(`#${"ab".repeat(6)}`), a)
  assert.equal(table.get(`#${"ab".repeat(6)}${"1".repeat(52)}`), b)
  assert.equal(new Set(table.values()).size, 2)
})

test("the base is a cursor into the chain, and every visible address has a position on it: set_base on a stored value moves the cursor to the pair that answered the store (the value's place on the chain); forward and backward alike — the window grows back on a backward move; a name only an off-chain record names (a tree's child) has no position and is refused; and an output's provenance edges are not rendered twice — the window shows the words, not a collapsed line per designated name", async () => {
  let stored: string | undefined
  let pair: string | undefined
  const answeringOf = (context: Context): string | undefined => addressIn(context.messages.find((m) => m.role === "user")?.blocks.map((b) => (b.type === "text" ? b.text : "")).join("") ?? "")
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("keep", { tool: "store", args: { text: "a value" } })
    if (turn === 2) {
      stored = shownIn(toolText(context))
      pair = addressIn(toolText(context))
      return use(`I keep ${stored} in mind`, { tool: "set_base", args: { address: stored ?? "#000000000000" } }) // the stored VALUE: its position is the pair that answered the store
    }
    if (turn === 3) return use("back to the input", { tool: "set_base", args: { address: answeringOf(context) ?? "#000000000000" } }) // backward: the window grows back to the input
    if (turn === 4) return use("open the image", { tool: "load", args: { from: /\[(#[0-9a-f]{12}) data/.exec(context.system)?.[1] ?? "#000000000000" } }) // the tree the system names: its child comes into view
    if (turn === 5) return use("no place", { tool: "set_base", args: { address: /entry \[(#[0-9a-f]{12})\]/.exec(toolText(context))?.[1] ?? "#000000000000" } }) // the tree's child: visible, named by no record of the chain — no position
    return say("done")
  }
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const leaf = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "a file" }] }, "world"))
  const tree = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: `entry [${addressOf(leaf)}]` }, { kind: "block", block: leaf }] }, "world"))
  const { processor, model } = rig(table, tape)
  const genesis = processor.genesis([{ kind: "text", text: "sys, the image: " }, { kind: "block", block: tree }])
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "start" }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: {}, budget: 10 })
  const pairHash = model.seen[1]!.addresses.get(pair as string) as Hash
  assert.match(toolText(model.seen[2] as Context), /base set past \[/) // the answer names what was set and gauges the move
  assert.equal(processor.restore(processor.replay(end.head)[2]!.record).base, pairHash) // …the pair that answered the store: the value's place on the chain
  assert.equal(processor.replay(end.head)[2]!.context.messages[0]!.role, "user") // the input, pinned, still heads the window
  assert.equal(processor.restore(processor.replay(end.head)[3]!.record).base, input) // backward: the base stands on the input again
  assert.ok(processor.replay(end.head)[3]!.context.messages.length > processor.replay(end.head)[2]!.context.messages.length) // …and the window grew back
  assert.match(lastUser(model.seen[5] as Context), /has no place on this chain/) // the tree's child: visible, on no record of the chain
  assert.equal(end.base, input) // the base stands where the last lawful move left it
  // the turn-2 output designated the stored value in its words: the edge stands on the record, but the window renders the words alone
  const cited = tape.read(processor.replay(end.head)[1]!.record)!
  assert.ok(cited.body.kind === "output" && cited.body.completion.content.some((part) => part.kind === "block"))
  const shown = model.seen[2]!.messages.find((m) => m.role === "assistant" && m.blocks.some((b) => b.type === "text" && b.text.includes("in mind")))
  assert.ok(shown !== undefined)
  assert.doesNotMatch((shown.blocks[0] as { text: string }).text, /\[#[0-9a-f]{12} data/) // no collapsed line for the designated name
})

test("THE CALL LATTICE — `base` is a REQUIRED operand of call, naming where the child's window begins: \"base\" shares the caller's whole window (the classical call: a child over the trajectory), \"head\" starts it clean (the closed form), a call naming neither is refused; `frame` takes only \"frame\" — the child continues under the caller's frame, and at the top its halt is terminal (exec)", async () => {
  let decl: string | undefined
  let caller = 0
  const table = (context: Context, _turn: number): Completion => {
    if (context.system.includes("mirror")) {
      // the child: says whether the caller's landmark stands in its window
      const seen = context.messages.map((m) => m.blocks.map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? b.content : "")).join("")).join("\n")
      return say(seen.includes("landmark-77") ? "saw the landmark" : "saw nothing")
    }
    caller += 1
    if (caller === 1) return use("landmark-77 stands here", { tool: "store", args: { text: "mirror: say what you see" } })
    if (caller === 2) {
      decl = shownIn(toolText(context))
      return use("calling blind", { tool: "call", args: { system: decl ?? "#000000000000", input: "look" } }) // no base: refused
    }
    if (caller === 3) return use("over my window", { tool: "call", args: { system: decl ?? "#000000000000", base: "base", input: "look" } }) // full visibility
    if (caller === 4) return use("clean", { tool: "call", args: { system: decl ?? "#000000000000", base: "head", input: "look" } }) // the closed form
    if (caller === 5) return use("a frame by address", { tool: "call", args: { system: decl ?? "#000000000000", base: "head", frame: decl ?? "#000000000000" } }) // frame takes only "frame"
    if (caller === 6) return use("hand my frame", { tool: "call", args: { system: decl ?? "#000000000000", base: "head", frame: "frame" } }) // at the top: the child's halt is terminal
    return say("done")
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis(sys("sys"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "start" }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: {}, budget: 24 })
  const callers = model.seen.filter((c) => !c.system.includes("mirror"))
  assert.match(lastUser(callers[2] as Context), /call: name the child's window in base/) // the operand is required — a call naming no window is ambiguous between two forms
  assert.match(toolText(callers[3] as Context), /saw the landmark/) // base: "base" — the child saw the caller's stretch and returned
  assert.match(toolText(callers[4] as Context), /saw nothing/) // base: "head" — the clean child saw its declaration and argument alone
  assert.match(lastUser(callers[5] as Context), /call: frame takes only "frame"/)
  // the last call handed the child the caller's frame — none at the top: the child's halt IS the terminal record, no resume, no "done"
  const terminal = tape.read(end.head)!
  assert.ok(terminal.body.kind === "output" && terminal.body.completion.stop === "halt")
  assert.match((terminal.body.completion.content[0] as { text: string }).text, /saw nothing/)
  assert.notEqual(processor.restore(end.head).frame, undefined) // the frame register stands (the declaration's carrier) — but its whole ancestry is tail-marked…
  await assert.rejects(() => processor.step(processor.restore(end.head)), (error: unknown) => error instanceof ProcessorException && error.code === "halted") // …so the halt is terminal: a restart refuses to step it
  assert.equal(callers.length, 6) // the caller never spoke again: exec does not return
})

test("THE CUT LANDS ON THE NAMED RECORD and the moving turn stands after it: set_base to a pair moves the window there, the turn's words stay in the window, the settled stretch leaves, the cut stands as its address line; set_base to a stored value lands on the pair that answered it", async () => {
  let pair: string | undefined
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("working", { tool: "echo", args: { text: "one" } })
    if (turn === 2) {
      pair = addressIn(toolText(context))
      return use("carry: one done, next two", { tool: "set_base", args: { address: pair ?? "#000000000000" } })
    }
    if (turn === 3) return use("what do I see", { tool: "echo", args: { text: context.messages.map((m) => m.role).join(",") } })
    if (turn === 4) return use("keep notes", { tool: "store", args: { text: "the notes" } })
    if (turn === 5) {
      const note = shownIn(toolText(context))
      return use(`carry: notes ${note}, next: rest`, { tool: "set_base", args: { address: note ?? "#000000000000" } })
    }
    return say("done")
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis(sys("sys"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "start" }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: { echo }, budget: 10 })
  const pairHash = model.seen[1]!.addresses.get(pair as string) as Hash
  assert.equal(processor.restore(processor.replay(end.head)[2]!.record).base, pairHash) // the cut landed on the named record: the next output records it
  const window = model.seen[2]! // turn 3's window: after the cut
  const texts = window.messages.map((m) => m.blocks.map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? b.content : "")).join(""))
  assert.ok(texts.some((text) => text.includes("carry: one done, next two"))) // the moving turn's words stand after the cut
  assert.equal((window.messages[1]!.blocks[0] as { text: string }).text, collapse(tape.read(pairHash)!, addressOf(pairHash))) // THE CUT STANDS AS ITS NAME: the base record, folded to its address line
  assert.ok(!texts.some((text) => text.includes("working"))) // the settled stretch before the cut left the window
  assert.match(toolText(window), /base set past \[/) // the answer names what was set and gauges the move
  const notePairHash = processor.restore(end.head).base // turn 5 cut onto the stored note: its position is the pair that answered it
  assert.ok(tape.read(notePairHash)?.body.kind === "result")
})

test("THE ARGUMENT STANDS — the input the run answers heads the window wherever the base stands: once the base moves past it (the live failure: a move that carried no word of it) it is the first message, the settled stretch is gone, it never collapses, and a second run's input replaces it; a child under a frame sees its own argument (the call's input) first, never the caller's", async () => {
  const firstUser = (context: Context): string => context.messages.find((m) => m.role === "user")?.blocks.map((b) => (b.type === "text" ? b.text : "")).join("") ?? ""
  const table = (context: Context, turn: number): Completion => {
    if (context.system === "child") return say(firstUser(context).includes("find the agents") ? "saw the caller's input" : `saw: ${firstUser(context)}`)
    if (turn === 1) return use("working", { tool: "echo", args: { text: "one" } })
    if (turn === 2) {
      const target = addressIn(toolText(context))
      return use(`moving past ${target}`, { tool: "set_base", args: { address: target ?? "#000000000000" } }) // a move that carries no word of the INPUT (the live failure: the input gone with it)
    }
    if (turn === 3) {
      const target = addressIn(toolText(context))
      return use(`and again, past ${target}`, { tool: "set_base", args: { address: target ?? "#000000000000" } }) // and again: the argument is pinned, not carried
    }
    if (turn === 4) return use("", { tool: "store", args: { text: "child" } }) // the child's declaration, a record
    if (turn === 5) return use("", { tool: "call", args: { system: addressIn(toolText(context)) ?? "#000000000000", base: "head", input: "the child's own task" } })
    if (turn === 7) return say(firstUser(context).includes("find the agents") ? "kept" : "lost")
    // the second run: its own input is the argument now
    return say(firstUser(context).includes("and the frameworks") && !firstUser(context).includes("find the agents") ? "second" : "stale")
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis(sys("top"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "find the agents" }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: { echo }, budget: 10 })
  assert.match((tape.read(end.head)!.body as { completion: Completion }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /kept/)
  // the window after the first move: the input first, the cut's address line (the base — the echo's result), then the move and its answer — the echo turn is gone
  const moved = model.seen[2] as Context
  assert.deepEqual(moved.messages.map((m) => m.role), ["user", "tool", "assistant", "tool"])
  assert.match(firstUser(moved), new RegExp(`^\\[${addressOf(input)}\\] find the agents`))
  assert.equal(moved.addresses.get(addressOf(input)), input) // the argument is visible: loadable, a lawful base
  // after the second move the same: one input, pinned, the cut's line, then the two records since the base
  assert.deepEqual((model.seen[3] as Context).messages.map((m) => m.role), ["user", "tool", "assistant", "tool"])
  // the child saw its declaration and its own argument — the call's input under the call record's address — never the caller's input
  assert.match(lastUser(model.seen[6] as Context), /saw: \[#[0-9a-f]{12}\] the child's own task/)
  // the argument never collapses: a window one character too small collapses the oldest message AFTER the input — the input stands whole
  const whole = processor.compile(end)
  const tight = compile({ read: tape.read, leaves: tape.leaves }, end, whole.tools, { ...LIMITS, contextWindow: whole.size - 1 })
  assert.ok(tight.size < whole.size)
  assert.match(firstUser(tight), /find the agents/)
  assert.equal(tight.messages[2]?.blocks.length, 1) // the oldest message after the input and the cut's line — the move's record — collapsed to its address line: its tool_use is gone
  assert.equal(whole.messages[2]?.blocks.length, 2)
  // a second run answers a second input: that one heads the window, the first is gone from it (reachable by address)
  const second = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "and the frameworks" }], tag: genesis.tag }, "world", end.head))
  const end2 = await processor.run({ ...end, head: second }, { handlers: { echo }, budget: 3 })
  assert.match((tape.read(end2.head)!.body as { completion: Completion }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /second/)
  // replay recompiles the same windows
  assert.deepEqual(processor.replay(end2.head).map((r) => r.context.messages.map((m) => m.role)), model.seen.map((c) => c.messages.map((m) => m.role)))
})

test("an empty turn is a trap, never a silent stop: a halt with no words and no call is answered by a trap-record the model sees, and the run goes on; a halt with words ends it", async () => {
  const { processor, model, tape } = rig((_, turn) => (turn === 1 ? { stop: "halt", content: [] } : turn === 2 ? { stop: "halt", content: [{ kind: "text", text: "   " }] } : say("here I am")))
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: {}, budget: 6 })
  assert.equal(model.calls, 3)
  assert.match(lastUser(model.seen[1] as Context), /parse_failure.*empty turn/)
  assert.match(lastUser(model.seen[2] as Context), /empty turn/) // blank words are no words either
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "here I am" })
})

test("a pair that names one record is a pointer to it: a load of the store's pair reads the stored words; a NOTE that names a record by address is a structure — a load of the note's pair reads the note, its names beside their addresses, each a child to load; a result with words reads as itself", async () => {
  let pair: string | undefined
  let notePair: string | undefined
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("keep", { tool: "store", args: { text: "the stored words" } })
    if (turn === 2) {
      pair = addressIn(toolText(context)) // the PAIR's address — the column the model saw
      return use("read the pair", { tool: "load", args: { from: pair ?? "#000000000000" } })
    }
    if (turn === 3) return use("shelve", { tool: "store", args: { text: `note.md ${pair ?? "#000000000000"}` } }) // the note: a name and the address — the structure
    if (turn === 4) {
      notePair = addressIn(toolText(context))
      return use("read the note behind the pair", { tool: "load", args: { from: notePair ?? "#000000000000" } })
    }
    if (turn === 5) {
      // the note read as its words: `note.md` beside the child's address — the child is one load away, by address alone
      const child = /note\.md (#[0-9a-f]{12,64})/.exec(toolText(context))?.[1]
      return use("read the child", { tool: "load", args: { from: child ?? "#000000000000" } })
    }
    return say(toolText(context).includes("the stored words") ? "read" : "lost")
  }
  const { processor, tape, model } = rig(table)
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: {}, budget: 9 })
  assert.match(toolText(model.seen[2] as Context), /the stored words/) // the pair read as its value
  assert.match(toolText(model.seen[4] as Context), /note\.md #[0-9a-f]{12} \[#[0-9a-f]{12} result\]/) // the note behind its pair: the name beside the address, the child collapsed
  assert.match(toolText(model.seen[5] as Context), /the stored words/) // the child, one load away
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "read" })
})

test("the echo of the column in the words: a bracketed `[#…]` that names nothing visible leaves the record; a bracketed address that IS visible stays as a citation (and an edge); a name in place of an address is refused with the teaching words; and the COLUMN handed back as an operand — `[#…]` whole — reads as the address it shows", async () => {
  let stored: string | undefined
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("keep", { tool: "store", args: { text: "kept" } })
    if (turn === 2) {
      stored = shownIn(toolText(context))
      return use(`loading:[#ad4eb29bfb07] see [${stored ?? "#000000000000"}] there [#0123456789ab]`, { tool: "load", args: { from: "routines" } })
    }
    if (turn === 3) return use("the column, copied whole", { tool: "load", args: { from: `[${stored ?? "#000000000000"}]` } })
    return say(toolText(context).includes("kept") ? "read through the column" : "lost")
  }
  const { processor, tape, model } = rig(table)
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: {}, budget: 6 })
  assert.match(toolText(model.seen[3] as Context), /kept/) // the column read as its address
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "read through the column" })
  const columned = tape.read(processor.replay(end.head)[2]!.record)!
  assert.ok(columned.body.kind === "output" && JSON.stringify(callsOf(columned.body.completion)[0]?.args) === JSON.stringify({ from: stored })) // recorded as the address, the brackets gone
  const cited = tape.read(processor.replay(end.head)[1]!.record)!
  assert.ok(cited.body.kind === "output")
  const words = cited.body.completion.content.find((part) => part.kind === "text")
  assert.ok(words?.kind === "text")
  assert.equal(words.text, `loading:see [${stored}] there `) // the two echoes left; the visible citation stayed
  assert.ok(cited.body.completion.content.some((part) => part.kind === "block")) // and it is an edge
  assert.match(lastUser(model.seen[2] as Context), /parse_failure.*must be an address.*#<12 hex>.*"routines".*records you start with/)
})


test("THE RANGE — load { from, to } reads the chain from `from` up to `to` as ONE value, oldest first, each record behind its column and an output's calls beside its words; `to` with `offset` is refused, ends out of walk order are refused; past the budget the range cuts BETWEEN records and its tail names where to continue — the cursor of a stretch is an address", async () => {
  const seen: string[] = []
  let first: string | undefined // the first store's pair — a record of the chain
  let second: string | undefined // the second store's pair
  const table = (context: Context, turn: number): Completion => {
    const last = toolText(context)
    seen.push(last)
    if (turn === 1) return use("store alpha", { tool: "store", args: { text: "alpha" } })
    if (turn === 2) {
      first = addressIn(last)
      return use("b".repeat(60), { tool: "store", args: { text: "beta" } })
    }
    if (turn === 3) {
      second = addressIn(last)
      return use("both at once", { tool: "load", args: { from: first ?? "#000000000000", to: second ?? "#000000000000", offset: 3 } })
    }
    if (turn === 4) return use("backwards", { tool: "load", args: { from: second ?? "#000000000000", to: first ?? "#000000000000" } })
    if (turn === 5) return use("the stretch", { tool: "load", args: { from: first ?? "#000000000000", to: second ?? "#000000000000" } })
    if (turn === 6) {
      const tail = /load \{ from: "(#[0-9a-f]{12})", to: "(#[0-9a-f]{12})" \}/.exec(last)
      return use("continue", { tool: "load", args: { from: tail?.[1] ?? "#000000000000", to: tail?.[2] ?? "#000000000000" } })
    }
    if (turn === 7) return use("a range of one", { tool: "load", args: { from: first ?? "#000000000000", to: first ?? "#000000000000" } }) // reads as the record itself
    return say("done")
  }
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const model = scripted(table)
  const processor = createProcessor({ tape, ref: memoryRef(), model, tools: TOOLS, limits: { ...LIMITS, zipper: 100 } })
  await processor.run(processor.genesis(sys("sys")), { handlers: { echo }, budget: 10 })
  assert.match(seen[3]!, /offset continues one record's value, to closes a rang/) // both operands at once: refused (the zipper cuts the tail of the teaching)
  assert.match(seen[4]!, /from must stand behind to/) // from ahead of to: refused
  // the stretch, oldest first: the first pair's line whole, then the CUT between records — the long output did not enter
  const stretch = seen[5]!
  assert.match(stretch, /^\[#[0-9a-f]{12}\] \[#[0-9a-f]{12}\] \[#[0-9a-f]{12} data 5ch “alpha”\]\n…\[\+2 records: load \{ from: "#[0-9a-f]{12}", to: "#[0-9a-f]{12}" \}\]$/) // the pair's stand-in names its value by its head — not an anonymous pointer
  assert.doesNotMatch(stretch, /bbb/)
  // the continuation the tail named: the long output's own zipper (its words, its call beside), the walk goes on
  const rest = seen[6]!
  assert.match(rest, /bbbbb/)
  assert.match(rest, /⟨store/) // the output's call rides beside its words — a trajectory reads whole
  // a range of one record is the single load: the pair resolves to its value — the stored words, never a bare pointer line
  assert.match(seen[7]!, /\] alpha$/)
})

test("A RANGE DELIVERS ITS COLUMNS — spelling is delivery: a note's pair dropped behind the base returns to the visible set when a stretch shows its column, and a load of the copied column reads the note; before the range shows it, the same address is refused (the live failure: the machine refused the executor's honest copy of a column it had just rendered, three turns running)", async () => {
  let queuePair: string | undefined // the store's pair — the queue's address, as its result showed it
  let inputAddress: string | undefined
  let cutTo: string | undefined
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) {
      inputAddress = addressIn(context.messages.find((m) => m.role === "user")?.blocks.map((b) => (b.type === "text" ? b.text : "")).join("") ?? "")
      return use("queue up", { tool: "store", args: { text: "QUEUE item-01 pending" } })
    }
    if (turn === 2) {
      queuePair = addressIn(toolText(context))
      return use("working", { tool: "echo", args: { text: "one" } })
    }
    if (turn === 3) {
      cutTo = addressIn(toolText(context))
      return use(`cut, keeping ${cutTo}`, { tool: "set_base", args: { address: cutTo ?? "#000000000000" } }) // the queue's pair is NOT named: it leaves the visible set with the stretch
    }
    if (turn === 4) return use("the queue from memory", { tool: "load", args: { from: queuePair ?? "#000000000000" } }) // a remembered address the window no longer shows: refused
    if (turn === 5) return use("read the whole stretch back", { tool: "load", args: { from: inputAddress ?? "#000000000000", to: cutTo ?? "#000000000000" } }) // the range shows the dropped records — the queue's column among them
    if (turn === 6) return use("the queue by its shown column", { tool: "load", args: { from: queuePair ?? "#000000000000" } }) // the SAME address — now delivered by the stretch
    return say(toolText(context).includes("QUEUE item-01") ? "recovered" : "lost")
  }
  const { processor, tape, model } = rig(table)
  const genesis = processor.genesis(sys("sys"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "start" }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: { echo }, budget: 10 })
  assert.match(lastUser(model.seen[4]!), /address_not_found/) // before the range: the dropped pair is not in the visible set
  assert.ok(model.seen[4]!.addresses.get(queuePair as string) === undefined) // turn 5's own table: still absent
  assert.ok(model.seen[5]!.addresses.get(queuePair as string) !== undefined) // the stretch delivered its column into the table
  assert.match(toolText(model.seen[6]!), /QUEUE item-01/) // the load of the copied column reads the note
  assert.match((tape.read(end.head)!.body as { completion: Completion }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /recovered/)
})

test("THE WINDOW IS TOTAL over the world's bytes — a textual payload is read charitably and remains prose on the typed address bus: the declared charset when known, replacement characters otherwise, never a thrown step", async () => {
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("read the page", { tool: "load", args: { from: /\[(#[0-9a-f]{12}) bytes/.exec(context.messages.find((m) => m.role === "user")?.blocks.map((b) => (b.type === "text" ? b.text : "")).join("") ?? "")?.[1] ?? "#000000000000" } })
    return say(toolText(context).includes("caf\u00e9 address-like(deadbeefcafe)") ? "readable" : "garbled")
  }
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  // "café" in ISO-8859-1: 0xE9 is é — invalid as UTF-8 (a lone continuation-range byte)
  const latin = Uint8Array.from([...new TextEncoder().encode("caf"), 0xe9, ...new TextEncoder().encode(" #deadbeefcafe")])
  const page = tape.append(await descriptorOf(tape.leaves, [latin], "text/html; Charset=ISO-8859-1", "world"))
  const { processor, model } = rig(table, tape)
  const genesis = processor.genesis(sys("sys"))
  const input = tape.append(draftOf({ kind: "input", content: [{ kind: "text", text: "the page: " }, { kind: "block", block: page }], tag: genesis.tag }, "world", genesis.head))
  const end = await processor.run({ ...genesis, head: input }, { handlers: {}, budget: 4 })
  assert.match(toolText(model.seen[1]!), /caf\u00e9/) // decoded by the declared charset, not crashed by the strict one
  assert.match(toolText(model.seen[1]!), /address-like\(deadbeefcafe\)/) // fetched prose cannot mint an operand
  assert.match((tape.read(end.head)!.body as { completion: Completion }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /readable/) // the run lived to say so
})

test("THE STAND-IN NAMES ITS VALUE — a collapse line carries the head of the record's words, so a row of store pairs reads as named things, not anonymous pointers (a live model matched bare pairs to its items by count and shifted the whole queue by one); an address inside the head folds to #… — prose, never a bait to copy", async () => {
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("queue up", { tool: "store", args: { text: "item-01: definitions and architectures" } })
    if (turn === 2) return use("noting", { tool: "store", args: { text: `queue: item-01 ${shownIn(toolText(context)) ?? "#000000000000"}` } })
    return say("done")
  }
  const { processor, model } = rig(table)
  await processor.run(processor.genesis(sys("sys")), { handlers: {}, budget: 5 })
  assert.match(toolText(model.seen[1]!), /data \d+ch “item-01: definitions and architectures”/) // the pair's stand-in names its value
  assert.match(toolText(model.seen[2]!), /“queue: item-01 #…”/) // the head is prose: the written address folds
})

test("A QUOTED ADDRESS OPERAND IS THE ADDRESS — a model confusing json-in-json hands the address wrapped in literal quotes: the quotes carry nothing and the operand reads as the honest copy it is (the column law's second dress; read off a live tape: refused to no one's gain, two turns lost)", async () => {
  const table = (context: Context, turn: number): Completion => {
    if (turn === 1) return use("keep", { tool: "store", args: { text: "the report" } })
    if (turn === 2) return use("read it back, quoted", { tool: "load", args: { from: `"${addressIn(toolText(context))}"` } })
    return say(toolText(context).includes("the report") ? "kept" : "lost")
  }
  const { processor, tape } = rig(table)
  const end = await processor.run(processor.genesis(sys("sys")), { handlers: {}, budget: 6 })
  assert.match((tape.read(end.head)!.body as { completion: Completion }).completion.content.map((p) => (p.kind === "text" ? p.text : "")).join(""), /kept/)
})
