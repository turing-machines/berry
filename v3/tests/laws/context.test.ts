import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isFault } from "../../core/fault.ts"
import { type BlobId, type BlockId, type Bytes, blobIdForBytes } from "../../core/codec.ts"
import type { RefName } from "../../core/names.ts"
import { toolNameFrom } from "../../core/names.ts"
import { BLOB_TYPE, createBlock } from "../../core/block.ts"
import { foldBindingView } from "../../core/binding-view.ts"
import type { SystoolContract } from "../../aci/contract.ts"
import { ContextComposer, type ContextSource } from "../../aci/context.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { StepView } from "../../machine/step-view.ts"
import { boot } from "../../machine/boot.ts"
import { MAIN } from "../helpers/rig.ts"
import { bindingKeyFrom } from "../../core/names.ts"
import { TestStore, assistantText, bindingPair, testProvenance, userText } from "../helpers/blocks.ts"

class Source implements ContextSource {
  readonly store = new TestStore()
  readonly blobs = new Map<BlobId, Bytes>()
  readonly refs = new Map<RefName, BlockId>()

  getBlock = async (id: BlockId) => this.store.blocks.get(id)
  getRefTarget = async (name: RefName) => this.refs.get(name)
  getBlobBytes = async (id: BlobId) => this.blobs.get(id)

  blobBlock(text: string, mediaType = "text/plain"): ReturnType<TestStore["message"]> {
    const bytes = new TextEncoder().encode(text)
    const blob = blobIdForBytes(bytes)
    this.blobs.set(blob, bytes)
    return this.store.add(
      createBlock({
        type: BLOB_TYPE,
        payload: { blob, mediaType, size: bytes.byteLength } as JsonValue,
        provenance: testProvenance,
        parents: [],
      }),
    )
  }
}

const SYS_READ_CONTRACT: SystoolContract = {
  name: toolNameFrom("sys_read"),
  description: "Read one addressed block",
  input: { type: "object" },
  success: "parts",
}

const composeAt = async (source: Source, tip: BlockId, systools: readonly SystoolContract[] = []) => {
  const bindings = await foldBindingView(source.getBlock, tip)
  const composer = new ContextComposer(source)
  return composer.compose({ tip, prepared: [], bindings, systools })
}

test("prefix entries order by canonical key byte order and project message parts as system text", async () => {
  const source = new Source()
  const root = source.store.message(userText("hello"))
  const noteB = source.store.message(assistantText("B standing text"), root.id)
  const noteA = source.store.message(assistantText("A standing text"), noteB.id)
  let tip = bindingPair(source.store, noteA.id, "prefix/z-later", { at: { block: noteB.id }, pin: noteB.id }).tip
  tip = bindingPair(source.store, tip, "prefix/a-early", { at: { block: noteA.id }, pin: noteA.id }).tip

  const composed = await composeAt(source, tip)
  assert.deepEqual(composed.context.system, ["A standing text", "B standing text"])
})

test("a UTF-8 blob bound under prefix/* projects its text; binary faults into a notice, not a crash", async () => {
  const source = new Source()
  const root = source.store.message(userText("hello"))
  const textBlob = source.blobBlock("from a file")
  const tip = bindingPair(source.store, root.id, "prefix/file", { at: { block: textBlob.id }, pin: textBlob.id }).tip
  const composed = await composeAt(source, tip)
  assert.deepEqual(composed.context.system, ["from a file"])

  const binary = source.store.add(
    createBlock({
      type: BLOB_TYPE,
      payload: { blob: blobIdForBytes(new Uint8Array([0xff, 0xfe])), mediaType: "application/octet-stream", size: 2 } as JsonValue,
      provenance: testProvenance,
      parents: [],
    }),
  )
  source.blobs.set(blobIdForBytes(new Uint8Array([0xff, 0xfe])), new Uint8Array([0xff, 0xfe]))
  const tip2 = bindingPair(source.store, tip, "prefix/file", { at: { block: binary.id }, pin: binary.id }).tip
  const composed2 = await composeAt(source, tip2)
  assert.match(composed2.context.system.join("\n"), /prefix_projection_invalid/)
})

