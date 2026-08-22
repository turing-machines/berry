import { test } from "node:test"
import assert from "node:assert/strict"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { ScriptedModel, bundle, say, trap } from "../adapters/scripted-model.ts"
import { WatchableTape } from "../tape/watch.ts"
import { readerOf } from "../tape/closure.ts"
import { contentOfBody, draftOf, idOf, manifestOf, recordOfContent, resultOf, textOfBody } from "../tape/block.ts"
import type { Block, Completion, Content } from "../tape/block.ts"
import { addressOf, canonicalText, digestOf } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"
import type { Model } from "../model/model.ts"
import { Processor } from "../processor/processor.ts"
import { ContextOverflow, WriteConflict } from "../processor/exceptions.ts"
import { advanceFold, callOf, chainOf, cyclesOf, foldChain, foldStart, predecessorOf, queueSliceOf, tagOf, unansweredTrap, walkWindow } from "../processor/chain.ts"
import type { Chain } from "../processor/chain.ts"
import { compile } from "../processor/compile.ts"
import type { Context } from "../processor/compile.ts"
import { projectRegisters, writeRegister } from "../processor/registers.ts"
import type { Registers } from "../processor/registers.ts"
import { admit, columnOf, referenceOf, referencesOf, resolve } from "../processor/resolve.ts"
import { INSTRUCTION_TOOLS, TRAP_TABLE, closeDrafts } from "../processor/instructions.ts"
import { faultOf } from "../processor/handler.ts"
import type { Handler, HandlerContext, HandlerOutcome } from "../processor/handler.ts"
import type { Dispatcher } from "../processor/policy.ts"

/**
 * The processor's own tests — the invariants of research/processor-foundation.md
 * §14 as executable facts, and ARCHITECTURE.md §12's conformance tests
 * where they fall on this floor. The medium is the in-memory tape; the
 * model is a scripted reel; the world's port is composed here by hand —
 * an input after its predecessor, tagged when asked — exactly the law a
 * port composes by.
 */

const words = (text: string): Content => [{ kind: "text", text }]

const fresh = (
  reel: readonly Completion[],
  table: Readonly<{ [tool: string]: Handler }> = {},
  policy: ConstructorParameters<typeof Processor>[3] = {},
): { tape: MemoryTape; model: ScriptedModel; processor: Processor } => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  return { tape, model, processor: new Processor(tape, model, table, policy) }
}

/** The world's input — the port's act: after the predecessor, tagged when asked. */
const deliver = (processor: Processor, text: string, spawn?: Hash): Hash => {
  const predecessor = predecessorOf(processor.state().chain)
  const draft = draftOf({ kind: "input", content: words(text), ...(spawn === undefined ? {} : { spawn }) }, "world", ...(predecessor === undefined ? [] : [predecessor]))
  return (processor.commit([draft])[0] as Block).id
}

/** Stored data — quiet, inert until fetched. */
const store = (processor: Processor, text: string): Hash => (processor.commit([draftOf({ kind: "data", content: words(text) }, "world")])[0] as Block).id

const records = (processor: Processor): readonly Block[] => processor.scan().map((hash) => processor.read(hash)).filter((block): block is Block => block !== undefined)
const outputs = (processor: Processor): readonly Block[] => records(processor).filter((block) => block.body.kind === "output")
const results = (processor: Processor): readonly Block[] => records(processor).filter((block) => block.body.kind === "result")
const stopOf = (block: Block): string | undefined => (block.body.kind === "output" ? block.body.completion.stop : undefined)
const atOf = (block: Block): number | undefined => (block.body.kind === "result" ? block.body.at : undefined)
const recordOf = (held: Block | HandlerOutcome): { readonly [key: string]: Json } | undefined => recordOfContent("body" in held ? contentOfBody(held.body) : held.content)
const faultNameOf = (held: Block | HandlerOutcome): Json | undefined => recordOf(held)?.["fault"]

/** A handler's frame, composed as the step composes it. */
const frameOf = (processor: Processor, over: Readonly<{ args: Json; call?: Hash; registers?: Registers }>): HandlerContext => ({
  read: processor.read,
  scan: processor.scan,
  registers: over.registers ?? processor.state().registers,
  args: over.args,
  call: over.call ?? (processor.scan()[0] as Hash),
  at: 0,
})
const run = (word: string, frame: HandlerContext): Promise<HandlerOutcome> => Promise.resolve((TRAP_TABLE[word] as Handler)(frame))
const apply = (registers: Registers, outcome: HandlerOutcome): void => {
  for (const write of outcome.writes ?? []) writeRegister(registers, write)
}
const messagesOf = (context: Context): readonly { readonly [key: string]: Json }[] => context.messages.map((held) => held as { readonly [key: string]: Json })

// --- the spine -------------------------------------------------------------

