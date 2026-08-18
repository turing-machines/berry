import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE, PROCESS_TYPE, sendAwaitsReply, sendProvenance, sendSenderOf } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { mapKeyFrom, headNameFrom, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { renderResult } from "../../mmi/result-render.ts"
import { isFault } from "../../core/fault.ts"
import { CHECKPOINT_OP, decodeToolDescriptor, foldMap, refoldMap, MAP_CHECKPOINT_KEY } from "../../core/store.ts"
import { foldTrajectoryUsage, readPassStamp } from "../../core/usage.ts"
import type { SystoolContract } from "../../core/contracts.ts"
import { foldWindow } from "../../core/window.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { compilePass } from "../../machine/compile.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { Carries } from "../../machine/carries.ts"
import { buildRedactor } from "../../composition/redactor.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }

class FakeModel implements Model {
  private readonly passes: ModelEvent[][]
  readonly contexts: ModelContext[] = []
  onGenerate: (() => Promise<void>) | undefined

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(_config: ModelConfig, context: ModelContext): AsyncIterable<ModelEvent> {
    this.contexts.push(context)
    const events = this.passes.shift() ?? []
    const hook = this.onGenerate
    return (async function* () {
      if (hook !== undefined) await hook()
      yield* events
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

/** §13.3: the child's standing prompt — the second-to-last pin of its
 * `context` declaration (prompt = [...refs, entry, note]). */
const bandEntryOf = (read: (id: BlockId) => Block | undefined, store: ReturnType<typeof foldMap>): BlockId | undefined => {
  const declared = store.get(mapKeyFrom("system"))
  if (declared === undefined) return undefined
  const block = read(declared.block)
  if (block === undefined) return undefined
  const message = decodeMessage(block.payload)
  if (message.role === "tool_call" || message.role === "tool_result") return undefined
  const pins = message.parts.flatMap((part) => (part.kind === "block" ? [part.block] : []))
  return pins[pins.length - 2]
}

const main = headNameFrom("main")

const rig = async (...passes: ModelEvent[][]) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const scripted: ModelEvent[][] = passes
  const model = new FakeModel(scripted)
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const state = async (head = main) => {
    const s = (await records.snapshot()).head(head)
    assert.ok(s !== undefined)
    return s
  }
  const enqueueUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    await records.commit({ blocks: [block], headChanges: [new Head(await state()).enqueue([block.id])] })
    return block
  }
  const trajectory = async (head = main) => {
    const at = await records.snapshot()
    const s = at.head(head)
    assert.ok(s !== undefined)
    const chain: Block[] = []
    let cursor: BlockId | undefined = s.tip
    while (cursor !== undefined) {
      const block = at.block(cursor)
      assert.ok(block !== undefined)
      chain.unshift(block)
      cursor = block.parents[0]
    }
    return chain
  }
  return { records, blobs, root, step, model, scripted, state, enqueueUser, trajectory }
}

test("§14.3 a dialed-off instruction DOES NOT EXIST: its call settles tool_ungranted instead of executing, and ATTENUATION IS MONOTONE — the head can never dial itself back on", async () => {
  const { records, step, trajectory, enqueueUser } = await rig(
    [call(0, "sys_store", { key: "tools/sys_run", value: false }), end],
    // The hidden instruction is called anyway (a hallucinated name) —
    // it must NOT execute: a dial that only trimmed the prompt was a
    // filter, never a right.
    [call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], input: "do it", name: "escapee" }), end],
    // The unhide, both spellings — a `true` and a clear — refuse: the
    // wider table lives on the caller's line.
    [call(0, "sys_store", { key: "tools/sys_run", value: true }), end],
    [call(0, "sys_store", { key: "tools/sys_run", value: null }), end],
    // Restating the hidden state stays lawful (idempotent narrowing).
    [call(0, "sys_store", { key: "tools/sys_run", value: false }), text("still narrow"), end],
  )
  await enqueueUser("narrow yourself")
  assert.equal((await step.run(main)).kind, "settled")
  const lastCall = async () => {
    const calls = (await trajectory()).filter((b) => (b.payload as { role?: string }).role === "tool_call")
    return calls.at(-1)!.payload as { targets?: unknown; fault?: { code?: string } }
  }
  await enqueueUser("try to spawn")
  assert.equal((await step.run(main)).kind, "settled")
  const escaped = await lastCall()
  assert.equal(escaped.targets, null, "the hidden instruction never admits")
  assert.equal(escaped.fault?.code, "tool_ungranted", "the call lands its teaching fault instead of executing")
  assert.equal((await records.snapshot()).head(headNameFrom("escapee")), undefined, "no head was born through a dialed-off instruction")
  await enqueueUser("unhide with true")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await lastCall()).fault?.code, "tool_dial_monotone")
  await enqueueUser("unhide with clear")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await lastCall()).fault?.code, "tool_dial_monotone")
  await enqueueUser("restate false")
  assert.equal((await step.run(main)).kind, "settled")
  assert.notEqual((await lastCall()).targets, null, "restating the narrow state is lawful")
})

test("§14.3 THE HELD TABLE narrows and only narrows: exact-set projection, dispatch honors it, widening and clearing refuse", async () => {
  const { step, trajectory, enqueueUser } = await rig(
    [call(0, "sys_store", { key: "table/held", value: ["sys_store", "sys_close"] }), end],
    [call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], input: "x" }), end], // outside the held set — must not execute
    [call(0, "sys_store", { key: "table/held", value: ["sys_store", "sys_close", "sys_run"] }), end], // widening
    [call(0, "sys_store", { key: "table/held", value: null }), end], // clearing a standing table
    [call(0, "sys_store", { key: "table/held", value: ["sys_close"] }), text("narrowed"), end], // narrowing further
  )
  const lastCall = async () => {
    const calls = (await trajectory()).filter((b) => (b.payload as { role?: string }).role === "tool_call")
    return calls.at(-1)!.payload as { targets?: unknown; fault?: { code?: string } }
  }
  await enqueueUser("hold the minimal table")
  assert.equal((await step.run(main)).kind, "settled")
  await enqueueUser("try the outside instruction")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await lastCall()).fault?.code, "tool_ungranted", "an instruction outside the held table does not exist")
  await enqueueUser("widen")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await lastCall()).fault?.code, "tool_dial_monotone", "widening is amplification")
  await enqueueUser("clear")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await lastCall()).fault?.code, "tool_dial_monotone", "clearing a standing table is amplification")
  await enqueueUser("narrow further")
  assert.equal((await step.run(main)).kind, "settled")
  assert.notEqual((await lastCall()).targets, null, "narrowing stays lawful")
})

test("§16.1/§7.3 a full pass: the delivery wraps the input, the assistant settles, the prefix dequeues", async () => {
  const { step, state, enqueueUser, trajectory } = await rig([text("Hello there."), end])
  const input = await enqueueUser("hi")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const after = await state()
  assert.deepEqual(after.inputQueue, [])
  const chain = await trajectory()
  const delivery = decodeMessage(chain[1]!.payload)
  assert.ok(delivery.role === "user" && delivery.parts[0]?.kind === "block" && delivery.parts[0].block === input.id)
  const assistant = decodeMessage(chain[2]!.payload)
  assert.ok(assistant.role === "assistant" && assistant.parts[0]?.kind === "text" && assistant.parts[0].text === "Hello there.")
})

test("§10.12/§16.3 an empty pass commits nothing and leaves the input queued", async () => {
  const { step, state, enqueueUser } = await rig([end])
  const input = await enqueueUser("hi")
  const before = await state()
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "empty")
  const after = await state()
  assert.equal(after.tip, before.tip)
  assert.deepEqual(after.inputQueue, [input.id])
})

test("§8.2 sys_store end-to-end: a literal value mints the content block with the call, and the entry folds to it", async () => {
  const { records, step, state, enqueueUser } = await rig([
    text("noting it"),
    call(0, "sys_store", { key: "notes/answer", value: "the answer" }),
    end,
  ])
  await enqueueUser("name your answer")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const at = await records.snapshot()
  const entry = foldMap((id) => at.block(id), (await state()).tip).get(mapKeyFrom("notes/answer"))
  assert.ok(entry !== undefined)
  const minted = at.block(entry.block)
  assert.ok(minted !== undefined, "the minted literal committed with its call")
  const message = decodeMessage(minted.payload)
  assert.ok(message.role === "assistant" && message.parts[0]?.kind === "text" && message.parts[0].text === "the answer")
})