test("window/after excludes the boundary, its predecessors and the machinery pair itself", async () => {
  const source = new Source()
  const root = source.store.message(userText("old question"))
  const old = source.store.message(assistantText("old answer"), root.id)
  const summary = source.store.message(assistantText("summary of the past"), old.id)
  const pair = bindingPair(source.store, summary.id, "window/after", { at: { block: summary.id }, pin: summary.id })
  const fresh = source.store.message(userText("fresh question"), pair.tip)

  const composed = await composeAt(source, fresh.id)
  // The window is what the RECORD puts there; the machine's own brief
  // stands after it and belongs to no block (see the law below).
  const recorded = composed.context.messages.slice(0, -1)
  const texts = recorded.map((m) => (m.role === "user" || m.role === "assistant" ? m.parts : m.role))
  assert.equal(recorded.length, 1, `window must hold only the fresh input, saw: ${JSON.stringify(texts)}`)
  assert.equal(recorded[0]!.role, "user")
})

test("an explicit window/after that splits a tool exchange is a projection fault", async () => {
  const source = new Source()
  const root = source.store.message(userText("go"))
  const call = source.store.message({ role: "tool_call", tool: "some_tool", input: {}, targets: {} }, root.id)
  const mid = source.store.message(assistantText("streamed while tool runs"), call.id)
  const result = source.store.message(
    { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_failed" } },
    mid.id,
  )
  const pair = bindingPair(source.store, result.id, "window/after", { at: { block: mid.id }, pin: mid.id })
  await assert.rejects(
    composeAt(source, pair.tip),
    (e: unknown) => isFault(e) && e.fault.code === "window_splits_exchange",
  )
})

test("tools project from bindings only: exposure needs a grant, one malformed binding never blocks the rest", async () => {
  const source = new Source()
  const root = source.store.message(userText("hello"))
  const impl = source.store.message(assistantText("You search code."), root.id)
  let tip = bindingPair(source.store, impl.id, "tools/sys_read", { value: true }).tip
  tip = bindingPair(source.store, tip, "tools/sys_exec", { value: true }).tip
  tip = bindingPair(source.store, tip, "tools/search", {
    value: { description: "search code", input: { type: "object" } },
    at: { block: impl.id },
    pin: impl.id,
  }).tip
  tip = bindingPair(source.store, tip, "tools/broken", { value: "not a descriptor" }).tip

  const composed = await composeAt(source, tip, [SYS_READ_CONTRACT])
  const names = composed.context.tools.map((t) => t.name).sort()
  assert.deepEqual(names, ["search", "sys_read"])
  assert.equal(composed.context.system.join("\n").match(/tool_projection_invalid/g)?.length, 2)
})

test("llm/config accepts one inline value and no address", async () => {
  const source = new Source()
  const root = source.store.message(userText("hello"))
  const tip = bindingPair(source.store, root.id, "llm/config", {
    value: { model: { provider: "openrouter", model: "some/model" }, params: { temperature: 0 } },
  }).tip
  const composed = await composeAt(source, tip)
  assert.deepEqual(composed.config?.model, { provider: "openrouter", model: "some/model" })
})

test("historical blob references stay descriptors; the sys_read continuation materializes its direct target", async () => {
  const source = new Source()
  const root = source.store.message(userText("look at the image"))
  const blob = source.blobBlock("fake image bytes", "image/png")

  const call = source.store.message(
    { role: "tool_call", tool: "sys_read", input: { at: { block: blob.id } }, targets: { at: blob.id } },
    root.id,
  )
  const result = source.store.message(
    { role: "tool_result", call: call.id, status: "ok", parts: [{ kind: "block", block: blob.id }] },
    call.id,
  )

  const continuing = await composeAt(source, result.id)
  const resultMessage = continuing.context.messages.find((m) => m.role === "tool_result")
  assert.equal(resultMessage?.role, "tool_result")
  if (resultMessage?.role === "tool_result") {
    assert.equal(resultMessage.media?.[0]?.kind, "media")
  }

  // After the next assistant block settles, the same result is historical.
  const answer = source.store.message(assistantText("described the image"), result.id)
  const historical = await composeAt(source, answer.id)
  const historicalResult = historical.context.messages.find((m) => m.role === "tool_result")
  if (historicalResult?.role === "tool_result") {
    assert.equal(historicalResult.media, undefined)
  }
})

test("a landed attachment materializes: its text reads as text, its image rides as media, history keeps a descriptor", async () => {
  // The class: the landing block references the enqueued attachment message,
  // and the projection once stopped at that indirection with a raw JSON
  // view — the model saw a block id and declared the bytes unreachable.
  const source = new Source()
  const root = source.store.message(userText("hello"))
  const image = source.blobBlock("fake image bytes", "image/png")
  const attachment = source.store.message({
    role: "user",
    parts: [
      { kind: "text", text: "attached file: photo.png" },
      { kind: "block", block: image.id },
    ],
  })
  const landing = source.store.message({ role: "user", parts: [{ kind: "block", block: attachment.id }] }, root.id)

  const bindings = await foldBindingView(source.getBlock, root.id)
  const composer = new ContextComposer(source)
  const prepared = await composer.compose({ tip: root.id, prepared: [landing], bindings, systools: [] })
  const landed = prepared.context.messages.find(
    (m) => (m.role === "user" || m.role === "assistant" || m.role === "system") && JSON.stringify(m.parts).includes("attached file"),
  )
  assert.ok(landed !== undefined && landed.role === "user", "the landing must project as a user message")
  if (landed !== undefined && landed.role === "user") {
    assert.ok(
      landed.parts.some((p) => p.kind === "text" && p.text === "attached file: photo.png"),
      "the attachment text unfolds as text, not as a JSON view",
    )
    assert.ok(
      landed.parts.some((p) => p.kind === "media" && p.mediaType === "image/png"),
      "the attachment bytes materialize as media on the prepared pass",
    )
  }

  // The same chain read historically keeps the descriptor: bytes never
  // re-inflate into every later context.
  const answer = source.store.message(assistantText("saw it"), landing.id)
  const historical = await composeAt(source, answer.id)
  const historicalLanded = historical.context.messages.find(
    (m) => (m.role === "user" || m.role === "assistant" || m.role === "system") && JSON.stringify(m.parts).includes("attached file"),
  )
  assert.ok(historicalLanded !== undefined && historicalLanded.role === "user")
  if (historicalLanded !== undefined && historicalLanded.role === "user") {
    assert.ok(historicalLanded.parts.every((p) => p.kind !== "media"), "history never carries media bytes")
    assert.ok(
      historicalLanded.parts.some((p) => p.kind === "descriptor" && p.mediaType === "image/png"),
      "history keeps the addressable descriptor",
    )
  }
})

test("a blob projects one hash only: the addressable block id, never the byte-store key", async () => {
  // The class: the rendered import result once showed the payload's inner
  // `blob:` hash beside the block id; the model bound the unaddressable one,
  // faulted, and abandoned the graph path for the filesystem.
  const source = new Source()
  const root = source.store.message(userText("import the tool file"))
  const blob = source.blobBlock("#!/bin/sh\necho tool\n", "application/octet-stream")
  const call = source.store.message(
    { role: "tool_call", tool: "sys_read", input: { at: { block: blob.id } }, targets: { at: blob.id } },
    root.id,
  )
  const result = source.store.message(
    { role: "tool_result", call: call.id, status: "ok", parts: [{ kind: "block", block: blob.id }] },
    call.id,
  )
  // Historical view: the settled answer makes the result project a descriptor.
  const answer = source.store.message(assistantText("imported"), result.id)

  const composed = await composeAt(source, answer.id)
  const serialized = JSON.stringify(composed.context)
  const bytesKey = (blob.payload as { [k: string]: JsonValue })["blob"] as string
  assert.ok(serialized.includes(blob.id), "the addressable block id must be projected")
  assert.ok(!serialized.includes(bytesKey), "the byte-store key must never surface in the context")
})

test("a missing selected blob faults before any provider call", async () => {
  const source = new Source()
  const root = source.store.message(userText("hi"))
  const blob = source.blobBlock("bytes")
  source.blobs.delete(blobIdForBytes(new TextEncoder().encode("bytes")))
  const call = source.store.message(
    { role: "tool_call", tool: "sys_read", input: { at: { block: blob.id } }, targets: { at: blob.id } },
    root.id,
  )
  const result = source.store.message(
    { role: "tool_result", call: call.id, status: "ok", parts: [{ kind: "block", block: blob.id }] },
    call.id,
  )
  await assert.rejects(
    composeAt(source, result.id),
    (e: unknown) => isFault(e) && e.fault.code === "selected_blob_unavailable",
  )
})

test("the machine states the turn's brief at the window's TAIL, and it belongs to no block", async () => {
  // The class this kills, read off a live eval tape: the model ended a
  // turn with "I will raise the tunnel now" and no act. The Head slept
  // lawfully, nobody was coming back, and the user waited forever for a
  // link that was never going to be made. The machine judges no prose and
  // guesses no intent — it states the one fact the model cannot see:
  // WHAT HAPPENS AFTER THIS TURN ENDS.
  const source = new Source()
  const asked = source.store.message(userText("raise a tunnel"))
  const bindings = await foldBindingView(source.getBlock, asked.id)
  const composed = await new ContextComposer(source).compose({
    tip: asked.id,
    // Input landing THIS turn: the machine knows exactly what is being
    // answered, and says so instead of leaving the model to infer it.
    prepared: [(await source.getBlock(asked.id))!],
    bindings,
    systools: [],
  })

  const tail = composed.context.messages[composed.context.messages.length - 1]!
  assert.equal(tail.role, "system", "the brief is the machine's own question, at the tail where it is read last")
  const brief = tail.role === "system" ? tail.parts.map((part) => (part.kind === "text" ? part.text : "")).join("") : ""
  // The two endings, and the invisible half of each.
  assert.match(brief, /calls — the machine runs them/)
  assert.match(brief, /SLEEPS/)
  assert.match(brief, /nothing you announced will happen on its own/)
  assert.match(brief, /an intention is not an act/i)
  // THE OTHER HALF, bought on a live tape: a model that needed the user's
  // answer read the sleep as a failure state and manufactured no-op calls
  // to stay awake — `pwd && ls -la`, `echo "ready"`, `echo "checked"` —
  // announcing the same questions four times and never asking them. A
  // machine that names only the wrong way to sleep teaches a ritual.
  assert.match(brief, /Sleeping is the RIGHT ending/)
  assert.match(brief, /ask, and the answer wakes this Head/)
  assert.match(brief, /a call that does nothing is not a way to stay awake/)
  // It says which question the turn answers: fresh input, or the model's
  // own results coming back.
  assert.match(brief, /answering the input that just landed/)
  const continuing = await composeAt(source, asked.id)
  const tailOfContinuation = continuing.context.messages[continuing.context.messages.length - 1]!
  assert.match(
    tailOfContinuation.role === "system" ? tailOfContinuation.parts.map((p) => (p.kind === "text" ? p.text : "")).join("") : "",
    /No new input landed/,
  )

  // Nothing of it is durable: the brief is transient, and the record that
  // settles from this pass holds no trace of it.
  assert.ok(!composed.context.system.some((entry) => entry.includes("TURN.")), "the brief is not standing system text")
})

test("a machine's window opens at its birth, not at its installation", async () => {
  // THE CLASS, measured on a live tape: 34,839 characters of the machine
  // installing itself — a bind pair per systool, every instruction's text,
  // every tool's SOURCE — stood under 278 characters of conversation and
  // rode into every single pass. All of it is already projected in the form
  // the model can use: instructions as the standing prefix, tools as
  // declarations off the binding table. The transcript of how they got
  // there is the same facts a second time, in their least usable shape.
  const records = new MemoryRecords()
  const table = new SystoolTable({ computer: false })
  await boot(records, table, {
    identity: "You are berry-test, a language machine under test.",
    head: MAIN,
    instructions: [{ key: bindingKeyFrom("prefix/operating"), text: "OPERATING THE MACHINE" }],
    tools: [
      {
        name: toolNameFrom("bash"),
        descriptor: { description: "run a command", input: { type: "object" } },
        implementation: "#!/usr/bin/env node\n// THE SOURCE OF BASH\n",
      },
    ],
  })
  const snapshot = await records.snapshot()
  const head = (await records.getHead(snapshot, MAIN))!
  const source = new StepView(records, new MemoryBlobs(), snapshot)
  const bindings = await foldBindingView(source.getBlock, head.tip)
  const composed = await new ContextComposer(source).compose({
    tip: head.tip,
    prepared: [],
    bindings,
    systools: table.contracts(),
  })

  // Nothing of the installation stands in the window: the brief is all
  // there is to read, because nothing has been said yet.
  const window = composed.context.messages.filter((message) => message.role !== "system")
  assert.deepEqual(window, [], "a fresh machine has said nothing, and its window says nothing")
  const everything = JSON.stringify(composed.context)
  assert.ok(!everything.includes("THE SOURCE OF BASH"), "a tool's source is not conversation")
  // And nothing was LOST: the standing state is projected from the
  // bindings, which is where it always lived.
  assert.ok(everything.includes("OPERATING THE MACHINE"), "the standing prefix stands")
  assert.ok(everything.includes("You are berry-test"), "so does the identity")
  assert.ok(composed.context.tools.some((tool) => tool.name === "bash"), "and the tool is declared")
})

test("an addressed projection is independent of the window: compaction never breaks the machine", async () => {
  // THE INVARIANT COMPACTION RESTS ON. Standing state reaches the model
  // through BINDINGS, and a binding projects by ADDRESS: the block is read
  // from the store, not walked to on the trajectory. So the window's floor
  // may stand anywhere — at birth, or moved forward over a whole
  // conversation — and the prefix and every other addressed projection are
  // untouched. If it were otherwise, the first compaction would take the
  // machine's own name, laws and vocabulary away with it.
  const source = new Source()
  const store = source.store
  const identity = store.message({ role: "system", parts: [{ kind: "text", text: "THE MACHINE'S OWN NAME" }] })
  const law = store.message({ role: "system", parts: [{ kind: "text", text: "A LAW WRITTEN LONG AGO" }] }, identity.id)
  // Two addresses, one invariant: a hash pins, a name late-binds.
  source.refs.set("laws" as RefName, law.id)
  const named = bindingPair(store, law.id, "prefix/identity", { at: { block: identity.id }, pin: identity.id })
  const bound = bindingPair(store, named.tip, "prefix/laws", { at: { ref: "laws" }, pin: law.id })
  const said = store.message(userText("hello"), bound.tip)
  // The floor stands at the newest block: nothing above it is in the window.
  const floor = bindingPair(store, said.id, "window/after", { at: { block: said.id }, pin: said.id })

  const bindings = await foldBindingView(source.getBlock, floor.tip)
  const composed = await new ContextComposer(source).compose({
    tip: floor.tip,
    prepared: [],
    bindings,
    systools: [],
  })

  const window = composed.context.messages.filter((message) => message.role !== "system")
  assert.deepEqual(window, [], "the window is empty: the floor cut all of it")
  const prefix = composed.context.system.join("\n")
  assert.match(prefix, /THE MACHINE'S OWN NAME/, "pinned by hash, below the floor, still standing")
  assert.match(prefix, /A LAW WRITTEN LONG AGO/, "named by ref, below the floor, still standing")
  assert.equal(
    composed.context.system.some((s) => s.startsWith("MACHINE NOTICES:")),
    false,
    "and nothing about it is a complaint",
  )
})