test("the fold — the checkpoint equals the full refold bit for bit; a fork is inert; a clean close closes, a fault close closes nothing", async () => {
  const { processor, tape } = fresh([say("one"), say("two")])
  deliver(processor, "A")
  await processor.drain()
  deliver(processor, "B")
  await processor.drain()
  const tip = processor.state().chain.tip as Hash
  // a fork — an output standing on an earlier record — is inert by law, not by refusal
  const genesis = outputs(processor)[0] as Block
  processor.commit([draftOf({ kind: "output", completion: { stop: "halt", content: words("fork") } }, "model", genesis.id)])
  assert.equal(processor.state().chain.tip, tip)
  // the full refold equals the checkpoint — deep-equal and byte-equal
  const read = readerOf(tape)
  const full = foldChain(() => tape.scan(), read)
  assert.deepEqual(full, processor.state().chain)
  assert.equal(canonicalText(full as unknown as Json), canonicalText(processor.state().chain as unknown as Json))
  // a checkpoint taken half-way and advanced reads the same
  const half = foldStart()
  advanceFold(() => tape.scan().slice(0, 3), read, half)
  advanceFold(() => tape.scan(), read, half)
  assert.deepEqual(chainOf(half), full)
  // both inputs were drawn; the predecessor of the next event is the tip, then the last queued input
  assert.deepEqual(full.inputQueue, [])
  assert.equal(predecessorOf(full), tip)
  const queued = deliver(processor, "C")
  assert.equal(predecessorOf(processor.state().chain), queued)
  // a fault close closes nothing
  const refusing = draftOf({ kind: "output", completion: { stop: "trap", content: [], call: { tool: "close", args: {} } } }, "world", tip)
  processor.commit([refusing, resultOf(idOf(refusing), faultOf("refused").content)])
  assert.equal(processor.state().chain.status, "open")
  // a clean close is the terminal: nothing is runnable past it
  processor.commit(closeDrafts(processor.state().chain.tip, "world"))
  const closed = processor.state().chain
  assert.equal(closed.status, "closed")
  assert.equal(processor.runnable(closed), false)
  assert.deepEqual(foldChain(() => tape.scan(), read), closed)
})

test("the spine's readers — unansweredTrap, callOf, cyclesOf, tagOf, queueSliceOf, walkWindow", async () => {
  const { processor } = fresh([trap("load", { name: "nothing" }), say("halt")])
  const thread = store(processor, "a spawn event")
  deliver(processor, "go")
  await processor.drain()
  const [trapped, halted] = outputs(processor) as [Block, Block]
  const [paired] = results(processor) as [Block]
  // callOf reads the slot; out of the bundle nothing
  assert.deepEqual(callOf(processor.read, trapped.id, 0), { tool: "load", args: { name: "nothing" } })
  assert.equal(callOf(processor.read, trapped.id, 1), undefined)
  assert.equal(callOf(processor.read, paired.id, 0), undefined)
  // nothing is owed after the pair; a trap output alone owes its bundle; a result of a wider bundle owes the rest
  assert.equal(unansweredTrap(processor.read, processor.state().chain), undefined)
  assert.deepEqual(unansweredTrap(processor.read, { status: "open", inputQueue: [], tip: trapped.id })?.outstanding, [{ tool: "load", args: { name: "nothing" } }])
  // cycles since the boundary: the halt ends the slice; before it the trap counted one
  assert.equal(cyclesOf(processor.read, processor.state().chain), 0)
  assert.equal(cyclesOf(processor.read, { status: "open", inputQueue: [], tip: paired.id }), 1)
  // tags: untagged records wear none; a tagged input wears its stamp; the slice splits by it
  assert.equal(tagOf(processor.read, trapped), undefined)
  assert.equal(tagOf(processor.read, paired), undefined)
  const tagged = deliver(processor, "for the thread", thread)
  const plain = deliver(processor, "for the base")
  const queue = processor.state().chain.inputQueue
  assert.deepEqual(queue, [tagged, plain])
  assert.deepEqual(queueSliceOf(processor.read, queue), [plain])
  assert.deepEqual(queueSliceOf(processor.read, queue, thread), [tagged])
  assert.equal(tagOf(processor.read, processor.read(tagged) as Block), thread)
  // the one walk: tip first, the drawn inputs beside their output, stopping before base
  const walk = [...walkWindow(processor.read, halted.id)]
  assert.deepEqual(walk.map((step) => step.block.id), [halted.id, paired.id, trapped.id])
  assert.deepEqual(walk[2]?.drawn, trapped.parents)
  assert.deepEqual([...walkWindow(processor.read, halted.id, trapped.id)].map((step) => step.block.id), [halted.id, paired.id])
  assert.deepEqual([...walkWindow(processor.read, undefined)], [])
})

// --- the cycle -------------------------------------------------------------