test("§14.6 an inadmissible call commits with its exact fault and settles with the same fault, inert", async () => {
  const { step, enqueueUser, trajectory } = await rig([call(0, "sys_load", {}), end])
  await enqueueUser("read something")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const chain = await trajectory()
  const callBlock = decodeMessage(chain[chain.length - 2]!.payload)
  assert.ok(callBlock.role === "tool_call" && callBlock.targets === null && callBlock.fault.code === "key_missing")
  const result = decodeMessage(chain[chain.length - 1]!.payload)
  assert.ok(result.role === "tool_result" && result.status === "fault" && result.fault.code === "key_missing")
})

test("§14.6 an unlawful tool name settles inert with the observed name in the record — the record is the truth", async () => {
  const { step, enqueueUser, trajectory } = await rig([call(0, "Sys_Load", { key: "x" }), end])
  await enqueueUser("read it")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const chain = await trajectory()
  const callBlock = decodeMessage(chain[chain.length - 2]!.payload)
  assert.ok(callBlock.role === "tool_call" && callBlock.targets === null)
  assert.equal(callBlock.tool, "Sys_Load")
  assert.equal(callBlock.fault.code, "tool_name_invalid")
  const result = decodeMessage(chain[chain.length - 1]!.payload)
  assert.ok(result.role === "tool_result" && result.status === "fault" && result.fault.code === "tool_name_invalid")
})

test("§7.5 sys_send commits the source result and the target enqueue atomically", async () => {
  const { records, step, state, enqueueUser } = await rig([text("sending"), call(0, "sys_send", { to: "peer", value: "for peer" }), end])
  const peerRoot = msg({ role: "user", parts: [] })
  await records.commit({ blocks: [peerRoot], headChanges: [Head.create(headNameFrom("peer"), peerRoot.id)] })
  await enqueueUser("send it")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const peer = await state(headNameFrom("peer"))
  assert.equal(peer.inputQueue.length, 1)
  const at = await records.snapshot()
  const delivered = at.block(peer.inputQueue[0]!)
  assert.ok(delivered !== undefined)
  // §7.5 THE SENDER RIDES THE DELIVERY: the queue holds the machine-
  // minted envelope — the sender in provenance, the sent message one
  // block part inside. A bare block once left the receiver answering a
  // phoned-in request into its own chat.
  assert.equal(sendSenderOf(delivered.provenance), "main")
  assert.equal(sendAwaitsReply(delivered.provenance), true, "a fresh send is an ASK — the role default opens the return slot")
  const wrap = decodeMessage(delivered.payload)
  assert.ok(wrap.role === "user" && wrap.parts[0]?.kind === "block")
  const inner = at.block(wrap.parts[0].block)
  assert.ok(inner !== undefined)
  const message = decodeMessage(inner.payload)
  assert.ok(message.role === "assistant")
})

test('§7.5 THE ROLE IS AN ADDRESS: sys_send to "caller" resolves through the spawn note — the machine\'s own vocabulary read back as an address', async () => {
  // The witness: a live line delegated exactly as taught — to:
  // "caller" — and was refused head_unknown with nothing taught; the
  // caller heard an apology for a "failure" that was the reader
  // rejecting the system's own projection as an address.
  const { records, root, step, scripted, enqueueUser, state, trajectory } = await rig()
  scripted.push([call(0, "sys_run", { map: [{ key: "system", value: [root.id] }], name: "workers/w1", input: "serve" }), end])
  scripted.push([text("delegating"), call(0, "sys_send", { to: "caller", value: "build the site" }), end])
  await enqueueUser("spawn a worker")
  assert.equal((await step.run(main)).kind, "settled")
  const worker = headNameFrom("workers/w1")
  assert.equal((await step.run(worker)).kind, "settled")
  const mainState = await state()
  assert.equal(mainState.inputQueue.length, 1, "the delegation landed on the caller")
  const at = await records.snapshot()
  const delivered = at.block(mainState.inputQueue[0]!)
  assert.ok(delivered !== undefined)
  assert.equal(sendSenderOf(delivered.provenance), "workers/w1")
  const chain = await trajectory(worker)
  const result = decodeMessage(chain[chain.length - 1]!.payload)
  // the ack states what the system will see: the RESOLVED name, and
  // the entry's place in the served queue (§15.9 — a live voice line
  // announced delegated work finished while its ask sat queued)
  assert.ok(result.role === "tool_result" && result.status === "ok" && isJsonObject(result.extension["enqueued"]))
  assert.equal((result.extension["enqueued"] as { [k: string]: unknown })["head"], "main")
  assert.equal((result.extension["enqueued"] as { [k: string]: unknown })["queued"], 1)
})

test('§7.5/§17 Priors 3 a send to an unknown head teaches where names come from; "caller" without a note stays the refused literal', async () => {
  const { step, enqueueUser, trajectory } = await rig([text("sending"), call(0, "sys_send", { to: "caller", value: "hello" }), end])
  await enqueueUser("send it")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const last = decodeMessage(chain[chain.length - 1]!.payload)
  // main has no spawn note: the role word resolves to nothing and the
  // refusal teaches exact names without advertising an address this
  // head does not have.
  assert.ok(last.role === "tool_result" && last.status === "fault" && last.fault.code === "head_unknown")
  assert.ok(isJsonObject(last.fault.detail))
  const hint = String(last.fault.detail["hint"] ?? "")
  assert.ok(hint.includes("copy an exact name"), "the hint names the repair")
  assert.ok(!hint.includes('"caller"'), "a noteless head is not taught an address that resolves to nothing")
})

test("§7.1/§6.7 a send to a CLOSED line refuses teaching the one lawful ending — the sender's own words, never a retry", async () => {
  // Witnessed live: a caller hung up while the caller still worked;
  // the answer needed a stated road, not a mourned error.
  const { records, step, enqueueUser, trajectory } = await rig([call(0, "sys_send", { to: "gone", value: "news for the line" }), text("stating it here instead"), end])
  const goneRoot = msg({ role: "user", parts: [] })
  await records.commit({ blocks: [goneRoot], headChanges: [Head.create(headNameFrom("gone"), goneRoot.id)] })
  const gone = (await records.snapshot()).head(headNameFrom("gone"))
  assert.ok(gone !== undefined)
  await records.commit({ blocks: [], headChanges: [new Head(gone).advance(gone.tip, 0, [], true)] })
  await enqueueUser("report back")
  assert.equal((await step.run(main)).kind, "settled")
  const calls = (await trajectory()).filter((b) => (b.payload as { role?: string }).role === "tool_call")
  const last = calls.at(-1)!.payload as { targets?: unknown; fault?: { code?: string; detail?: { hint?: string } } }
  assert.equal(last.targets, null, "a send to a closed line never admits")
  assert.equal(last.fault?.code, "head_closed")
  assert.ok(String(last.fault?.detail?.hint ?? "").includes("own words"), "the hint states the lawful ending")
})