test("the cycle — input → trap → pair → halt; the window is addressed memory, compiled byte-identically; registers are volatile, the chain refolds whole", async () => {
  const { processor, tape, model } = fresh([trap("load", { name: "system" }), say("done")])
  const declaration = store(processor, "the standing declaration")
  writeRegister(processor.state().registers, { name: "system", block: declaration })
  const asked = deliver(processor, "hello")
  await processor.drain()
  const [trapped, halted] = outputs(processor) as [Block, Block]
  const [paired] = results(processor) as [Block]
  assert.deepEqual(trapped.parents, [asked]) // the genesis stands on no tip and draws the input
  assert.equal(trapped.provenance, "model")
  assert.equal(paired.body.kind === "result" && paired.body.call, trapped.id)
  assert.deepEqual(paired.parents, [trapped.id])
  assert.equal(paired.provenance, "processor")
  assert.deepEqual(halted.parents, [paired.id]) // nothing left to draw
  const state = processor.state()
  assert.equal(state.chain.tip, halted.id)
  assert.deepEqual(state.chain.inputQueue, [])
  assert.equal(processor.runnable(state.chain), false)
  assert.equal(processor.busy(state.chain), false)
  // the compile: the declaration verbatim, the region, the addressed window
  const context = compile(processor.read, state.chain, state.registers)
  assert.deepEqual(context.system[0], words("the standing declaration"))
  assert.deepEqual(context.system[1], [{ kind: "json", value: { processor: { bindings: {}, system: declaration } } }])
  assert.equal(context.tools, undefined)
  assert.deepEqual(
    messagesOf(context).map((message) => [message["id"], message["role"]]),
    [
      [columnOf(asked), "user"],
      [columnOf(trapped.id), "assistant"],
      [columnOf(paired.id), "result"],
      [columnOf(halted.id), "assistant"],
    ],
  )
  assert.equal(canonicalText(context as unknown as Json), canonicalText(compile(processor.read, state.chain, state.registers) as unknown as Json))
  // what the model saw on its second cycle: the pair, the load's lead
  assert.equal(model.contexts.length, 2)
  const second = messagesOf(model.contexts[1] as Context)
  assert.deepEqual((second[2]?.["content"] as readonly Json[])[0], { kind: "json", value: { loaded: declaration, kind: "data", parents: [] } })
  // a new processor over the same tape: a fresh file, the same chain
  const again = new Processor(tape, new ScriptedModel([]))
  assert.equal(again.state().registers.system, undefined)
  assert.deepEqual(again.state().chain, state.chain)
})

test("the bundle — pairs retire in issue order by slot; a handler's records commit behind its pair and its writes apply after; a masked or unknown word and a throwing handler pair faults", async () => {
  const boom: Handler = () => {
    throw new Error("kaput")
  }
  const note = draftOf({ kind: "data", content: words("a note to bind") }, "world")
  const { processor } = fresh(
    [bundle({ tool: "put", args: { content: "value" } }, { tool: "nope", args: {} }, { tool: "boom", args: {} }, { tool: "bind", args: { name: "note", value: idOf(note) } }), say("ok")],
    { boom },
  )
  processor.commit([note])
  deliver(processor, "go")
  await processor.drain()
  const [trapped, halted] = outputs(processor) as [Block, Block]
  const paired = results(processor)
  assert.equal(paired.length, 4)
  assert.deepEqual(paired.map(atOf), [undefined, 1, 2, 3])
  assert.ok(paired.every((held) => held.body.kind === "result" && held.body.call === trapped.id))
  // each pair stands on the last: the output, then pair by pair
  assert.deepEqual(
    paired.map((held) => held.parents[0]),
    [trapped.id, paired[0]?.id, paired[1]?.id, paired[2]?.id],
  )
  assert.deepEqual(halted.parents, [paired[3]?.id])
  // slot 0: the put — the pair names its record by address, and the record stands BEHIND the pair, before the next one
  const stored = recordOf(paired[0] as Block)?.["put"] as Hash
  const order = processor.scan()
  assert.ok(order.indexOf(stored) > order.indexOf((paired[0] as Block).id) && order.indexOf(stored) < order.indexOf((paired[1] as Block).id))
  assert.equal(textOfBody((processor.read(stored) as Block).body), "value")
  assert.equal((processor.read(stored) as Block).provenance, "model")
  // slot 1: not callable — the fault names what may be called here
  assert.equal(faultNameOf(paired[1] as Block), "tool_not_callable")
  const callable = recordOf(paired[1] as Block)?.["callable"] as readonly string[]
  assert.ok(callable.includes("bind") && callable.includes("boom") && !callable.includes("nope"))
  // slot 2: the handler threw — the pair law never leaks
  assert.equal(faultNameOf(paired[2] as Block), "handler_failed")
  assert.equal(recordOf(paired[2] as Block)?.["observed"], "kaput")
  // slot 3: the bind's write applied after its pair
  assert.equal(recordOf(paired[3] as Block)?.["bound"], "note")
  assert.equal(processor.state().registers.bindings.get("note"), idOf(note))
})

test("recovery — an unanswered trap on the tape pairs with the processor's diagnosis at the first look; the pair law is total across a power cycle", async () => {
  const tape = new MemoryTape()
  const first = new Processor(tape, new ScriptedModel([]))
  const asked = deliver(first, "do it")
  // the machine died between the call and its result: the trap output stands alone
  first.commit([draftOf({ kind: "output", completion: { stop: "trap", content: [], calls: [{ tool: "load", args: { name: "x" } }, { tool: "grep", args: { query: "y" } }] } }, "model", asked)])
  const again = new Processor(tape, new ScriptedModel([say("after the restart")]))
  assert.equal(again.runnable(again.state().chain), true)
  assert.equal(unansweredTrap(again.read, again.state().chain)?.outstanding.length, 2)
  await again.drain()
  const paired = results(again)
  assert.equal(paired.length, 2)
  assert.deepEqual(paired.map(faultNameOf), ["call_unanswered", "call_unanswered"])
  assert.deepEqual(paired.map(atOf), [undefined, 1])
  assert.ok(paired.every((held) => held.provenance === "processor"))
  assert.deepEqual(outputs(again).map(stopOf), ["trap", "halt"])
  assert.equal(unansweredTrap(again.read, again.state().chain), undefined)
})