test("§7.5 THE ASKED ANSWER RETURNS: a head resting on an unanswered ask has its words delivered for it — an honest machine pair on the chain, the relay never awaits a reply", async () => {
  const { records, step, state, enqueueUser, trajectory } = await rig([text("here is the answer"), end])
  const peerRoot = msg({ role: "user", parts: [] })
  await records.commit({ blocks: [peerRoot], headChanges: [Head.create(headNameFrom("peer"), peerRoot.id)] })
  // The ask arrives as the machine would enqueue it: the peer's words
  // inside a reply-awaiting envelope.
  const asked = msg({ role: "assistant", parts: [{ kind: "text", text: "please answer me" }] })
  const envelope = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "block", block: asked.id }] }, provenance: sendProvenance("peer", true), parents: [asked.id] })
  const mainState = await state()
  await records.commit({ blocks: [asked, envelope], headChanges: [new Head(mainState).enqueue([envelope.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  const peer = await state(headNameFrom("peer"))
  assert.equal(peer.inputQueue.length, 1, "the resting words were delivered")
  const at = await records.snapshot()
  const relay = at.block(peer.inputQueue[0]!)
  assert.ok(relay !== undefined)
  assert.equal(sendSenderOf(relay.provenance), "main", "the relay wears the resting head as sender")
  assert.equal(sendAwaitsReply(relay.provenance), false, "a relay never awaits a reply — answer loops are unrepresentable")
  const wrapped = decodeMessage(relay.payload)
  assert.ok(wrapped.role === "user" && wrapped.parts[0]?.kind === "block")
  const words = at.block(wrapped.parts[0].block)
  assert.ok(words !== undefined)
  const spoken = decodeMessage(words.payload)
  assert.ok(spoken.role === "assistant" && spoken.parts[0]?.kind === "text" && spoken.parts[0].text === "here is the answer", "zero copies — the envelope links the words the head already wrote")
  // The chain carries the honest machine pair: the debt derivation sees
  // the call and clears; the model sees the delivery happened.
  const chain = await trajectory()
  const last = decodeMessage(chain[chain.length - 1]!.payload)
  assert.ok(last.role === "tool_result" && last.status === "ok" && (last.extension["enqueued"] as { head?: string }).head === "peer")
  const pair = decodeMessage(chain[chain.length - 2]!.payload)
  assert.ok(pair.role === "tool_call" && (pair.tool as string) === "sys_send" && pair.targets !== null)
  assert.equal(chain[chain.length - 2]!.provenance.kind, "machine")
  assert.equal((await state()).tip, chain[chain.length - 1]!.id, "the pair extends the chain — the tip is the relay's result")
})

test("§7.5 the model's own answer suppresses the relay; a one-way ask and a hung-up asker relay nothing", async () => {
  const { records, step, state, enqueueUser } = await rig(
    [call(0, "sys_send", { to: "peer", value: "my own answer" }), end],
    [text("resting now"), end],
    [text("resting again"), end],
  )
  const peerRoot = msg({ role: "user", parts: [] })
  await records.commit({ blocks: [peerRoot], headChanges: [Head.create(headNameFrom("peer"), peerRoot.id)] })
  const asked = msg({ role: "assistant", parts: [{ kind: "text", text: "please answer" }] })
  const envelope = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "block", block: asked.id }] }, provenance: sendProvenance("peer", true), parents: [asked.id] })
  await records.commit({ blocks: [asked, envelope], headChanges: [new Head(await state()).enqueue([envelope.id])] })
  assert.equal((await step.run(main)).kind, "settled") // the model answers itself mid-run
  assert.equal((await step.run(main)).kind, "settled") // then rests — the window holds its answer
  const peer = await state(headNameFrom("peer"))
  assert.equal(peer.inputQueue.length, 1, "exactly the model's own send — no second machine relay")
  // §7.5 the ROLE decides the default: this send answered a standing
  // ask, so it goes ONE-WAY — an answer's default return slot once
  // cost the answering head a polite thank-you pass nobody planned.
  const answered = (await records.snapshot()).block(peer.inputQueue[0]!)
  assert.ok(answered !== undefined)
  assert.equal(sendAwaitsReply(answered.provenance), false, "an answer opens no return slot by role default")
  // one-way ask: no debt, no relay
  const oneway = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "block", block: asked.id }] }, provenance: sendProvenance("peer", false), parents: [asked.id] })
  await records.commit({ blocks: [oneway], headChanges: [new Head(await state()).enqueue([oneway.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await state(headNameFrom("peer"))).inputQueue.length, 1, "a one-way send opened no return slot")
})

test("§6.7 a self-close commits its own success there", async () => {
  const { step, state, enqueueUser, trajectory } = await rig([call(0, "sys_close", { head: "main" }), end])
  await enqueueUser("finish")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const after = await state()
  assert.equal(after.status, "closed")
  const chain = await trajectory()
  const last = decodeMessage(chain[chain.length - 1]!.payload)
  assert.ok(last.role === "tool_result" && last.status === "ok" && last.extension["closed"] === "main")
})

test("§13.3 sys_run branches a Head whose window is empty and whose entry stands bound", async () => {
  const { records, root, step, scripted, enqueueUser } = await rig()
  scripted.push([call(0, "sys_run", { map: [{ key: "system", value: [root.id] }], name: "workers/w1", input: root.id }), end])
  await enqueueUser("spawn a worker")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const at = await records.snapshot()
  const worker = at.head(headNameFrom("workers/w1"))
  assert.ok(worker !== undefined && worker.status === "open")
  assert.equal(worker.inputQueue.length, 1)
  const reader = (id: BlockId) => at.block(id)
  const store = foldMap(reader, worker.tip)
  assert.ok(bandEntryOf(reader, store) !== undefined)
  const note = store.get(mapKeyFrom("head"))
  assert.ok(note !== undefined)
  const noteMessage = decodeMessage(at.block(note.block)!.payload)
  assert.ok(noteMessage.role === "system" && noteMessage.parts[0]?.kind === "json" && isJsonObject(noteMessage.parts[0].value))
  // §13.3/§6.7: the default lifecycle is one-shot and the note states
  // its ending law — the machine performs it, so no worker plans a
  // close "next step" that never comes
  assert.ok(String(noteMessage.parts[0].value["ending"]).includes("your rest is RETURN"))
  // §13.3/§7.5 WORDS ARE THE SPEAKER'S OWN: the note carries NO
  // standing reply road — an answer road is a property of an ASK,
  // stated once on the reply-awaiting delivery itself. A static
  // `reply → caller` was a second rendering of that concept, wrong
  // for every head whose asks arrive from elsewhere: a voice line
  // obeyed it over its own law and reported the caller's greeting to
  // its caller as "The user said: …", and the caller heard two
  // greetings — the caller's polite answer relayed back and spoken.
  assert.equal(noteMessage.parts[0].value["reply"], undefined, "the spawn note states no standing reply road — the road rides each ask")
  const boundary = store.get(mapKeyFrom("window/after"))
  assert.ok(boundary?.block !== undefined)
  const window = foldWindow(reader, worker.tip, { block: boundary.block, establishedBy: boundary.result }, undefined).blocks
  assert.deepEqual(window, []) // the creation site never enters Window
})

test("§14.4 a user-tool call missing a declared-required field settles inert with the field's own declaration", async () => {
  const { root, step, scripted, enqueueUser, trajectory } = await rig()
  const descriptor = {
    description: "look things up",
    input: { type: "object", properties: { q: { type: "string", description: "the query" } }, required: ["q"] },
    body: root.id as string,
  }
  // the first pass declares the tool through the real fold; the second
  // calls it with the required field forgotten
  scripted.push(
    [call(0, "sys_store", { key: "tools/lookup", value: descriptor }), end],
    [call(0, "lookup", { n: 3 }), end],
  )
  await enqueueUser("store it")
  assert.equal((await step.run(main)).kind, "settled")
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const callBlock = chain.find((b) => {
    const p = b.payload as { role?: string; tool?: string }
    return p.role === "tool_call" && p.tool === "lookup"
  })
  assert.ok(callBlock !== undefined)
  const payload = callBlock.payload as { fault?: { code: string; detail: { received: string[]; missing: { [k: string]: string } } } }
  assert.equal(payload.fault?.code, "tool_input_invalid") // answered from the descriptor, no engine ran
  assert.deepEqual(payload.fault?.detail.received, ["n"]) // the machine states what arrived
  assert.equal(payload.fault?.detail.missing["q"], "string — the query") // and the forgotten field's declaration
})

test("§11.16 the composed context passes the redactor: a block a value leaked into projects its mark", async () => {
  const key = "8d0c60222647abfe1d1d5b3ce7c84cc5e6ee8a30" // the live tape's exact leak
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  // the poison stands on the trajectory already — healing must be a reading
  const root = msg({ role: "user", parts: [{ kind: "text", text: `env said: SERPER_API_KEY=${key}` }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const contexts: string[] = []
  const model: Model = {
    generate: (_config, context) => {
      contexts.push(JSON.stringify(context))
      return (async function* () {
        yield text("noted")
        yield end
      })()
    },
  }
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    redact: buildRedactor({ SERPER_API_KEY: key }),
  })
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  const input = msg({ role: "user", parts: [{ kind: "text", text: "check" }] })
  await records.commit({ blocks: [input], headChanges: [new Head(state).enqueue([input.id])] })
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const sent = contexts[0]
  assert.ok(sent !== undefined)
  assert.ok(!sent.includes(key)) // the value never leaves for a provider again
  assert.ok(sent.includes("[SERPER_API_KEY: 40 chars redacted]")) // evidence, not absence
})

test("§16.2 the fence: an interrupt during generation makes the settlement stop silently", async () => {
  const { records, step, model, state, enqueueUser } = await rig([text("too late"), end])
  const input = await enqueueUser("hi")
  // a caused interrupt: the epoch fence bumps while the queue stands
  // (§7.7 — a bare one would flush it as the user's cancel)
  const cause = msg({ role: "user", parts: [{ kind: "text", text: "meanwhile" }] })
  model.onGenerate = async () => {
    await records.commit({ blocks: [cause], headChanges: [new Head(await state()).interrupt(cause.id)] })
  }
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "fence-lost")
  const after = await state()
  assert.deepEqual(after.inputQueue, [input.id, cause.id]) // the step consumed nothing
})

class SeeingModel implements Model {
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

test("§10.15 the carry returns while the window still ends with the exchange that minted it, and only then", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const model = new SeeingModel([
    [call(0, "sys_store", { key: "memory/x", value: 1 }), { kind: "end", carry: { reasoning: "the plan" }, usage: null } as ModelEvent],
    [text("done"), end],
    [text("later"), end],
  ])
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    carries: new Carries(),
  })
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(main)).kind, "settled") // the continuation
  assert.deepEqual(model.contexts[1]?.carry, { reasoning: "the plan" }) // §10.15: keyed to the minted calls, returned on recomposition
  await enqueueUser("more")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal(model.contexts[2]?.carry, null) // the assistant settled; the window no longer ends with that exchange
})