test("consumption by tag — a settled untagged turn draws the untagged slice alone; a tagged input neither runs the bare machine nor is drawn; a faulted turn draws nothing", async () => {
  const { processor } = fresh([say("base speaks"), say("never")])
  const thread = store(processor, "a thread's spawn event")
  const tagged = deliver(processor, "for the thread", thread)
  const plain = deliver(processor, "for the base")
  await processor.drain()
  const [spoken] = outputs(processor) as [Block]
  assert.deepEqual(spoken.parents, [plain])
  const after = processor.state().chain
  assert.deepEqual(after.inputQueue, [tagged])
  assert.equal(processor.runnable(after), false) // the bare machine idles: the tagged mail is not its own
  assert.equal(outputs(processor).length, 1)
  // a faulted turn (policy) consumes nothing: the queue stays outstanding and the next cycle draws it
  const { processor: refused } = fresh([{ stop: "policy", content: words("declined") }, say("now")])
  const queued = deliver(refused, "words")
  await refused.drain()
  const [declined, answered] = outputs(refused) as [Block, Block]
  assert.equal(stopOf(declined), "policy")
  assert.deepEqual(declined.parents, [])
  assert.deepEqual(answered.parents, [declined.id, queued])
})

// --- the one seam ----------------------------------------------------------

/** The tag path in miniature: the records wearing the tag, their drawn inputs, the slice. */
const selectionOf = (processor: Processor, chain: Chain, tag: Hash): ReadonlySet<Hash> => {
  const selected = new Set<Hash>()
  for (const { block, drawn } of walkWindow(processor.read, chain.tip)) {
    if (tagOf(processor.read, block) !== tag) continue
    selected.add(block.id)
    for (const input of drawn) selected.add(input)
  }
  for (const input of queueSliceOf(processor.read, chain.inputQueue, tag)) selected.add(input)
  return selected
}

test("the one seam — a dispatcher's run carries its own file, tag and selection; its commit moves the medium; a commit that moves nothing idles", async () => {
  const tape = new MemoryTape()
  const model = new ScriptedModel([trap("load", { name: "system" }), say("thread done")])
  const note = draftOf({ kind: "data", content: words("the dispatcher's note") }, "monitor")
  const file: Registers = { bindings: new Map() }
  let looks = 0
  const dispatch: Dispatcher = (state) => {
    looks += 1
    if (looks === 1) return { commit: [note] }
    const thread = state.registers.bindings.get("thread") as Hash
    const slice = queueSliceOf(processor.read, state.chain.inputQueue, thread)
    const top = state.chain.tip === undefined ? undefined : processor.read(state.chain.tip)
    const owed = top !== undefined && top.body.kind === "result" && tagOf(processor.read, top) === thread
    if (slice.length === 0 && !owed) return undefined
    return { run: { chain: state.chain, registers: file, tag: thread, selected: selectionOf(processor, state.chain, thread) } }
  }
  const processor = new Processor(tape, model, {}, { dispatch })
  const thread = store(processor, "spawn event")
  const declaration = store(processor, "the thread's declaration")
  writeRegister(processor.state().registers, { name: "thread", block: thread }) // the test's wiring: the dispatcher reads it off the state
  writeRegister(file, { name: "system", block: declaration })
  deliver(processor, "for the base") // never the thread's
  const task = deliver(processor, "task", thread)
  await processor.drain()
  // the dispatcher's commit stands; the thread ran on its own file, tagged, seeing only its own
  assert.ok(processor.read(idOf(note)) !== undefined)
  const [trapped, halted] = outputs(processor) as [Block, Block]
  assert.equal(trapped.body.kind === "output" && trapped.body.spawn, thread)
  assert.equal(halted.body.kind === "output" && halted.body.spawn, thread)
  assert.deepEqual(trapped.parents, [task, thread]) // the slice of its tag, never the base's mail; the tag rides as an edge by the closure law
  const [paired] = results(processor) as [Block]
  assert.equal(tagOf(processor.read, paired), thread)
  const seen = messagesOf(model.contexts[0] as Context)
  assert.deepEqual(seen.map((message) => message["id"]), [columnOf(task)])
  assert.deepEqual((model.contexts[0] as Context).system[0], words("the thread's declaration"))
  assert.equal(processor.state().registers.system, undefined) // the processor's own file untouched
  assert.deepEqual(processor.state().chain.inputQueue.map((held) => textOfBody((processor.read(held) as Block).body)), ["for the base"])
  assert.ok(looks >= 4)
  // a commit that moves nothing decided nothing: the loop idles, never livelocks
  let repeats = 0
  const { processor: idle } = fresh([], {}, {
    dispatch: () => {
      repeats += 1
      return { commit: [note] }
    },
  })
  await idle.drain()
  assert.equal(repeats, 2) // the first moved the medium, the second did not
})

// --- the arbiter, the wake, the wires -------------------------------------