test("§10.3 the blob target of the sys_load being continued materializes; history returns to the descriptor", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const bytes = new TextEncoder().encode("the file's own text")
  const blob = await blobs.put(bytes)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: bytes.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [descriptor], headChanges: [] })
  const model = new SeeingModel([
    [call(0, "sys_load", { block: descriptor.id }), end],
    [text("read it"), end],
    [text("later"), end],
  ])
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  await enqueueUser("read the file")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(main)).kind, "settled") // the continuation sees the bytes
  assert.ok(JSON.stringify(model.contexts[1]?.window).includes("the file's own text"))
  await enqueueUser("next")
  assert.equal((await step.run(main)).kind, "settled")
  const historic = JSON.stringify(model.contexts[2]?.window)
  assert.ok(!historic.includes("the file's own text")) // descriptor form again (§10.3)
  assert.ok(historic.includes("text/plain")) // the compact preview still names it
})

test("§17.3 a granted contract without its handler refuses composition — never a projected tool that dispatches ungranted", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const { sys_load: _dropped, ...partial } = SYSTOOL_HANDLERS
  assert.throws(
    () => new Step({ records, blobs, model: new FakeModel([]), config, table: SystoolTable.build(new Set()), handlers: partial }),
    (e: unknown) => isFault(e) && e.fault.code === "systool_handler_missing",
  )
})

/** A hung SDK read: yields once, then a pending promise that rejects
 * only on the request's own abort — the exact shape of a wedged
 * provider stream. */

test("§10.15 the carry keys to the newest batch: two consecutive call-only passes each return their own carry", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const model = new SeeingModel([
    [call(0, "sys_store", { key: "memory/a", value: 1 }), { kind: "end", carry: { reasoning: "first plan" }, usage: null } as ModelEvent],
    [call(0, "sys_store", { key: "memory/b", value: 2 }), { kind: "end", carry: { reasoning: "second plan" }, usage: null } as ModelEvent],
    [text("done"), end],
  ])
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    carries: new Carries(),
  })
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(main)).kind, "settled") // continues the first batch
  assert.equal((await step.run(main)).kind, "settled") // continues the second
  assert.deepEqual(model.contexts[1]?.carry, { reasoning: "first plan" })
  // the trailing walk stops where a result answers the previous batch —
  // the older pass's carry never returns for the newer pass
  assert.deepEqual(model.contexts[2]?.carry, { reasoning: "second plan" })
})

test("§14.7/§8.2 a failed barrier terminalizes its dependents without execution", async () => {
  const blobs = new MemoryBlobs()
  const inner = new MemoryRecords(blobs)
  let raced = false
  const records: RecordStore = {
    line: inner.line,
    snapshot: () => inner.snapshot(),
    commit: async (change) => {
      // a competing instance wins the name between admission and settlement
      if (!raced && change.headChanges.some((c) => (c.name as string) === "workers/w" && c.expect === null)) {
        raced = true
        const s = (await inner.snapshot()).head(main)
        assert.ok(s !== undefined)
        await inner.commit({ blocks: [], headChanges: [Head.create(headNameFrom("workers/w"), s.tip)] })
      }
      return inner.commit(change)
    },
  }
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const model = new FakeModel([
    [call(0, "sys_run", { name: "workers/w", value: root.id }), call(1, "sys_send", { to: "workers/w", value: root.id }), end],
  ])
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "spawn and send" }] })
  const before = (await records.snapshot()).head(main)
  assert.ok(before !== undefined)
  await records.commit({ blocks: [input], headChanges: [new Head(before).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal(raced, true)

  const at = await inner.snapshot()
  const tip = at.head(main)
  assert.ok(tip !== undefined)
  const chain: Block[] = []
  let cursor: BlockId | undefined = tip.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    assert.ok(block !== undefined)
    chain.unshift(block)
    cursor = block.parents[0]
  }
  const runCall = chain.find((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_call" && (m.tool as string) === "sys_run"
  })
  assert.ok(runCall !== undefined)
  const results = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" ? [m] : []
  })
  // §14.15: the refused settlement settled as the barrier's own fault
  const runResult = results.find((r) => r.call === runCall.id)
  assert.ok(runResult !== undefined && runResult.status === "fault")
  assert.equal(runResult.status === "fault" ? runResult.fault.code : "", "head_name_reused")
  // §14.7: the dependent settled barrier_failed naming the barrier — its handler never ran
  const sendResult = results.find((r) => r.call !== runCall.id)
  assert.ok(sendResult !== undefined && sendResult.status === "fault")
  assert.ok(sendResult.status === "fault")
  assert.equal(sendResult.fault.code, "barrier_failed")
  assert.ok(isJsonObject(sendResult.fault.detail))
  assert.equal(sendResult.fault.detail["barrier"], runCall.id)
  assert.equal(sendResult.fault.detail["code"], "head_name_reused")
  const worker = at.head(headNameFrom("workers/w"))
  assert.ok(worker !== undefined)
  assert.deepEqual(worker.inputQueue, []) // no enqueue: the sys_send handler never executed
})

test("§10.3 a text attachment materializes for the pass answering it — a text-only model reads the file", async () => {
  const { records, blobs } = await rig()
  const bytes = new TextEncoder().encode("the attached file's own text")
  const blob = await blobs.put(bytes)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: bytes.byteLength },
    provenance: { kind: "adapter", data: { via: "http", name: "notes.txt" } },
    parents: [],
  })
  const message = msg(
    { role: "user", parts: [{ kind: "text", text: "summarize the file" }, { kind: "block", block: descriptor.id }] },
    [descriptor.id],
  )
  await records.commit({ blocks: [descriptor, message], headChanges: [] })
  const model = new SeeingModel([[text("read it"), end]]) // no modalities declared: a text-only model
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const s = (await records.snapshot()).head(main)
  assert.ok(s !== undefined)
  await records.commit({ blocks: [], headChanges: [new Head(s).enqueue([message.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  const composed = JSON.stringify(model.contexts[0])
  assert.ok(composed.includes("the attached file's own text")) // §10.3: UTF-8 blob content is text, modalities notwithstanding
  assert.ok(composed.includes("notes.txt")) // beside the compact reference, never replacing it
})

test("§17.3 a granted contract without its admitter refuses composition — never a tool whose every call settles tool_unknown", () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const phantom: SystoolContract = { name: toolNameFrom("sys_phantom"), description: "", input: {}, pins: [], success: "ok", requires: null }
  const table = {
    contracts: () => [...SystoolTable.build(new Set()).contracts(), phantom],
  } as unknown as SystoolTable
  const handlers = { ...SYSTOOL_HANDLERS, sys_phantom: SYSTOOL_HANDLERS["sys_load"]! }
  assert.throws(
    () => new Step({ records, blobs, model: new FakeModel([]), config, table, handlers }),
    (e: unknown) => isFault(e) && e.fault.code === "systool_admitter_missing",
  )
})

test("§8.3 one output is a SET: a load emitted before the store that mints its key resolves through the whole batch", async () => {
  const { step, enqueueUser, trajectory } = await rig([
    text("making the note"),
    call(0, "sys_load", { key: "notes/echo" }), // emitted BEFORE the store that mints the key
    call(1, "sys_store", { key: "notes/echo", value: "the echo implementation" }),
    end,
  ])
  await enqueueUser("make the note")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const chain = await trajectory()
  const results = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" ? [m] : []
  })
  assert.deepEqual(results.map((r) => r.status), ["ok", "ok"], "emission order carried a protocol the set admission was built to erase")
})

test("§8.3/§14.13 one pointer vocabulary in the set: a graph:<key> emitted before the store that mints the key resolves through the whole batch", async () => {
  // The class: the explicit pointer spelling once recoded key_unknown
  // into a pointer-only fault, so graph:<key> waited on nothing while
  // the bare key resolved — emission order carried a protocol for one
  // spelling of the same address.
  const { step, enqueueUser, trajectory } = await rig([
    text("sending the note"),
    call(0, "sys_send", { to: "main", value: "graph:notes/echo" }), // emitted BEFORE the store that mints the key
    call(1, "sys_store", { key: "notes/echo", value: "the echo text" }),
    end,
  ])
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const results = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" ? [m] : []
  })
  assert.deepEqual(results.map((r) => r.status), ["ok", "ok"], "the explicit pointer must resolve exactly as the bare key does")
})