test("the arbiter — a commit expecting a moved tip conflicts; an edge into the unwritten refuses; an earlier draft of the batch stands for a later one", () => {
  const { processor } = fresh([])
  const asked = deliver(processor, "a")
  processor.commit([draftOf({ kind: "output", completion: { stop: "halt", content: [] } }, "model", asked)], { tip: undefined })
  assert.throws(() => processor.commit([draftOf({ kind: "output", completion: { stop: "halt", content: words("late") } }, "model", asked)], { tip: undefined }), WriteConflict)
  const ghost = idOf(draftOf({ kind: "data", content: words("never written") }, "world"))
  assert.throws(() => processor.commit([draftOf({ kind: "data", content: [{ kind: "block", block: ghost }] }, "world")]), /not written/)
  const leaf = draftOf({ kind: "data", content: words("leaf") }, "world")
  const referencing = draftOf({ kind: "data", content: [{ kind: "block", block: idOf(leaf) }] }, "world")
  const [first, second] = processor.commit([leaf, referencing]) as [Block, Block]
  assert.equal(first.id, idOf(leaf))
  assert.deepEqual(second.parents, [first.id])
})

test("the write activates — over a watchable tape a committed input runs the cycle with no wake call anywhere", async () => {
  const tape = new WatchableTape(new MemoryTape())
  const processor = new Processor(tape, new ScriptedModel([say("woken")]))
  deliver(processor, "knock")
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(outputs(processor).map((held) => textOfBody(held.body)), ["woken"])
})

test("the budget — a pure trap loop is cut by the processor's watchdog after its slice, consuming nothing; outstanding work buys a fresh slice", async () => {
  const { processor, model } = fresh(
    Array.from({ length: 8 }, () => trap("load", { name: "system" })),
    {},
    { budget: 2 },
  )
  writeRegister(processor.state().registers, { name: "system", block: store(processor, "declaration") })
  deliver(processor, "go")
  await processor.drain()
  const first = outputs(processor)
  assert.deepEqual(first.map(stopOf), ["trap", "trap", "watchdog"])
  const cut = first[2] as Block
  assert.equal(cut.provenance, "processor")
  assert.equal(faultNameOf(cut), "budget_exhausted")
  assert.equal(model.contexts.length, 2)
  assert.equal(cyclesOf(processor.read, processor.state().chain), 0)
  assert.equal(processor.runnable(processor.state().chain), false)
  deliver(processor, "again")
  await processor.drain()
  assert.deepEqual(outputs(processor).map(stopOf), ["trap", "trap", "watchdog", "trap", "trap", "watchdog"])
})

test("the page fault — an overflow halves the live walk, records the act, and the turn retries smaller", async () => {
  class Narrow implements Model {
    readonly seen: Context[] = []
    complete(context: Context): Promise<Completion> {
      this.seen.push(context)
      if (context.messages.length > 3) return Promise.reject(new ContextOverflow("too big"))
      return Promise.resolve(say("fits"))
    }
  }
  const heard: string[] = []
  const narrow = new Narrow()
  const processor = new Processor(new MemoryTape(), narrow, {}, { backoffMs: 1, telemetry: (fault) => heard.push(fault) })
  for (const text of ["a", "b", "c"]) {
    deliver(processor, text)
    await processor.drain()
  }
  deliver(processor, "d")
  await processor.drain()
  const state = processor.state()
  assert.notEqual(state.registers.base, undefined)
  const cuts = outputs(processor).filter((held) => stopOf(held) === "watchdog")
  assert.ok(cuts.length >= 1)
  assert.ok(cuts.every((held) => faultNameOf(held) === "context_overflow" && held.provenance === "processor"))
  assert.equal(outputs(processor).filter((held) => stopOf(held) === "halt").length, 4)
  assert.deepEqual(state.chain.inputQueue, [])
  assert.ok(heard.includes("context_overflow"))
  assert.ok(!heard.includes("carrier_backoff"))
  // the window is the range base..tip: the cursor's own record is out of sight
  const visible = [...walkWindow(processor.read, state.chain.tip, state.registers.base)].map((step) => step.block.id)
  assert.ok(!visible.includes(state.registers.base as Hash))
  // the turn that served saw the halved window; the cuts before it saw the overflowing ones
  assert.ok((narrow.seen[narrow.seen.length - 1] as Context).messages.length <= 3)
  assert.ok(narrow.seen.length >= 2 + 4)
})

test("the carrier — a failing transport commits nothing and retries with a doubling backoff; a served cycle resets it", async () => {
  let calls = 0
  const flaky: Model = {
    complete: () => {
      calls += 1
      return calls < 3 ? Promise.reject(new Error("wire down")) : Promise.resolve(say("served"))
    },
  }
  const heard: { fault: string; detail: { readonly [key: string]: Json } }[] = []
  const processor = new Processor(new MemoryTape(), flaky, {}, { backoffMs: 2, telemetry: (fault, detail) => heard.push({ fault, detail }) })
  deliver(processor, "x")
  await processor.drain()
  assert.deepEqual(outputs(processor).map((held) => textOfBody(held.body)), ["served"])
  assert.equal(calls, 3)
  const backoffs = heard.filter((held) => held.fault === "carrier_backoff")
  assert.deepEqual(backoffs.map((held) => held.detail["waitMs"]), [2, 4])
})

test("the interrupt — the wire cuts the completion in flight; nothing commits; the loop looks again", async () => {
  let calls = 0
  const hanging: Model = {
    complete: (_context, signal) => {
      calls += 1
      if (calls > 1) return Promise.resolve(say("second wind"))
      return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))))
    },
  }
  const heard: string[] = []
  const processor = new Processor(new MemoryTape(), hanging, {}, { telemetry: (fault) => heard.push(fault) })
  deliver(processor, "x")
  const draining = processor.drain()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(processor.busy(processor.state().chain), true)
  processor.interrupt()
  await draining
  assert.deepEqual(outputs(processor).map((held) => textOfBody(held.body)), ["second wind"])
  assert.ok(heard.includes("turn_interrupted"))
  assert.equal(processor.busy(processor.state().chain), false)
})