test("§8.3 a key only a faulted call would mint never resolves — the dependent keeps its truthful refusal", async () => {
  const { step, enqueueUser, trajectory } = await rig([
    text("content"),
    call(0, "sys_load", { key: "notes/echo" }),
    call(1, "sys_store", { key: "NOT A KEY" }), // inert at admission — predicts nothing
    end,
  ])
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const results = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" && m.status !== "ok" ? [m] : []
  })
  const codes = results.map((r) => r.fault.code).sort()
  assert.ok(codes.includes("key_unknown"), "the dependent must not resolve through a prediction that never stood")
})

test("§14.1 the one-call tool: the descriptor's body carries the program; the door mints both blocks and the ack names the wired body", async () => {
  const program = "#!/usr/bin/env node\nprocess.stdout.write('hi')"
  const { records, step, state, enqueueUser, trajectory } = await rig([
    text("making the tool"),
    call(0, "sys_store", { key: "tools/hi", value: { description: "says hi", body: program } }),
    end,
  ])
  await enqueueUser("make hi")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const result = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" && m.status === "ok" ? [m] : []
  })[0]
  assert.ok(result !== undefined)
  const record = result.extension["store"]
  assert.ok(isJsonObject(record) && typeof record["block"] === "string")
  const at = await records.snapshot()
  const descriptor = decodeToolDescriptor(at.block(record["block"] as BlockId) as Block)
  const body = at.block(descriptor.body)
  assert.ok(body !== undefined, "the minted body committed with the call")
  const bodyMessage = decodeMessage(body.payload)
  assert.ok(bodyMessage.role === "assistant" && bodyMessage.parts[0]?.kind === "text" && bodyMessage.parts[0].text === program)
  // §14.6/§17.6: the stored result is the exact field; the previews the
  // ack must state derive at projection, never as a stored copy
  assert.equal(result.extension["target"], undefined)
  const ack = renderResult((id) => at.block(id), result)
  assert.ok(isJsonObject(ack) && isJsonObject(ack["store"]))
  const ackBody = ack["store"]["body"]
  assert.ok(isJsonObject(ackBody) && isJsonObject(ackBody["preview"]))
  assert.ok(String((ackBody["preview"] as { program?: string })["program"]).startsWith("#!"), "the ack states the wired body's program verdict")
  const entry = foldMap((id) => at.block(id), (await state()).tip).get(mapKeyFrom("tools/hi"))
  assert.equal(entry?.block, record["block"])
})

test("§14.1 create and run in ONE output: the store mints the tool, sys_run on its key runs the IMPLEMENTATION", async () => {
  const prompt = "You are a research agent."
  const { step, records, enqueueUser } = await rig([
    text("building and launching"),
    call(0, "sys_store", { key: "tools/agent", value: { description: "d", body: prompt } }),
    call(1, "sys_run", { map: [{ key: "system", value: ["tools/agent"] }], name: "worker", input: "go" }),
    end,
  ])
  await enqueueUser("make an agent and run it")
  assert.equal((await step.run(main)).kind, "settled")
  const at = await records.snapshot()
  const worker = at.head(headNameFrom("worker"))
  assert.ok(worker !== undefined && worker.status === "open")
  const entry = bandEntryOf((id) => at.block(id), foldMap((id) => at.block(id), worker.tip))
  assert.ok(entry !== undefined)
  const standing = decodeMessage(at.block(entry)!.payload)
  assert.ok(
    standing.role === "assistant" && standing.parts[0]?.kind === "text" && standing.parts[0].text === prompt,
    "the worker stands on the tool's implementation, never on the descriptor metadata",
  )
})

test("§13.3 the mirror clear: a spawned head never inherits a tool whose implementation is its own entry — the alias twin clears with it", async () => {
  const prompt = "You are a research agent."
  const rigged = await rig([
    text("declaring"),
    call(0, "sys_store", { key: "tools/agent", value: { description: "d", body: prompt } }),
    end,
  ])
  await rigged.enqueueUser("make it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at1 = await rigged.records.snapshot()
  const declared = foldMap((id) => at1.block(id), (await rigged.state()).tip).get(mapKeyFrom("tools/agent"))
  assert.ok(declared !== undefined)
  const body = decodeToolDescriptor(at1.block(declared.block) as Block).body
  rigged.scripted.push([
    text("aliasing and running"),
    call(0, "sys_store", { key: "tools/twin", value: { description: "alias", body: body as string } }),
    call(1, "sys_run", { map: [{ key: "system", value: ["tools/agent"] }], name: "worker", input: "go" }),
    end,
  ])
  await rigged.enqueueUser("alias it and run it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at2 = await rigged.records.snapshot()
  const worker = at2.head(headNameFrom("worker"))
  assert.ok(worker !== undefined)
  const workerStore = foldMap((id) => at2.block(id), worker.tip)
  assert.equal(workerStore.get(mapKeyFrom("tools/agent")), undefined, "a live run head saw itself in its own table and called itself")
  assert.equal(workerStore.get(mapKeyFrom("tools/twin")), undefined, "an alias twin under another name is the same mirror")
  assert.equal(bandEntryOf((id) => at2.block(id), workerStore), body)
  const mainStore = foldMap((id) => at2.block(id), (await rigged.state()).tip)
  assert.ok(mainStore.get(mapKeyFrom("tools/agent")) !== undefined, "the caller keeps its tools — the clear is the branch's")
  assert.ok(mainStore.get(mapKeyFrom("tools/twin")) !== undefined)
})

test("§6.7 the closure delivers along the link: a spawned head's self-close hands its last word to the caller", async () => {
  const { records, step, state, enqueueUser } = await rig(
    [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], name: "worker", input: "do it" }), end],
    [text("the final report"), call(0, "sys_close", { head: "worker" }), end],
  )
  await enqueueUser("spawn and wait")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(headNameFrom("worker"))).kind, "settled")
  const at = await records.snapshot()
  const worker = at.head(headNameFrom("worker"))
  assert.ok(worker !== undefined && worker.status === "closed")
  const queue = (await state()).inputQueue
  assert.equal(queue.length, 1, "the death was delivered, never silent")
  const evidence = decodeMessage(at.block(queue[0] as BlockId)!.payload)
  assert.ok(evidence.role === "user")
  assert.deepEqual(evidence.parts[0], { kind: "json", value: { closed: "worker" } })
  const pinned = evidence.parts[1]
  assert.ok(pinned !== undefined && pinned.kind === "block")
  const lastWord = decodeMessage(at.block(pinned.block)!.payload)
  assert.ok(
    lastWord.role === "assistant" && lastWord.parts[0]?.kind === "text" && lastWord.parts[0].text === "the final report",
    "the pinned last word is what the head said before closing — the return value is the tip, never a copy",
  )
})

test("§6.7 the last word is never a delivery: a call-only closing pass delivers the head's report, not the nudge that asked", async () => {
  // the live record: a driven worker's closing pass consumed "close now"
  // and emitted only the sys_close call — parents[0] of the closing call
  // was the wrap of that very nudge, and the caller, handed its own
  // words back, hunted the filesystem for the report standing one block
  // behind the pin
  const { records, step, state, enqueueUser } = await rig(
    [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], name: "worker", input: "do it" }), end],
    [call(0, "sys_store", { key: "notes/progress", value: "working" }), text("the standing report"), end],
    [call(0, "sys_close", { head: "worker" }), end],
  )
  await enqueueUser("spawn and wait")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(headNameFrom("worker"))).kind, "settled") // the report pass — its call keeps the one-shot open
  const worker = (await records.snapshot()).head(headNameFrom("worker"))
  assert.ok(worker !== undefined)
  const nudge = msg({ role: "user", parts: [{ kind: "text", text: "close now" }] })
  await records.commit({ blocks: [nudge], headChanges: [new Head(worker).enqueue([nudge.id])] })
  assert.equal((await step.run(headNameFrom("worker"))).kind, "settled") // delivery ← sys_close, no text
  const at = await records.snapshot()
  const queue = (await state()).inputQueue
  assert.equal(queue.length, 1, "the death was delivered")
  const evidence = decodeMessage(at.block(queue[0] as BlockId)!.payload)
  assert.ok(evidence.role === "user" && evidence.parts[1]?.kind === "block")
  const lastWord = decodeMessage(at.block(evidence.parts[1].block)!.payload)
  assert.ok(!JSON.stringify(lastWord).includes("close now"), "the pin walks past the closing pass's own delivery wraps — the caller is never handed its own nudge back")
  assert.notEqual(lastWord.role, "user", "the delivered word is the head's OWN last block, standing before the nudge")
})