// --- the instructions ------------------------------------------------------

test("bind — the one write word: names, abbreviations, control registers and paths resolve and pin; null unbinds; the mask is not bindable; ambiguity is never a guess", async () => {
  const { processor } = fresh([])
  const leaf = store(processor, "alpha")
  const manifest = (processor.commit([draftOf({ kind: "data", content: [{ kind: "json", value: { tree: { "a.md": leaf } } }, { kind: "block", block: leaf }] }, "world")])[0] as Block).id
  const registers = processor.state().registers
  const bound = await run("bind", frameOf(processor, { args: { name: "notes", value: leaf } }))
  assert.deepEqual(bound.content, [{ kind: "json", value: { bound: "notes", block: leaf } }, { kind: "block", block: leaf }])
  assert.deepEqual(bound.writes, [{ name: "notes", block: leaf }])
  apply(registers, bound)
  assert.equal(registers.bindings.get("notes"), leaf)
  // an abbreviation of eight hex — dressed or bare, any case
  const short = digestOf(leaf).slice(0, 8)
  assert.equal(recordOf(await run("bind", frameOf(processor, { args: { name: "x", value: short } })))?.["block"], leaf)
  assert.equal(recordOf(await run("bind", frameOf(processor, { args: { name: "x", value: `sha256:${short.toUpperCase()}` } })))?.["block"], leaf)
  // a path walks the manifest from a bound root; a control register answers resolution
  writeRegister(registers, { name: "root", block: manifest })
  assert.equal(recordOf(await run("bind", frameOf(processor, { args: { name: "system", value: "root/a.md" } })))?.["block"], leaf)
  writeRegister(registers, { name: "system", block: leaf })
  assert.equal(recordOf(await run("bind", frameOf(processor, { args: { name: "y", value: "system" } })))?.["block"], leaf)
  // null unbinds
  const unbound = await run("bind", frameOf(processor, { args: { name: "notes", value: null } }))
  assert.deepEqual(unbound.writes, [{ name: "notes", block: null }])
  assert.equal(recordOf(unbound)?.["unbound"], "notes")
  apply(registers, unbound)
  assert.equal(registers.bindings.get("notes"), undefined)
  // refusals — each the one envelope
  assert.equal(faultNameOf(await run("bind", frameOf(processor, { args: { name: "tools", value: leaf } }))), "mask_not_bindable")
  assert.equal(faultNameOf(await run("bind", frameOf(processor, { args: { name: "z" } }))), "value_missing")
  assert.equal(faultNameOf(await run("bind", frameOf(processor, { args: { value: leaf } }))), "name_missing")
  assert.equal(faultNameOf(await run("bind", frameOf(processor, { args: { name: "z", value: "no such name" } }))), "name_unknown")
  // ambiguity: two records sharing the prefix resolve to nothing
  const one = `sha256:${"ab".repeat(32)}` as Hash
  const two = `sha256:${"ab".repeat(4)}${"cd".repeat(28)}` as Hash
  assert.equal(resolve(processor.read, registers, "abababab", () => [one, two]), undefined)
  assert.equal(resolve(processor.read, registers, "abababab", () => [one]), one)
  assert.equal(resolve(processor.read, registers, `sha256:${digestOf(one).toUpperCase()}`), one) // wrong hex case restores
  assert.equal(resolve(processor.read, registers, 42), undefined)
})

test("mask — the one monotone write: it narrows by intersection, never clears, never loses bind; a masked word pairs tool_not_callable", async () => {
  const { processor } = fresh([])
  const registers = processor.state().registers
  const first = await run("mask", frameOf(processor, { args: { tools: ["bind", "load", "grep", "load"] } }))
  assert.deepEqual(first.writes, [{ name: "tools", tools: ["bind", "load", "grep"] }])
  apply(registers, first)
  assert.equal(faultNameOf(await run("mask", frameOf(processor, { args: { tools: ["load"] } }))), "mask_loses_bind")
  assert.equal(faultNameOf(await run("mask", frameOf(processor, { args: { tools: [] } }))), "tools_missing")
  const narrowed = await run("mask", frameOf(processor, { args: { tools: ["bind", "put"] } }))
  assert.deepEqual(narrowed.writes, [{ name: "tools", tools: ["bind"] }]) // put was never standing
  apply(registers, narrowed)
  assert.deepEqual(registers.tools, ["bind"])
  assert.deepEqual(projectRegisters(registers).mask, ["bind"])
  // through the machine: the mask projects into the context and gates the table
  const { processor: masked } = fresh([trap("grep", { query: "x" }), say("end")])
  writeRegister(masked.state().registers, { name: "tools", tools: ["bind", "load"] })
  deliver(masked, "go")
  await masked.drain()
  const [paired] = results(masked) as [Block]
  assert.equal(faultNameOf(paired), "tool_not_callable")
  assert.deepEqual(recordOf(paired)?.["callable"], ["bind", "load"])
  assert.deepEqual(compile(masked.read, masked.state().chain, masked.state().registers).tools, ["bind", "load"])
})

test("load and put — a read leads with { loaded, kind, parents } then the content; a value is one quiet record whose address the result names; identical values collapse; a tree resolves into the manifest", async () => {
  const { processor } = fresh([])
  const registers = processor.state().registers
  assert.equal(faultNameOf(await run("load", frameOf(processor, { args: { name: "system" } }))), "register_unset")
  assert.equal(faultNameOf(await run("load", frameOf(processor, { args: { name: "nothing" } }))), "name_unknown")
  assert.equal(faultNameOf(await run("load", frameOf(processor, { args: {} }))), "name_missing")
  const leaf = store(processor, "alpha")
  writeRegister(registers, { name: "system", block: leaf })
  const loaded = await run("load", frameOf(processor, { args: "system" })) // a bare string is the operand
  assert.deepEqual(loaded.content, [{ kind: "json", value: { loaded: leaf, kind: "data", parents: [] } }, { kind: "text", text: "alpha" }])
  // a descriptor loads with its blob, media type and size beside the lead
  const blob = addressOf(new TextEncoder().encode("payload"))
  const descriptor = (processor.commit([draftOf({ kind: "bytes", blob, mediaType: "text/plain", size: 7 }, "world")])[0] as Block).id
  assert.deepEqual(recordOf(await run("load", frameOf(processor, { args: { name: descriptor } }))), { loaded: descriptor, kind: "bytes", parents: [blob], blob, mediaType: "text/plain", size: 7 })
  // put: operands compose into one record; the result names its address; identical values collapse
  const put = await run("put", frameOf(processor, { args: { content: "note", json: { k: 1 } } }))
  assert.equal(put.appends?.length, 1)
  const draft = (put.appends ?? [])[0]
  assert.deepEqual(draft?.body, { kind: "data", content: [{ kind: "text", text: "note" }, { kind: "json", value: { k: 1 } }] })
  assert.equal(draft?.provenance, "model")
  assert.deepEqual(put.content, [{ kind: "json", value: { put: idOf(draft as never) } }])
  assert.deepEqual(await run("put", frameOf(processor, { args: { content: "note", json: { k: 1 } } })), put)
  // the tree convention: targets resolve to full addresses and ride as typed parts; blocks ride typed, deduplicated
  writeRegister(registers, { name: "a", block: leaf })
  const tree = await run("put", frameOf(processor, { args: { json: { tree: { "x.md": "a", "y.md": leaf }, note: "kept" }, blocks: ["a"] } }))
  const manifest = (tree.appends ?? [])[0]
  assert.deepEqual(manifest?.body, { kind: "data", content: [{ kind: "json", value: { tree: { "x.md": leaf, "y.md": leaf }, note: "kept" } }, { kind: "block", block: leaf }] })
  assert.deepEqual(manifestOf((manifest as never as Block).body), { "x.md": leaf, "y.md": leaf })
  // refusals
  assert.equal(faultNameOf(await run("put", frameOf(processor, { args: {} }))), "value_missing")
  assert.equal(faultNameOf(await run("put", frameOf(processor, { args: { json: { tree: { "../x": leaf } } } }))), "tree_name_invalid")
  assert.equal(faultNameOf(await run("put", frameOf(processor, { args: { json: { tree: { "x": "nowhere" } } } }))), "name_unknown")
  assert.equal(faultNameOf(await run("put", frameOf(processor, { args: { blocks: [1] } }))), "blocks_invalid")
  assert.equal(faultNameOf(await run("put", frameOf(processor, { args: { content: 5 } }))), "content_invalid")
})

test("grep — a read by content: folded case- and diacritic-insensitively, newest first, the whole tape; the asking call and its drawn inputs never answer; excerpts quote the record; the cap says when more stand", async () => {
  const { processor } = fresh([trap("grep", { query: "unicode words" }), say("end")])
  const old = store(processor, "Ünïcode Wörds stand here, early on the tape")
  const newer = store(processor, "later: UNICODE WORDS again")
  deliver(processor, "find the unicode words")
  await processor.drain()
  const [paired] = results(processor) as [Block]
  const found = recordOf(paired) as { readonly [key: string]: Json }
  assert.equal(found["query"], "unicode words")
  const matches = found["matches"] as readonly { readonly [key: string]: Json }[]
  assert.deepEqual(matches.map((held) => held["address"]), [newer, old])
  assert.ok(String(matches[1]?.["excerpt"]).includes("Ünïcode Wörds"))
  assert.equal(found["more"], undefined)
  // the cap
  for (let at = 0; at < 21; at += 1) store(processor, `needle ${at}`)
  const capped = recordOf(await run("grep", frameOf(processor, { args: "needle" }))) as { readonly [key: string]: Json }
  assert.equal((capped["matches"] as readonly Json[]).length, 20)
  assert.equal(capped["more"], true)
  assert.equal(faultNameOf(await run("grep", frameOf(processor, { args: { query: "  " } }))), "query_missing")
})