test("§13.3 a spawned head is one-shot by default: the first call-free pass IS the ending — closed and delivered in one settlement", async () => {
  // three live lines ended with a finished report asleep in an open head
  // and a caller waiting on nothing — the two-act ending died here
  const { records, step, state, enqueueUser } = await rig(
    [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], name: "workers/os", input: "do it" }), end],
    [call(0, "sys_store", { key: "notes/progress", value: "working" }), end],
    [text("the finished answer"), end],
  )
  await enqueueUser("spawn and wait")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(headNameFrom("workers/os"))).kind, "settled")
  const mid = (await records.snapshot()).head(headNameFrom("workers/os"))
  assert.ok(mid !== undefined && mid.status === "open", "a pass WITH calls continues the work")
  assert.equal((await step.run(headNameFrom("workers/os"))).kind, "settled")
  const at = await records.snapshot()
  const worker = at.head(headNameFrom("workers/os"))
  assert.ok(worker !== undefined && worker.status === "closed", "answering IS the ending — no zombie report")
  const queue = (await state()).inputQueue
  assert.equal(queue.length, 1, "the ending was delivered, never silent")
  const evidence = decodeMessage(at.block(queue[0] as BlockId)!.payload)
  assert.ok(evidence.role === "user" && evidence.parts[1]?.kind === "block")
  const lastWord = decodeMessage(at.block(evidence.parts[1].block)!.payload)
  assert.ok(lastWord.role === "assistant" && lastWord.parts[0]?.kind === "text" && lastWord.parts[0].text === "the finished answer")
})

test("§13.3 wait: true keeps the head open — words are sleep, not an ending, and nothing delivers", async () => {
  const { records, step, state, enqueueUser } = await rig(
    [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["You serve."] }], name: "workers/d", input: "hi", wait: true }), end],
    [text("at your service"), end],
  )
  await enqueueUser("spawn a service")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(headNameFrom("workers/d"))).kind, "settled")
  const at = await records.snapshot()
  const worker = at.head(headNameFrom("workers/d"))
  assert.ok(worker !== undefined && worker.status === "open", "a daemon sleeps instead of ending")
  assert.equal((await state()).inputQueue.length, 0, "no closure delivered — the daemon lives")
  const store = foldMap((id) => at.block(id), worker.tip)
  const note = store.get(mapKeyFrom("head"))
  assert.ok(note !== undefined)
  const value = decodeMessage(at.block(note.block)!.payload)
  assert.ok(value.role === "system" && value.parts[0]?.kind === "json" && isJsonObject(value.parts[0].value))
  assert.equal(value.parts[0].value["wait"], true) // the note is the one durable truth of the lifecycle
  assert.ok(String(value.parts[0].value["ending"]).includes("your rest is WAIT"))
})

test("§6.7 a foreign close delivers too, and clearing the head note is unlink — the closure then tells nobody", async () => {
  const { records, step, state, enqueueUser } = await rig(
    [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], name: "workers/a", input: "go" }), end],
    [text("closing it"), call(0, "sys_close", { head: "workers/a" }), end],
    [text("spawning two"), call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], name: "workers/b", input: "go" }), end],
    [call(0, "sys_store", { key: "head", value: null }), call(1, "sys_close", { head: "workers/b" }), end],
  )
  await enqueueUser("spawn a")
  assert.equal((await step.run(main)).kind, "settled")
  await enqueueUser("close a")
  assert.equal((await step.run(main)).kind, "settled")
  const afterForeign = await state()
  assert.equal(afterForeign.inputQueue.length, 1, "the caller closed it and still received the last word")
  const at1 = await records.snapshot()
  const evidence = decodeMessage(at1.block(afterForeign.inputQueue[0] as BlockId)!.payload)
  assert.ok(evidence.role === "user" && evidence.parts[0]?.kind === "json")
  assert.deepEqual(evidence.parts[0].value, { closed: "workers/a" })
  // unlink: workers/b clears its note, then self-closes — silence
  assert.equal((await step.run(main)).kind, "settled") // spawn b (consumes the queued evidence too)
  assert.equal((await step.run(headNameFrom("workers/b"))).kind, "settled")
  const at2 = await records.snapshot()
  assert.equal(at2.head(headNameFrom("workers/b"))?.status, "closed")
  assert.equal((await state()).inputQueue.length, 0, "an unlinked closure delivers nothing")
})

test("§10.9 a live spawned head stands in the RUNS region and leaves with its close — the record is the ledger, never a stored list", async () => {
  // a live caller hand-kept a sys_store ledger of the four research
  // lines it had launched, bookkeeping the record already held
  const { step, model, enqueueUser } = await rig(
    [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], name: "worker", input: "go" }), end],
    [text("watching"), end],
    [text("the answer"), end],
    [text("received"), end],
  )
  await enqueueUser("spawn")
  assert.equal((await step.run(main)).kind, "settled")
  await enqueueUser("how is it going?")
  assert.equal((await step.run(main)).kind, "settled")
  const during = JSON.stringify(model.contexts.at(-1)?.system ?? [])
  assert.ok(during.includes("RUNS") && during.includes("worker — LIVE"), "the live spawned head is stated where the caller looks")
  assert.equal((await step.run(headNameFrom("worker"))).kind, "settled") // one-shot: answering IS the ending
  assert.equal((await step.run(main)).kind, "settled") // reads the delivered last word
  const after = JSON.stringify(model.contexts.at(-1)?.system ?? [])
  assert.ok(!after.includes("RUNS"), "a closed head leaves the region in the same truth that delivered its word")
})

test("§10.9 the note is the link for the region too: a live head that cleared its head note stands on nobody's RUNS region", async () => {
  const { step, model, enqueueUser } = await rig(
    [text("spawning"), call(0, "sys_run", { map: [{ key: "system", value: ["You serve."] }], name: "svc", input: "hi", wait: true }), end],
    [call(0, "sys_store", { key: "head", value: null }), end],
    [text("checking"), end],
  )
  await enqueueUser("spawn a service")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(headNameFrom("svc"))).kind, "settled") // svc unlinks itself and stays open
  await enqueueUser("who is mine?")
  assert.equal((await step.run(main)).kind, "settled")
  const composed = JSON.stringify(model.contexts.at(-1)?.system ?? [])
  assert.ok(!composed.includes("RUNS"), "an unlinked head is nobody's — the note IS the link, for the region as for the closure")
})

test("§15.5 the one-call agent: sys_run with task text mints the first input; the entry's preview rides the ack", async () => {
  const { step, records, enqueueUser } = await rig([
    text("spawning"),
    call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker head."] }], name: "worker", input: "do the first thing" }),
    end,
  ])
  await enqueueUser("make a worker")
  assert.equal((await step.run(main)).kind, "settled")
  const at = await records.snapshot()
  const worker = at.head(headNameFrom("worker"))
  assert.ok(worker !== undefined && worker.status === "open")
  assert.equal(worker.inputQueue.length, 1, "the task text landed as the first input")
  const task = at.block(worker.inputQueue[0] as BlockId)
  assert.ok(task !== undefined)
  const message = decodeMessage(task.payload)
  assert.ok(message.role === "user" && message.parts[0]?.kind === "text" && message.parts[0].text === "do the first thing")
})

test("§14.6 the store ack states the target's preview — an entry aimed at the user's own message is visible in one pass", async () => {
  const rigged = await rig()
  const input = await rigged.enqueueUser("hello there")
  rigged.scripted.push([text("naming it"), call(0, "sys_store", { key: "notes/tool", value: input.id }), end])
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const chain = await rigged.trajectory()
  const result = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" && m.status === "ok" ? [m] : []
  })[0]
  assert.ok(result !== undefined)
  assert.equal(result.extension["target"], undefined) // §14.6/§17.6: no stored copy of a derivable fact
  const at = await rigged.records.snapshot()
  const ack = renderResult((id) => at.block(id), result)
  assert.ok(isJsonObject(ack) && isJsonObject(ack["store"]))
  const preview = ack["store"]["preview"]
  assert.ok(isJsonObject(preview) && preview["role"] === "user", "the ack must state it wired a USER message — six passes died without this")
})

test("§15.2 no implicit operand: a store without value settles value_missing — deixis is dead, the refusal teaches the parameter", async () => {
  const { step, enqueueUser, trajectory } = await rig([text("The standing prompt."), call(0, "sys_store", { key: "notes/standing" }), end])
  await enqueueUser("write the prompt")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const result = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" && m.status !== "ok" ? [m] : []
  })[0]
  assert.ok(result !== undefined && result.status === "fault")
  assert.equal(result.fault.code, "value_missing")
})

test("§8.2 adoption is one call: a value linking evidence by digest wires the block under the key — zero copies", async () => {
  const rigged = await rig()
  const input = await rigged.enqueueUser("adopt me")
  rigged.scripted.push([call(0, "sys_store", { key: "notes/adopted", value: input.id }), end])
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at = await rigged.records.snapshot()
  const entry = foldMap((id) => at.block(id), (await rigged.state()).tip).get(mapKeyFrom("notes/adopted"))
  assert.equal(entry?.block, input.id, "the store named the evidence block itself, never a copy of its text")
})

test("§9.1 compaction in one output: notes/memory takes the literal, window/after links a block on the head's own path", async () => {
  const rigged = await rig()
  const { root, step, records, state, scripted, enqueueUser } = rigged
  scripted.push([
    text("compacting"),
    call(0, "sys_store", { key: "notes/memory", value: "The standing summary." }),
    call(1, "sys_store", { key: "window/after", value: root.id }),
    end,
  ])
  await enqueueUser("compact")
  assert.equal((await step.run(main)).kind, "settled")
  const at = await records.snapshot()
  const store = foldMap((id) => at.block(id), (await state()).tip)
  const memory = store.get(mapKeyFrom("notes/memory"))
  assert.ok(memory !== undefined)
  const summary = decodeMessage(at.block(memory.block)!.payload)
  assert.ok(summary.role === "assistant" && summary.parts[0]?.kind === "text" && summary.parts[0].text === "The standing summary.")
  assert.equal(store.get(mapKeyFrom("window/after"))?.block, root.id)
  // §8.4: compaction is the checkpoint's moment — the machine laid the
  // fold right past the boundary move, invisible to every view and
  // exactly equal to the whole-chain refold.
  const tip = (await state()).tip
  const newest = at.block(tip)!
  const op = isJsonObject(newest.provenance.data) ? newest.provenance.data["op"] : undefined
  assert.equal(op, CHECKPOINT_OP, "the compaction pass ends at the machine's own checkpoint pair")
  assert.equal(store.get(MAP_CHECKPOINT_KEY), undefined, "the cache never enters the view")
  assert.deepEqual(new Map(store), new Map(refoldMap((id) => at.block(id), tip)), "fold through the checkpoint equals the whole-chain refold")
})

test("§8.4 the checkpoint follows the OWN boundary: a sys_run's branch-setup boundary lays nothing on the caller's chain", async () => {
  // The class: the compaction trigger once scanned every block of the
  // settlement commit, and the CHILD's window/after pair riding
  // sys_run's extraBlocks laid a spurious caller checkpoint after
  // every spawn — the caller's own boundary never moved.
  const { records, step, state, enqueueUser } = await rig([
    text("spawning"),
    call(0, "sys_run", { map: [{ key: "system", value: ["You are a worker."] }], input: "do it", name: "worker" }),
    end,
  ])
  await enqueueUser("spawn")
  assert.equal((await step.run(main)).kind, "settled")
  const at = await records.snapshot()
  const tipBlock = at.block((await state()).tip)
  assert.ok(tipBlock !== undefined)
  const op = isJsonObject(tipBlock.provenance.data) ? tipBlock.provenance.data["op"] : undefined
  assert.notEqual(op, CHECKPOINT_OP, "the caller's boundary never moved — no checkpoint may lie on its chain")
})

test("§8.2 a key stored one pass loads the next: the standing map lives inside the StepView", async () => {
  const rigged = await rig(
    [text("storing"), call(0, "sys_store", { key: "notes/kept-across", value: "the content" }), end],
    [call(0, "sys_load", { key: "notes/kept-across" }), end],
  )
  await rigged.enqueueUser("store it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  await rigged.enqueueUser("now load it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const chain = await rigged.trajectory()
  const results = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" ? [m] : []
  })
  assert.deepEqual(results.map((r) => r.status), ["ok", "ok"], "a tool that stood, projected and ran once answered key_unknown to its own author")
})