test("compact — the cursor moves to the chain block before the call; the cut must speak; a chain's first turn unbinds", async () => {
  const { processor } = fresh([
    say("first"),
    { stop: "trap", content: words("carry-over: the summary"), call: { tool: "compact", args: {} } },
    say("after the cut"),
    { stop: "trap", content: [], call: { tool: "compact", args: {} } },
  ])
  deliver(processor, "a")
  await processor.drain()
  const queued = deliver(processor, "b")
  await processor.drain()
  const [first, compacting, after] = outputs(processor) as [Block, Block, Block]
  const [paired] = results(processor) as [Block]
  const state = processor.state()
  assert.equal(state.registers.base, first.id)
  assert.deepEqual(recordOf(paired), { compacted: compacting.id, base: first.id })
  assert.match(textOfBody(paired.body), /base now names \[[0-9a-f]{12}\], the record before this turn/) // the result speaks in the model's frame
  assert.deepEqual(
    messagesOf(compile(processor.read, state.chain, state.registers)).map((message) => message["id"]),
    [columnOf(queued), columnOf(compacting.id), columnOf(paired.id), columnOf(after.id)],
  )
  // a mute cut refuses, and the cursor stands
  deliver(processor, "c")
  await processor.drain()
  assert.equal(faultNameOf(results(processor)[1] as Block), "carry_over_missing")
  assert.equal(processor.state().registers.base, first.id)
  // the first turn of a chain: nothing stands before the call — the cursor unbinds
  const { processor: young } = fresh([{ stop: "trap", content: words("nothing before me"), call: { tool: "compact", args: {} } }])
  deliver(young, "x")
  await young.drain()
  assert.equal(young.state().registers.base, undefined)
  assert.equal(recordOf(results(young)[0] as Block)?.["base"], null)
})

test("close — the terminal pair, one composer whoever asks; the fold reads it; the bare table holds the word, the composition masks it", async () => {
  const { processor } = fresh([])
  const pair = closeDrafts(undefined, "world")
  assert.equal(pair.length, 2)
  processor.commit(pair)
  assert.equal(processor.state().chain.status, "closed")
  assert.equal(processor.runnable(processor.state().chain), false)
  // the model's own close, unmasked: the bare processor's table holds the word
  const { processor: bare } = fresh([trap("close", {})])
  deliver(bare, "end me")
  await bare.drain()
  assert.equal(bare.state().chain.status, "closed")
  // masked off the model's set: the word is not callable, and the trace stays open
  const { processor: masked } = fresh([trap("close", {}), say("still here")])
  writeRegister(masked.state().registers, { name: "tools", tools: ["bind", "load"] })
  deliver(masked, "end me")
  await masked.drain()
  assert.equal(masked.state().chain.status, "open")
  assert.equal(faultNameOf(results(masked)[0] as Block), "tool_not_callable")
  // the declared set is the six words; the table holds seven
  assert.deepEqual(Object.keys(INSTRUCTION_TOOLS).sort(), ["bind", "compact", "grep", "load", "mask", "put"])
  assert.deepEqual(Object.keys(TRAP_TABLE).sort(), ["bind", "close", "compact", "grep", "load", "mask", "put"])
})

// --- admission, the column, the file -------------------------------------

test("admission — reference tokens in the model's words become typed edges: unique standing targets, the text untouched; unknown tokens stay text", async () => {
  const one = idOf(draftOf({ kind: "data", content: words("one") }, "world"))
  const two = idOf(draftOf({ kind: "data", content: words("two") }, "world"))
  const spoken = `see ${referenceOf(one)} and [${two}] and [deadbeef00] and ${referenceOf(one)} again`
  const { processor } = fresh([say(spoken)])
  store(processor, "one")
  store(processor, "two")
  deliver(processor, "cite")
  await processor.drain()
  const [output] = outputs(processor) as [Block]
  assert.deepEqual(contentOfBody(output.body), [{ kind: "text", text: spoken }, { kind: "block", block: one }, { kind: "block", block: two }])
  assert.ok(output.parents.includes(one) && output.parents.includes(two))
  assert.deepEqual(referencesOf(spoken), [columnOf(one), two, "deadbeef00", columnOf(one)])
  // the same admission, standing alone; a part already typed is not repeated
  const content: Content = [{ kind: "text", text: `[${two}]` }, { kind: "block", block: two }]
  assert.deepEqual(admit(processor.read, processor.scan, content), content)
})

test("the column and the token — twelve hex of the digest, the token its brackets", () => {
  const hash = `sha256:${"0123456789abcdef".repeat(4)}` as Hash
  assert.equal(columnOf(hash), "0123456789ab")
  assert.equal(referenceOf(hash), "[0123456789ab]")
})

test("the register file — one flat file, one write road, one projection", () => {
  const registers: Registers = { bindings: new Map() }
  const block = `sha256:${"ab".repeat(32)}` as Hash
  writeRegister(registers, { name: "system", block })
  writeRegister(registers, { name: "base", block })
  writeRegister(registers, { name: "notes", block })
  writeRegister(registers, { name: "tools", tools: ["bind"] })
  assert.deepEqual(projectRegisters(registers), { bindings: { notes: block }, control: { system: block, base: block }, mask: ["bind"] })
  writeRegister(registers, { name: "base", block: null })
  writeRegister(registers, { name: "notes", block: null })
  writeRegister(registers, { name: "tools", block: null })
  assert.deepEqual(projectRegisters(registers), { bindings: {}, control: { system: block } })
  assert.throws(() => writeRegister(registers, { name: "tools", block }), /set, never an address/)
})