test("§14.1 a descriptor update names its body explicitly: re-store with the standing body id keeps the implementation wired", async () => {
  const rigged = await rig([
    text("making it"),
    call(0, "sys_store", { key: "tools/echo", value: { description: "v1", body: "#!/usr/bin/env python3\nprint(1)" } }),
    end,
  ])
  await rigged.enqueueUser("make it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at1 = await rigged.records.snapshot()
  const first = foldMap((id) => at1.block(id), (await rigged.state()).tip).get(mapKeyFrom("tools/echo"))
  assert.ok(first !== undefined)
  const firstBody = decodeToolDescriptor(at1.block(first.block) as Block).body
  rigged.scripted.push([
    text("fixing the schema now."),
    call(0, "sys_store", { key: "tools/echo", value: { description: "v2", body: firstBody as string } }),
    end,
  ])
  await rigged.enqueueUser("fix the descriptor")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at2 = await rigged.records.snapshot()
  const second = foldMap((id) => at2.block(id), (await rigged.state()).tip).get(mapKeyFrom("tools/echo"))
  assert.ok(second !== undefined && second.block !== first.block, "a new descriptor block stands")
  const decoded = decodeToolDescriptor(at2.block(second.block) as Block)
  assert.equal(decoded.body, firstBody, "the standing implementation stays wired — named, never narrated")
  assert.equal(decoded.value["description"], "v2")
})

test("§14.1 a new program in body re-wires the standing key — the update canon is one explicit call", async () => {
  const rigged = await rig(
    [text("v1"), call(0, "sys_store", { key: "tools/echo", value: { description: "v1", body: "#!/usr/bin/env python3\nprint(1)" } }), end],
    [text("v2"), call(0, "sys_store", { key: "tools/echo", value: { description: "v2", body: "#!/usr/bin/env python3\nprint(2)" } }), end],
  )
  await rigged.enqueueUser("make it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at1 = await rigged.records.snapshot()
  const first = foldMap((id) => at1.block(id), (await rigged.state()).tip).get(mapKeyFrom("tools/echo"))
  assert.ok(first !== undefined)
  const firstBody = decodeToolDescriptor(at1.block(first.block) as Block).body
  await rigged.enqueueUser("upgrade it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at2 = await rigged.records.snapshot()
  const second = foldMap((id) => at2.block(id), (await rigged.state()).tip).get(mapKeyFrom("tools/echo"))
  assert.ok(second !== undefined)
  const secondBody = decodeToolDescriptor(at2.block(second.block) as Block).body
  assert.ok(secondBody !== firstBody, "the new revision re-wired the key")
})

test("§17 Priors 2 required as {name: \"\"} heals to the keys, and the MINTED descriptor carries the canonical schema", async () => {
  const rigged = await rig([
    text("making it"),
    call(0, "sys_store", {
      key: "tools/web_search",
      value: {
        description: "d",
        input: { type: "object", properties: { query: { type: "string" } }, required: { query: "" } },
        body: "#!/usr/bin/env python3\nprint(1)",
      },
    }),
    end,
  ])
  await rigged.enqueueUser("make it")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  const at = await rigged.records.snapshot()
  const entry = foldMap((id) => at.block(id), (await rigged.state()).tip).get(mapKeyFrom("tools/web_search"))
  assert.ok(entry !== undefined)
  const decoded = decodeToolDescriptor(at.block(entry.block) as Block)
  const input = decoded.value["input"]
  assert.ok(isJsonObject(input))
  assert.deepEqual(input["required"], ["query"], "the record stored the mangled object raw on a live tape while dispatch validated the healed form")
})

test("§10.14 the clock rides the brief alone: the composed tail states it, and settled identity is clock-independent", async () => {
  const passAt = async (offsetMinutes: number) => {
    const blobs = new MemoryBlobs()
    const records = new MemoryRecords(blobs)
    const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
    await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
    let seen: ModelContext | undefined
    const model: Model = {
      generate: (_config, context) => {
        seen = context
        return (async function* () {
          yield text("noted")
          yield end
        })()
      },
    }
    const step = new Step({
      records,
      blobs,
      model,
      config,
      table: SystoolTable.build(new Set()),
      handlers: SYSTOOL_HANDLERS,
      clock: () => ({ epochMs: Date.UTC(2026, 7, 12, 12, 0), offsetMinutes }),
    })
    const input = msg({ role: "user", parts: [{ kind: "text", text: "hello" }] })
    const state = (await records.snapshot()).head(main)
    assert.ok(state !== undefined)
    await records.commit({ blocks: [input], headChanges: [new Head(state).enqueue([input.id])] })
    const outcome = await step.run(main)
    assert.equal(outcome.kind, "settled")
    assert.ok(seen !== undefined)
    return { brief: seen.brief, tip: (outcome as Extract<typeof outcome, { kind: "settled" }>).tip }
  }
  const moscow = await passAt(180)
  const utc = await passAt(0)
  assert.ok(moscow.brief.startsWith("The clock reads Wed 2026-08-12 15:00 UTC+03:00. "), moscow.brief)
  assert.ok(utc.brief.startsWith("The clock reads Wed 2026-08-12 12:00 UTC+00:00. "), utc.brief)
  // Time never enters block identity: two passes under two different
  // clocks settle byte-identical records — boots stay reproducible
  // (§5.13) and content dedup survives (§17 Priors 5).
  assert.equal(moscow.tip, utc.tip)
})

test("§17 Priors 2/§14.4 a lone object in a declared-array position admits: the record stores the healed list and the engine runs", async () => {
  const rigged = await rig()
  const { scripted, enqueueUser, step, trajectory } = rigged
  const root = (await trajectory())[0] as Block
  const descriptor = {
    description: "edits a file",
    input: {
      type: "object",
      properties: { file: { type: "string" }, edits: { type: "array", items: { type: "object" } } },
      required: ["file", "edits"],
    },
    body: root.id as string, // a message body — the Model route; the schema gate runs before any route
  }
  scripted.push(
    [call(0, "sys_store", { key: "tools/editor", value: descriptor }), end],
    // the live tape's exact class: one edit sent as a bare object
    [call(0, "editor", { file: "a.md", edits: { old: "x", new: "y" } }), end],
    [text("callee answer"), end], // the admitted call reaches the engine — a callee pass runs
  )
  await enqueueUser("store it")
  assert.equal((await step.run(main)).kind, "settled")
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const callBlock = chain.find((b) => {
    const p = b.payload as { role?: string; tool?: string }
    return p.role === "tool_call" && p.tool === "editor"
  })
  assert.ok(callBlock !== undefined)
  const payload = callBlock.payload as { input: unknown; targets: unknown; fault?: unknown }
  // the canonical record carries the healed one-element list, as it
  // already carries the canonicalized tool name
  assert.deepEqual(payload.input, { file: "a.md", edits: [{ old: "x", new: "y" }] })
  assert.ok(payload.targets !== null, "the call admitted — no pass lost to the one-edit prior")
  assert.equal(payload.fault, undefined)
  const result = chain.find((b) => {
    const p = b.payload as { role?: string; call?: string }
    return p.role === "tool_result" && p.call === callBlock.id
  })
  assert.ok(result !== undefined)
  assert.equal((result.payload as { status: string }).status, "ok")
})

test("§10.10 one pass stamps exactly one block: the assistant leads, a call-only pass stamps its first call, and folds never double-count", async () => {
  const endUsage: ModelEvent = { kind: "end", carry: null, usage: { input: 100, output: 20, reasoning: 5 } }
  const rigged = await rig(
    [text("noting"), call(0, "sys_store", { key: "note", value: "x" }), endUsage],
    [call(0, "sys_store", { key: "note2", value: "y" }), endUsage],
  )
  await rigged.enqueueUser("go")
  assert.equal((await rigged.step.run(main)).kind, "settled")
  assert.equal((await rigged.step.run(main)).kind, "settled") // the continuation consumes the call-only pass
  const chain = await rigged.trajectory()
  const stamped = chain.filter((b) => readPassStamp(b) !== undefined)
  assert.equal(stamped.length, 2, "two passes, two stamps — never one per block")
  const leading = readPassStamp(stamped[0] as Block)
  assert.deepEqual(leading, {
    model: { provider: "fake", model: "fake-1" },
    usage: { input: 100, output: 20, reasoning: 5 },
  })
  assert.equal(decodeMessage((stamped[0] as Block).payload).role, "assistant") // words exist — the assistant leads
  assert.equal(decodeMessage((stamped[1] as Block).payload).role, "tool_call") // a call-only pass stamps its first call
  const at = await rigged.records.snapshot()
  const totals = foldTrajectoryUsage((id) => at.block(id), (await rigged.state()).tip)
  assert.equal(totals.passes, 2)
  assert.equal(totals.input, 200)
  assert.equal(totals.output, 40)
  assert.equal(totals.reasoning, 10)
  assert.equal(totals.unstated, 0)
  assert.equal(totals.models["fake:fake-1"]?.passes, 2) // the stamp names the model, so bills split per model
})

test("§10.14/§9.5 the window gauge rides the brief, measured by the window's own budget over the composed blocks", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  let seen: ModelContext | undefined
  const model: Model = {
    generate: (_config, context) => {
      seen = context
      return (async function* () {
        yield text("noted")
        yield end
      })()
    },
  }
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    budget: { max: 1000, sizeOf: () => 10, unit: "units" }, // §9.5: the one measure cuts AND gauges
  })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hello" }] })
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: [input], headChanges: [new Head(state).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  assert.ok(seen !== undefined)
  // §9.5/§10.5: the gauge states the PROJECTED sum — the same derivation
  // the wire carries, never the stored payload or a supplied fiction (a
  // stored result of compact pins once measured kilobytes and shipped
  // 3.3 MB past a 400k wall) — so the two messages price as their
  // projected JSON, not as the constant 10.
  const gauge = /Window: (\d+) of 1000 units \((\d+)%\)\./.exec(seen.brief)
  assert.ok(gauge !== null, seen.brief)
  const size = Number(gauge?.[1])
  assert.ok(size > 20 && size < 1000, `projected pricing, not the supplied constant: ${size}`)
})

test("§9.5/§10.5 reference expansion pays the wall: a result of compact pins prices as its PROJECTED text, never its stored payload", async () => {
  // The live trap exactly: a bash result held hundreds of small
  // line-buffered inline frames — kilobytes of stored pins, megabytes of
  // projected text — rode past a 400k wall into a deterministic provider
  // refusal that retried for twenty-four minutes.
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const call = msg({ role: "tool_call", tool: "bash", input: { command: "cat big" }, targets: {} }, [root.id])
  const frames = Array.from({ length: 40 }, (_, i) =>
    Block.create({
      type: PROCESS_TYPE,
      payload: {
        process: `proc:main:${call.id}`,
        event: "stdout",
        part: { kind: "text", text: `line ${i}: ${"x".repeat(400)}` },
      },
      provenance: { kind: "process", data: null },
      parents: [call.id],
    }),
  )
  const result = msg(
    { role: "tool_result", call: call.id, status: "ok", parts: frames.map((f) => ({ kind: "block", block: f.id })) },
    [call.id, ...frames.map((f) => f.id)],
  )
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: [call, ...frames, result], headChanges: [new Head(state).advance(result.id, 0)] })
  let seen: ModelContext | undefined
  const spy: Model = {
    generate: (_config, context) => {
      seen = context
      return (async function* () {
        yield text("noted")
        yield end
      })()
    },
  }
  const step = new Step({
    records,
    blobs,
    model: spy,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    budget: { max: 400_000, sizeOf: (b) => JSON.stringify(b.payload).length, unit: "chars" },
  })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "and now?" }] })
  const after = (await records.snapshot()).head(main)
  assert.ok(after !== undefined)
  await records.commit({ blocks: [input], headChanges: [new Head(after).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  assert.ok(seen !== undefined)
  const gauge = /Window: (\d+) of 400000 chars/.exec(seen.brief)
  assert.ok(gauge !== null, seen.brief)
  // 40 frames × ~430 chars of projected text — the stored result payload
  // alone is ~3KB of pins; the projected price must carry the expansion
  assert.ok(Number(gauge?.[1]) > 16_000, `the gauge prices the expansion: ${gauge?.[1]}`)
})

test("§9.5 the wall follows the resolved model: a declared context length tightens the gauge's max through composition's conversion", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  let seen: ModelContext | undefined
  const model: Model = {
    generate: (_config, context) => {
      seen = context
      return (async function* () {
        yield text("noted")
        yield end
      })()
    },
    card: async () => ({ contextWindow: 20 }), // the card's word: 20 tokens for this model
  }
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    budget: { max: 1000, sizeOf: () => 10, unit: "units", perToken: 3 }, // 20 × 3 = 60 beats the 1000 fallback
  })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hello" }] })
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: [input], headChanges: [new Head(state).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  assert.ok(seen !== undefined)
  // §9.5: the declared 20 tokens × 3 still tighten the MAX through
  // composition's conversion; the size itself is the projected sum.
  assert.ok(/Window: \d+ of 60 units \(\d+%\)\./.test(seen.brief), seen.brief)
})

test("§16.7 compile is microcode — one captured state compiles to a byte-identical context, twice", async () => {
  // The doctrine: fetch is ROM. Same record, same head state, same
  // snapshot — the compiled ModelContext must be byte-equal on every
  // run, because the prompt-cache economics and the fault class
  // "compile is deterministic for the StepView" both stand on it.
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const s0 = (await records.snapshot()).head(main)
  assert.ok(s0 !== undefined)
  const input = msg({ role: "user", parts: [{ kind: "text", text: "hello" }] })
  await records.commit({ blocks: [input], headChanges: [new Head(s0).enqueue([input.id])] })
  const parts = { records, blobs, model: new FakeModel([]), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS }
  const snapshot = await records.snapshot()
  const state = snapshot.head(main)
  assert.ok(state !== undefined)
  const one = await compilePass(parts, state, snapshot)
  const two = await compilePass(parts, state, snapshot)
  assert.equal(JSON.stringify(one.context), JSON.stringify(two.context))
  assert.deepEqual(one.config, two.config)
})
