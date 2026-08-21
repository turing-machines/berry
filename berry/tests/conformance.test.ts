import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { canonicalText, addressOf } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { FileTape } from "../adapters/file-storage.ts"
import { MemoryTape } from "../adapters/memory-storage.ts"
import type { Draft } from "../tape/block.ts"
import { decodeBlock, draftOf, encodeDraft, idOf, resultOf } from "../tape/block.ts"
import { Processor } from "../processor/processor.ts"
import { WriteConflict, ContextOverflow } from "../processor/exceptions.ts"
import { namesOf, resolve } from "../processor/resolve.ts"
import { reach, readerOf } from "../tape/closure.ts"
import { foldChain, unansweredTrap } from "../processor/chain.ts"
import { compile } from "../processor/compile.ts"
import type { Handler } from "../processor/handler.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { SEND_TOOL, SWITCH_TOOL } from "../monitor/monitor.ts"
import { SPAWN_TOOL, STDIN_TOOL, STOP_TOOL } from "../world/processes.ts"
import { RUN_TOOL } from "../world/computer.ts"
import { WEB_FETCH_TOOL } from "../adapters/web-fetch.ts"
import { WEB_SEARCH_TOOL } from "../adapters/serper.ts"
import { readToolDefinitions } from "../world/tools.ts"
import type { Model } from "../model/model.ts"
import { ScriptedModel, bundle, say, trap } from "../adapters/scripted-model.ts"
import { Port } from "../world/port.ts"
import { mountDisk, provisionDisk } from "../world/disk.ts"
import { readTree } from "../world/tree.ts"
import { evict, workingSet } from "../monitor/evict.ts"
import { readSignature, signatureOf, signedDraft, verifySignature } from "../tape/sign.ts"
import { peerIdentity } from "../world/peer.ts"

/**
 * Conformance (ARCHITECTURE.md §12): the tests. One machine, one
 * register file, one chain — every law pinned by a check.
 */

const fixture = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  const processor = new Processor(tape, model)
  const port = new Port(processor)
  return { tape, model, processor, port }
}

const resultsOf = (processor: Processor, tape: MemoryTape): string[] => {
  const out: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "result") out.push(JSON.stringify(block.body.content))
  }
  return out
}

const kindsOf = (processor: Processor, tape: MemoryTape): (string | undefined)[] => {
  const out: (string | undefined)[] = []
  for (const hash of tape.scan()) out.push(processor.read(hash)?.body.kind)
  return out
}

test("§12.1 overwrite is unrepresentable — the tape has no write-at-address operation", () => {
  const tape = new MemoryTape()
  const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(tape)).filter((held) => held !== "constructor")
  assert.deepEqual(surface.sort(), ["append", "read", "scan"])
  // append takes bytes only: the address is the OUTPUT of the write
  assert.equal(tape.append.length, 1)
})

test("§12.2 the chain refolds bit-for-bit — erase all materializations, fold the one tape: deep-equal", async () => {
  const { tape, processor, port } = fixture([say("one"), say("two")])
  port.deliver("hello")
  await processor.drain()
  port.deliver("again")
  await processor.drain()
  const before = processor.state().chain
  processor.dropCaches()
  const after = processor.state().chain
  assert.deepEqual(after, before)
  assert.deepEqual(foldChain(tape, readerOf(tape)), before)
})

test("§12.2 the checkpoint is lawful — the advancing fold equals the fresh refold at every step, direct appends included", async () => {
  const { tape, processor, port } = fixture([trap("load", { name: "nowhere" }), say("done"), say("later")])
  const same = (): void => {
    assert.deepEqual(processor.state().chain, foldChain(tape, readerOf(tape)))
  }
  same() // empty tape
  port.deliver("go")
  same() // queued, undrawn
  await processor.drain()
  same() // a settled trap pair and a halt
  // writes that bypass the step — junk, a fork — meet the same derivation
  tape.append(new TextEncoder().encode("not a record"))
  tape.append(encodeDraft(draftOf({ kind: "output", completion: { stop: "halt", content: [] } }, "model")))
  same()
  port.deliver("again")
  await processor.drain()
  same()
})

test("§12.3 compilation is byte-identical — the same tip and registers compile to a byte-equal context, twice", async () => {
  const { processor, port } = fixture([say("noted")])
  processor.writeRegisters([{ name: "notes", block: port.put("stored notes") }])
  port.deliver("hello")
  await processor.drain()
  port.deliver("pending input stays queued")
  const state = processor.state()
  const one = compile(processor.read, state.chain, state.registers)
  const two = compile(processor.read, state.chain, state.registers)
  assert.equal(canonicalText(one as unknown as Json), canonicalText(two as unknown as Json))
})

test("§12.8 the one serializer is JCS (RFC 8785) — the appendix vector and the notation thresholds serialize byte-identically", () => {
  // the RFC's appendix vector: chars € $ U+000F LF A ' B " \ \ " /
  const tricky = "€$" + String.fromCharCode(0x0f) + "\n" + "A'B" + '"' + "\\" + "\\" + '"' + "/"
  const vector = {
    numbers: [333333333.33333329, 1e30, 4.5, 0.002, 1e-27],
    string: tricky,
    literals: [null, true, false],
  }
  const expected =
    '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$' +
    "\\u000f\\nA'B" +
    '\\"' +
    "\\\\\\\\" +
    '\\"' +
    '/"}'
  assert.equal(canonicalText(vector as unknown as Json), expected)
  // the ECMAScript notation thresholds — where a foreign implementation's
  // native float printer silently diverges (a one-byte drift is a fork of
  // every address)
  const thresholds: readonly [number, string][] = [
    [1e21, "1e+21"],
    [1e20, "100000000000000000000"],
    [1e16, "10000000000000000"],
    [1e-6, "0.000001"],
    [1e-7, "1e-7"],
    [5e-324, "5e-324"],
    [0.1 + 0.2, "0.30000000000000004"],
    [-0, "0"],
  ]
  for (const [value, text] of thresholds) assert.equal(canonicalText(value as unknown as Json), text)
  // key order is UTF-16 code units (JCS §3.2.3): the surrogate pair sorts
  // before the fullwidth BMP character, where a code-point sort inverts them
  assert.equal(canonicalText({ "！": 1, "\u{1F600}": 2 } as unknown as Json), '{"\u{1F600}":2,"！":1}')
})

test("§4 the context tag's grammar — spawn is absent or a canonical address, never null or junk (parity with berry.py)", () => {
  const zeros = ("sha256:" + "0".repeat(64)) as Hash
  const bytes = (line: string): Uint8Array => new TextEncoder().encode(line)
  // present-and-null and a non-address refuse on both sides — a record
  // that decodes on one side alone forks the fold
  assert.equal(decodeBlock(zeros, bytes('{"body":{"content":[],"kind":"input","spawn":null},"parents":[],"provenance":"world"}')), undefined)
  assert.equal(decodeBlock(zeros, bytes('{"body":{"completion":{"content":[],"stop":"halt"},"kind":"output","spawn":"junk"},"parents":[],"provenance":"model"}')), undefined)
  // a canonical tag decodes — the control line
  const tagged = decodeBlock(zeros, bytes(`{"body":{"completion":{"content":[],"stop":"halt"},"kind":"output","spawn":"${zeros}"},"parents":["${zeros}"],"provenance":"model"}`))
  assert.ok(tagged !== undefined && tagged.body.kind === "output" && tagged.body.spawn === zeros)
  // the closure law: a tagged draft's spawn is a parent, laid by the one composer
  const draft = draftOf({ kind: "output", completion: { stop: "halt", content: [] }, spawn: zeros }, "model")
  assert.ok(draft.parents.includes(zeros))
})

test("§12.4 one writer — everything but the step and the ports is out of the writing port's reach", () => {
  // observed at the source seam: no derivation module touches the one :=
  const instructions = readFileSync(join(import.meta.dirname, "..", "processor", "instructions.ts"), "utf8")
  assert.ok(!instructions.includes("tape/tape"), "instructions must not import the tape")
  assert.ok(!instructions.includes(".commit("), "a handler never commits")
  for (const [dir, file] of [
    ["processor", "instructions.ts"],
    ["processor", "handler.ts"],
    ["processor", "resolve.ts"],
    ["processor", "chain.ts"],
    ["processor", "compile.ts"],
    ["processor", "registers.ts"],
    ["processor", "policy.ts"],
    ["processor", "loop.ts"],
    ["processor", "state.ts"],
    ["processor", "exceptions.ts"],
    ["model", "model.ts"],
  ] as const) {
    const source = readFileSync(join(import.meta.dirname, "..", dir, file), "utf8")
    assert.ok(!source.includes(".append("), `${file}: only the step and the ports write`)
  }
})

test("§12.5 the write activates — delivery activates the machine without a hand-written activation call", async () => {
  const { processor, port } = fixture([say("answered")])
  // the machine references no wake/activate method: activation is the derivation's own act
  const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(processor))
  assert.ok(surface.every((name) => !/wake|activate|notify/i.test(name)))
  port.deliver("knock")
  await processor.drain()
  const tip = processor.read(processor.state().chain.tip as Hash)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "halt")
})

test("§11 the contract: the trap table holds exactly the six — movement, naming and privilege; ending is the operator's", () => {
  assert.deepEqual(Object.keys(TRAP_TABLE).sort(), ["bind", "compact", "grep", "load", "mask", "put"])
})

test("bind writes a register and the result records the act — the step applies, the tape explains", async () => {
  const placed = idOf(draftOf({ kind: "data", content: [{ kind: "text", text: "the notes" }] }, "world"))
  const { tape, processor, port } = fixture([trap("bind", { name: "notes", value: placed as string }), say("bound")])
  assert.equal(port.put("the notes"), placed) // an address is a function of content
  port.deliver("bind my notes")
  await processor.drain()
  assert.equal(processor.state().registers.bindings.get("notes"), placed)
  assert.deepEqual(kindsOf(processor, tape), ["data", "input", "output", "result", "output"])
})

test("registers are volatile — a new machine over the same tape starts with a fresh file", async () => {
  const placed = idOf(draftOf({ kind: "data", content: [{ kind: "text", text: "standing" }] }, "world"))
  const { tape, processor, port } = fixture([trap("bind", { name: "notes", value: placed as string }), say("ok")])
  port.put("standing")
  port.deliver("go")
  await processor.drain()
  assert.equal(processor.state().registers.bindings.get("notes"), placed)
  // power-off, power-on: the tape keeps the trace; the registers do not survive
  const reborn = new Processor(tape, new ScriptedModel([]))
  assert.equal(reborn.state().registers.bindings.get("notes"), undefined)
  assert.deepEqual(reborn.state().chain, processor.state().chain) // the chain's facts refold whole
})

test("attenuation (§7): the mask narrows, never widens, never clears, never loses bind", async () => {
  const { processor, port } = fixture([
    trap("mask", { tools: ["bind", "mask", "load"] }), // narrows
    say("narrowed"),
    trap("mask", { tools: ["bind", "mask", "load", "close"] }), // widening refused
    say("held"),
    trap("bind", { name: "tools", value: null }), // the mask is not bindable — its own word rules
    say("held again"),
    trap("mask", { tools: ["load", "mask"] }), // losing bind refused
    say("done"),
  ])
  port.deliver("narrow")
  await processor.drain()
  assert.deepEqual(processor.state().registers.tools, ["bind", "mask", "load"])
  port.deliver("widen")
  await processor.drain()
  assert.deepEqual(processor.state().registers.tools, ["bind", "mask", "load"]) // unmoved
  port.deliver("clear")
  await processor.drain()
  assert.deepEqual(processor.state().registers.tools, ["bind", "mask", "load"]) // unmoved — and bind tools stated its own word
  port.deliver("lock out")
  await processor.drain()
  assert.deepEqual(processor.state().registers.tools, ["bind", "mask", "load"]) // bind survives every road
})

test("the mask enforces and the faults state — tool_masked and tool_unknown carry what is callable", async () => {
  const { tape, processor, port } = fixture([
    trap("mask", { tools: ["bind", "mask"] }),
    say("masked"),
    trap("load", { name: "system" }), // masked off
    say("refused"),
    trap("ghost", {}), // unknown
    say("done"),
  ])
  port.deliver("go")
  await processor.drain()
  port.deliver("try close")
  await processor.drain()
  port.deliver("try ghost")
  await processor.drain()
  const results = resultsOf(processor, tape)
  assert.match(String(results[1]), /tool_masked/)
  assert.match(String(results[1]), /"callable":\["bind","mask"\]/)
  assert.match(String(results[2]), /tool_unknown/)
  assert.equal(processor.state().chain.status, "open") // the masked close closed nothing
})

test("the pairing law is total — a trap without a call pairs immediately with a diagnostic fault", async () => {
  const { tape, processor, port } = fixture([{ stop: "trap", content: [] }, say("recovered")])
  port.deliver("go")
  await processor.drain()
  assert.match(String(resultsOf(processor, tape)[0]), /call_missing/)
  const tip = processor.read(processor.state().chain.tip as Hash)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "halt")
})

test("the registers are memory-mapped — load reads a control register, an unset one and the mask state", async () => {
  const { tape, processor, port } = fixture([
    trap("load", { name: "system" }),
    trap("load", { name: "model" }),
    trap("load", { name: "tools" }),
    say("done"),
  ])
  const declaration = port.put("You are the machine.")
  processor.writeRegisters([{ name: "system", block: declaration }])
  port.deliver("read your registers")
  await processor.drain()
  const results = resultsOf(processor, tape)
  assert.match(String(results[0]), /You are the machine/) // the register answered resolution
  assert.match(String(results[1]), /register_unset/)
  assert.match(String(results[1]), /bind model sets it/)
  assert.match(String(results[2]), /register_not_a_block/)
})

test("the register file projects as a mapped region — the model reads its own registers by ordinary fetch", async () => {
  const { processor, port } = fixture([say("seen")])
  const pin = port.put("declaration")
  processor.writeRegisters([
    { name: "system", block: pin },
    { name: "disk", block: pin },
  ])
  port.deliver("look")
  await processor.drain()
  const context = compile(processor.read, processor.state().chain, processor.state().registers)
  const region = canonicalText(context.system as unknown as Json)
  assert.match(region, /"processor":/)
  assert.match(region, /"disk":/)
  assert.match(region, /"system":/)
})

test("the visibility cursor — the window begins after the block `after` names; the tape keeps everything", async () => {
  const { processor, port } = fixture([say("first"), say("second")])
  port.deliver("one")
  await processor.drain()
  const cut = processor.state().chain.tip as Hash
  port.deliver("two")
  await processor.drain()
  processor.writeRegisters([{ name: "after", block: cut }])
  const context = compile(processor.read, processor.state().chain, processor.state().registers)
  const text = canonicalText(context.messages as unknown as Json)
  assert.ok(!text.includes("first")) // before the cursor: out of view
  assert.match(text, /second/)
})

test("the visibility cursor refuses to leave the chain — a data block would silently unbound the window", async () => {
  const { tape, processor, port } = fixture([
    trap("bind", { name: "after", value: "notes" }),
    say("stated"),
  ])
  const notes = port.put("stored data, not a chain block")
  processor.writeRegisters([{ name: "notes", block: notes }])
  port.deliver("try it")
  await processor.drain()
  assert.equal(processor.state().registers.after, undefined) // nothing moved
  assert.match(String(resultsOf(processor, tape)[0]), /after_not_on_chain/) // the silence became a diagnostic
})

test("the bundle (VLIW): the model's calls run OVERLAPPED and retire in issue order — one pair per slot", async () => {
  const tape = new MemoryTape()
  const gates: (() => void)[] = []
  const slow: Handler = ({ args }) =>
    new Promise((resolve) => {
      gates.push(() => resolve({ content: [{ kind: "json", value: { served: args } }] }))
    })
  const model = new ScriptedModel([bundle({ tool: "slow", args: "first" }, { tool: "slow", args: "second" }), say("after")])
  const processor = new Processor(tape, model, { ...TRAP_TABLE, slow })
  const port = new Port(processor)
  port.deliver("go")
  const settling = processor.drain()
  await new Promise((wake) => setTimeout(wake, 25))
  assert.equal(gates.length, 2) // both handlers IN FLIGHT together — the bundle overlaps
  gates[1]?.() // the second slot finishes FIRST…
  await new Promise((wake) => setTimeout(wake, 10))
  gates[0]?.()
  await settling
  const results = [...tape.scan()].map((hash) => processor.read(hash)).filter((held) => held?.body.kind === "result")
  assert.equal(results.length, 2)
  // …and the pairs still commit in ISSUE order, each naming its slot
  assert.match(JSON.stringify(results[0]?.body), /first/)
  assert.match(JSON.stringify(results[1]?.body), /second/)
  assert.equal(results[1]?.body.kind === "result" ? results[1].body.at : undefined, 1)
  assert.equal(processor.runnable(processor.state()), false) // the turn settled whole
})

test("recovery is total over bundles — a half-paired bundle heals its remaining slots at power-on", () => {
  const tape = new MemoryTape()
  // forge the crash: a two-call bundle with only slot 0 paired
  const outputDraft = draftOf(
    { kind: "output", completion: { stop: "trap", content: [], calls: [{ tool: "load", args: {} }, { tool: "load", args: {} }] } },
    "model",
  )
  tape.append(encodeDraft(outputDraft))
  tape.append(encodeDraft(resultOf(idOf(outputDraft), [{ kind: "json", value: { ok: 0 } }])))
  const processor = new Processor(tape, new ScriptedModel([]))
  const results = [...tape.scan()].map((hash) => processor.read(hash)).filter((held) => held?.body.kind === "result")
  assert.equal(results.length, 2) // construction healed the outstanding slot
  assert.equal(results[1]?.body.kind === "result" ? results[1].body.at : undefined, 1)
  assert.match(JSON.stringify(results[1]?.body), /machine_restarted/)
  assert.equal(unansweredTrap(processor.read, processor.state().chain), undefined) // the pairing law is whole again
})

test("load of a bytes descriptor carries the file itself — the descriptor rides the result as a typed part", async () => {
  const { tape, processor, port } = fixture([trap("load", { name: "shot" }), say("shown")])
  const blob = addressOf(new Uint8Array([1, 2, 3]))
  const [descriptor] = port.commit([draftOf({ kind: "bytes", blob, mediaType: "image/png", size: 3 }, "world")])
  assert.ok(descriptor !== undefined)
  processor.writeRegisters([{ name: "shot", block: descriptor.id }])
  port.deliver("show it")
  await processor.drain()
  const pair = [...tape.scan()].map((hash) => processor.read(hash)).find((held) => held?.body.kind === "result")
  assert.ok(pair !== undefined && pair.body.kind === "result")
  assert.match(JSON.stringify(pair.body.content), /image\/png/) // the facts speak
  assert.ok(pair.body.content.some((part) => part.kind === "block" && part.block === descriptor.id)) // the file rides typed
  assert.ok(pair.parents.includes(descriptor.id)) // the referential closure law carries it into every closure
})

test("an absolute filesystem path states its class — the walk starts at a bound name", async () => {
  const { tape, processor, port } = fixture([trap("load", { name: "/home/user/disk/workspace/shot.png" }), say("stated")])
  port.deliver("go")
  await processor.drain()
  const taught = String(resultsOf(processor, tape)[0])
  assert.match(taught, /name_unknown/)
  assert.match(taught, /BOUND NAME/)
})

test("junk cannot crash the fold — raw bytes and unknown kinds read inert, the chain holds", async () => {
  const { tape, processor, port } = fixture([say("fine")])
  port.deliver("go")
  await processor.drain()
  const before = processor.state().chain
  tape.append(new TextEncoder().encode("not json at all"))
  tape.append(encodeDraft(draftOf({ kind: "hologram", shimmer: true } as never, "world")))
  processor.dropCaches()
  assert.deepEqual(processor.state().chain, before) // inert, not fatal
})

test("identical content collapses — committed twice is one block; stored data queues nowhere", () => {
  const { tape, processor, port } = fixture([])
  const first = port.put("the same words")
  const second = port.put("the same words")
  assert.equal(first, second)
  assert.equal([...tape.scan()].length, 1)
  assert.equal(processor.state().chain.inputQueue.length, 0) // data is inert until fetched
  assert.equal(processor.runnable(processor.state()), false)
})

test("an input is an event — the same words at two moments are two blocks, never one", async () => {
  const { processor, port } = fixture([say("one"), say("two")])
  port.deliver("yes")
  port.deliver("yes") // queued back-to-back: the second leads with the first
  assert.equal(processor.state().chain.inputQueue.length, 2)
  await processor.drain()
  port.deliver("yes") // after consumption: a fresh moment, a fresh event
  assert.equal(processor.state().chain.inputQueue.length, 1)
})

test("the trajectory is the chain — a forked or unchained write is inert to the fold", async () => {
  const { tape, processor, port } = fixture([say("real")])
  port.deliver("go")
  await processor.drain()
  const tip = processor.state().chain.tip
  // a result cannot start or fork a chain: wrong parents are inert
  tape.append(encodeDraft(draftOf({ kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "fork" }] } }, "model")))
  processor.dropCaches()
  assert.equal(processor.state().chain.tip, tip) // the fork did not move the tip
})

test("a fault re-binds nothing — a failed bind leaves the register file untouched, structurally", async () => {
  const { processor, port } = fixture([trap("bind", { name: "notes", value: "no-such-name" }), say("stated")])
  port.deliver("go")
  await processor.drain()
  assert.equal(processor.state().registers.bindings.size, 0) // a failure returns no writes — nothing to forget
})

test("a record writes addresses one way — an uppercase parent is not a record; model-written case restores", async () => {
  const junk: Draft = {
    parents: ["SHA256:" + "A".repeat(64)] as never,
    body: { kind: "data", content: [] },
    provenance: "world",
  }
  const { tape, processor, port } = fixture([])
  const before = [...tape.scan()].length
  tape.append(encodeDraft(junk))
  processor.dropCaches()
  // the appended bytes are not a record: the reader refuses them
  const decoded = [...tape.scan()].map((hash) => processor.read(hash)).filter((held) => held !== undefined)
  assert.equal(decoded.length, before)
  // a model-written UPPERCASE address restores through the tolerant reader
  const placed = port.put("case study")
  const { processor: m2, port: p2, tape: t2 } = fixture([
    trap("bind", { name: "doc", value: (placed as string).toUpperCase().replace("SHA256:", "sha256:") }),
    say("ok"),
  ])
  p2.put("case study")
  p2.deliver("go")
  await m2.drain()
  assert.equal(m2.state().registers.bindings.get("doc"), placed)
  void t2
  // and a BARE digest restores its dress: a live model wrote the hex
  // without the prefix four faults in a row
  const { processor: m3, port: p3 } = fixture([trap("bind", { name: "bare", value: (placed as string).slice("sha256:".length) }), say("ok")])
  p3.put("case study")
  p3.deliver("go")
  await m3.drain()
  assert.equal(m3.state().registers.bindings.get("bare"), placed)
})

test("extension is additive — a record with an unknown envelope field reads whole; the field carries no load", () => {
  const { tape, processor } = fixture([])
  const bytes = new TextEncoder().encode(
    JSON.stringify({ parents: [], body: { kind: "data", content: [{ kind: "text", text: "x" }] }, provenance: "world", vintage: 2033 }),
  )
  const id = tape.append(bytes)
  const block = processor.read(id)
  assert.ok(block !== undefined && block.body.kind === "data")
})

test("the seed law: a disk is born from the seed, an existing disk is never touched, a fresh start is the seed again", () => {
  const seed = mkdtempSync(join(tmpdir(), "berry-seed-"))
  const home = mkdtempSync(join(tmpdir(), "berry-machine-"))
  try {
    writeFileSync(join(seed, "system.md"), "the primal declaration\n")
    mkdirSync(join(seed, "routines"))
    writeFileSync(join(seed, "routines", "r.md"), "a routine\n")
    const disk = join(home, "disk")
    assert.equal(provisionDisk(seed, disk), true) // born
    assert.equal(readFileSync(join(disk, "system.md"), "utf8"), "the primal declaration\n")
    assert.equal(readFileSync(join(disk, "routines", "r.md"), "utf8"), "a routine\n")
    assert.ok(existsSync(join(disk, "workspace"))) // the workspace starts empty — droppings are the machine's, never the seed's
    // the machine rewrites its own disk; the seed stays pristine
    writeFileSync(join(disk, "system.md"), "the machine's own words\n")
    assert.equal(provisionDisk(seed, disk), false) // an existing disk is never touched
    assert.equal(readFileSync(join(disk, "system.md"), "utf8"), "the machine's own words\n")
    assert.equal(readFileSync(join(seed, "system.md"), "utf8"), "the primal declaration\n")
    // erasing the machine's directory erases the disk with the tape —
    // the next power-on is a fresh copy of the seed
    rmSync(disk, { recursive: true, force: true })
    assert.equal(provisionDisk(seed, disk), true)
    assert.equal(readFileSync(join(disk, "system.md"), "utf8"), "the primal declaration\n")
  } finally {
    rmSync(seed, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test("wrong bytes cannot be served — a tampered log line loses its address; identity is content", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-tamper-"))
  try {
    const tape = new FileTape(dir)
    const processor = new Processor(tape, new ScriptedModel([]))
    const port = new Port(processor)
    const placed = port.put("the truth")
    const path = join(dir, "tape.log")
    writeFileSync(path, readFileSync(path, "utf8").replace("the truth", "the lies!"), "utf8")
    const again = new FileTape(dir)
    assert.throws(() => again.read(placed), /no longer hash|unknown/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("close is atomic and the operator's alone — a closed machine with an unanswered call is unrepresentable", async () => {
  // the model's table holds no close: a hallucinated close states
  const { processor, port } = fixture([trap("close", {}), say("stated")])
  port.deliver("enough")
  await processor.drain()
  assert.equal(processor.state().chain.status, "open") // the model cannot shut the machine down
  port.close()
  const state = processor.state()
  assert.equal(state.chain.status, "closed")
  assert.equal(unansweredTrap(processor.read, state.chain), undefined)
  assert.equal(processor.runnable(state), false) // a closed trace has nothing runnable — the close pair is terminal
  assert.throws(() => port.deliver("more"), /closed/)
  // the world road: same shape
  const world = fixture([say("hi")])
  world.port.deliver("hello")
  await world.processor.drain()
  world.port.close()
  const closed = world.processor.state()
  assert.equal(closed.chain.status, "closed")
  assert.equal(unansweredTrap(world.processor.read, closed.chain), undefined)
  world.port.close() // idempotent: a second close is quiet
})

test("recovery heals — a dangling trap pairs at power-on with a diagnostic fault, zero migration", async () => {
  const { tape, processor, port } = fixture([say("fine")])
  port.deliver("go")
  await processor.drain()
  const tip = processor.state().chain.tip as Hash
  // the wound: a trap output commits with no pair (a crash mid-step)
  const wound = draftOf({ kind: "output", completion: { stop: "trap", content: [], call: { tool: "load", args: {} } } }, "model", tip)
  tape.append(encodeDraft(wound))
  const healed = new Processor(tape, new ScriptedModel([]))
  const state = healed.state()
  assert.equal(unansweredTrap(healed.read, state.chain), undefined)
  const pair = healed.read(state.chain.tip as Hash)
  assert.ok(pair !== undefined && pair.body.kind === "result")
  assert.match(canonicalText(pair.body.content as unknown as Json), /machine_restarted/)
})

test("power-on mounts the disk — the closure commits, the registers write from its control registers", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-disk-"))
  try {
    writeFileSync(join(dir, "system.md"), "You are a helpful machine.", "utf8")
    const { tape, processor, port } = fixture([])
    const disk = mountDisk(processor, port, dir)
    const registers = processor.state().registers
    assert.equal(registers.bindings.get("disk"), disk.root)
    assert.ok(registers.system !== undefined)
    const system = processor.read(registers.system)
    assert.ok(system !== undefined)
    assert.match(canonicalText(system.body as unknown as Json), /helpful machine/)
    // an unchanged disk costs nothing: identical records collapse
    const before = [...tape.scan()].length
    mountDisk(processor, port, dir)
    assert.equal([...tape.scan()].length, before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("erasure behind the visibility watermark is invisible — the reader is total under a pruned tape", async () => {
  const { tape, processor, port } = fixture([say("one"), say("two"), say("three")])
  const pin = port.put("system declaration")
  processor.writeRegisters([{ name: "system", block: pin }])
  port.deliver("first")
  await processor.drain()
  port.deliver("second")
  await processor.drain()
  const cut = processor.state().chain.tip as Hash // the second output becomes the visibility watermark
  processor.writeRegisters([{ name: "after", block: cut }])
  port.deliver("third")
  await processor.drain()
  const before = processor.state()
  const context = compile(processor.read, before.chain, before.registers)
  // the medium evicts: survivors = the working set the eviction program
  // derives (§9) — the control registers' pinned reach, the window walk with its
  // drawn inputs, the queue; copied in tape order (compaction),
  // everything behind the watermark dropped, its addresses surviving only as
  // names inside the survivors
  const visible = workingSet(processor.read, before.chain, { system: pin, after: cut })
  const prunedTape = new MemoryTape()
  for (const hash of tape.scan()) if (visible.has(hash)) prunedTape.append(tape.read(hash))
  assert.ok([...prunedTape.scan()].length < [...tape.scan()].length) // something is truly gone
  const reborn = new Processor(prunedTape, new ScriptedModel([]))
  reborn.writeRegisters([
    { name: "system", block: pin },
    { name: "after", block: cut }, // the watermark's name survives; its bytes need not
  ])
  const after = reborn.state()
  assert.equal(after.chain.tip, before.chain.tip) // the tip is unchanged
  assert.equal(after.chain.status, before.chain.status)
  assert.deepEqual(after.chain.inputQueue, before.chain.inputQueue)
  // the law of lawful erasure: no future compile changes by a byte
  const recompiled = compile(reborn.read, after.chain, after.registers)
  assert.equal(canonicalText(recompiled as unknown as Json), canonicalText(context as unknown as Json))
  assert.ok(reach(reborn.read, after.chain.tip as Hash).size > 0) // reach terminates over the holes
})

test("the eviction program compacts the medium and proves the law — orphans die, pins survive whole, the compile is byte-identical", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-evict-"))
  try {
    writeFileSync(join(dir, "system.md"), "You are v1.", "utf8")
    const { tape, processor, port } = fixture([say("one"), say("two")])
    const first = mountDisk(processor, port, dir)
    port.deliver("hello")
    await processor.drain()
    // the disk changes: a new closure commits, the old version's records orphan
    writeFileSync(join(dir, "system.md"), "You are v2, larger and different.", "utf8")
    const second = mountDisk(processor, port, dir)
    assert.notEqual(second.root, first.root)
    port.deliver("again")
    await processor.drain()
    const state = processor.state()
    const system = state.registers.system as Hash
    assert.ok(system !== undefined)
    const compacted = new MemoryTape()
    const report = evict(tape, compacted, { system, pins: [second.root] })
    assert.ok(report.evicted > 0) // v1's orphans are truly gone
    assert.equal(report.kept + report.evicted, [...tape.scan()].length)
    // a reborn machine over the compacted medium: same facts, same bytes
    const reborn = new Processor(compacted, new ScriptedModel([]))
    reborn.writeRegisters([
      { name: "system", block: system },
      { name: "disk", block: second.root },
    ])
    assert.deepEqual(reborn.state().chain, state.chain)
    assert.equal(
      canonicalText(compile(reborn.read, reborn.state().chain, reborn.state().registers) as unknown as Json),
      canonicalText(compile(processor.read, state.chain, state.registers) as unknown as Json),
    )
    // the pinned partition reads back whole off the compacted medium
    assert.deepEqual(readTree(reborn.read, second.root), readTree(processor.read, second.root))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("unlawful erasure is unconstructible — a watermark that would fork the fold refuses, and nothing is believed", async () => {
  const { tape, processor, port } = fixture([say("one"), say("two")])
  port.deliver("a")
  await processor.drain()
  const early = processor.state().chain.tip as Hash
  port.deliver("b")
  await processor.drain()
  const tip = processor.state().chain.tip as Hash
  // the watermark at the very tip with an old chain block pinned: on the
  // compacted medium that survivor would start a forked chain — the
  // proof runs before the medium believes anything, and refuses
  assert.throws(() => evict(tape, new MemoryTape(), { after: tip, pins: [early] }), /fold's facts changed .* discard the target/)
})

test("the supervisor preempts a runaway — a trap loop spends its slice, the preemption is the machine's own watchdog, the processor goes honestly idle", async () => {
  const tape = new MemoryTape()
  const model = new ScriptedModel([
    trap("load", { name: "nothing" }),
    trap("load", { name: "nothing" }),
    trap("load", { name: "nothing" }),
    trap("load", { name: "nothing" }),
    trap("load", { name: "nothing" }),
  ])
  const processor = new Processor(tape, model, TRAP_TABLE, { budget: 2 })
  const port = new Port(processor)
  port.deliver("run forever")
  await processor.drain()
  // exactly two model calls spent, then the preemption — the reel's tail never ran
  assert.equal(model.contexts.length, 2)
  const tip = processor.read(processor.state().chain.tip as Hash)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "watchdog")
  assert.equal(tip.provenance, "processor") // the supervisor's preemption, never the model's words
  assert.match(canonicalText(tip.body.kind === "output" ? (tip.body.completion.content as unknown as Json) : null), /budget_exhausted/)
  assert.equal(processor.runnable(processor.state()), false) // the pending work is preempted: honestly idle
  // the preemption is the next slice's boundary: the world's write buys a fresh slice
  port.deliver("carry on")
  await processor.drain()
  assert.equal(model.contexts.length, 4) // two more cycles, then preempted again — never the reel's fifth
  assert.equal(processor.runnable(processor.state()), false)
  // the trace tells the model on its next compile: the first preemption is in its window
  assert.match(canonicalText(model.contexts[2] as unknown as Json), /budget_exhausted/)
})

test("the budget shadows no lawful work — a settling turn never meets the supervisor", async () => {
  const tape = new MemoryTape()
  const model = new ScriptedModel([trap("load", { name: "x" }), say("done")])
  const processor = new Processor(tape, model, TRAP_TABLE, { budget: 2 })
  const port = new Port(processor)
  port.deliver("go")
  await processor.drain()
  const tip = processor.read(processor.state().chain.tip as Hash)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "halt")
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "output") assert.notEqual(block.body.completion.stop, "watchdog")
  }
})

test("the reach carries a closure whole and the advance gate races cleanly", async () => {
  const { tape, processor, port } = fixture([say("one")])
  port.deliver("go")
  await processor.drain()
  const tip = processor.state().chain.tip as Hash
  const held = reach(processor.read, tip)
  assert.ok(held.size >= 2) // the output and its consumed input at least
  // CAS: a stale expectation refuses
  assert.throws(
    () => processor.commit([draftOf({ kind: "data", content: [] }, "world")], { tip: ("sha256:" + "1".repeat(64)) as Hash }),
    WriteConflict,
  )
  void tape
})

test("control rides the code — resident tools carry their wire beside the handler, the partition holds none", () => {
  const resident = [SWITCH_TOOL, SEND_TOOL, RUN_TOOL, SPAWN_TOOL, STDIN_TOOL, STOP_TOOL, WEB_FETCH_TOOL, WEB_SEARCH_TOOL]
  for (const wire of resident) {
    assert.match(wire.name, /^[a-zA-Z0-9_-]{1,64}$/) // wire-safe, the reader's own law
    assert.ok(wire.description.length > 0, `${wire.name}: a wire without a description states nobody`)
  }
  // the workspace is content, writable by any run program; a partition file
  // wearing a resident name would put the control blob store in its reach —
  // the SEED is where every machine's partition is born, so it is the
  // one place the collision can be pinned ahead of any machine
  const names = new Set(resident.map((held) => held.name))
  for (const wire of readToolDefinitions(join(import.meta.dirname, "..", "seed", "tools"))) {
    assert.ok(!names.has(wire.name), `resident tool ${wire.name} must not read its wire from the partition`)
  }
})

test("the machine check: a failed carrier backs off and retries — the tape stays clean of transport noise", async () => {
  const tape = new MemoryTape()
  let calls = 0
  const heard: string[] = []
  const flaky: Model = {
    complete: async () => {
      calls += 1
      if (calls < 3) throw new Error("ECONNREFUSED — the carrier is down")
      return { stop: "halt", content: [{ kind: "text", text: "through" }] }
    },
  }
  const processor = new Processor(tape, flaky, TRAP_TABLE, { backoffMs: 5, telemetry: (fault) => heard.push(fault) })
  const port = new Port(processor)
  port.deliver("go")
  await processor.drain()
  assert.equal(calls, 3) // two refusals, one served cycle
  assert.deepEqual(heard, ["carrier_fault", "carrier_fault"]) // the log heard both
  // the tape carries ONE output and no trace of the transport noise
  let outputs = 0
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "output") outputs += 1
  }
  assert.equal(outputs, 1)
  assert.equal(processor.state().chain.inputQueue.length, 0) // the served turn consumed the queue
})

test("the page fault: an overflowing context cuts the window visibly and the turn retries smaller", async () => {
  const tape = new MemoryTape()
  let calls = 0
  const sizes: number[] = []
  const model: Model = {
    complete: async (context) => {
      sizes.push(canonicalText(context as unknown as Json).length)
      calls += 1
      // real overflows happen under HEAVY history: each turn carries
      // enough weight that halving the window dominates the cut's own
      // diagnostic note
      if (calls <= 3) return { stop: "halt", content: [{ kind: "text", text: `turn ${calls} — ${"the standing history weighs on the window; ".repeat(20)}` }] }
      if (calls === 4) throw new ContextOverflow("openrouter test: maximum context length exceeded")
      return { stop: "halt", content: [{ kind: "text", text: "fits" }] }
    },
  }
  const processor = new Processor(tape, model, TRAP_TABLE, { backoffMs: 5 })
  const port = new Port(processor)
  for (const knock of ["one", "two", "three"]) {
    port.deliver(knock)
    await processor.drain()
  }
  port.deliver("four — the one that overflows")
  await processor.drain()
  // the cut stands on the tape: a machine watchdog naming the fault and
  // the new cursor; the retried turn compiled SMALLER and served
  let cut: Block | undefined
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "output" && block.body.completion.stop === "watchdog" && block.provenance === "processor") cut = block
  }
  assert.ok(cut !== undefined, "the cut is recorded")
  assert.match(JSON.stringify(cut.body), /context_overflow/)
  assert.ok(processor.state().registers.after !== undefined) // the cursor advanced
  const retried = sizes[sizes.length - 1]
  const overflowed = sizes[3]
  assert.ok(retried !== undefined && overflowed !== undefined && retried < overflowed, `the retry compiled smaller (${retried} < ${overflowed})`)
  const tip = processor.read(processor.state().chain.tip as Hash)
  assert.match(JSON.stringify(tip?.body), /fits/) // the turn served after the cut
  assert.equal(processor.state().chain.inputQueue.length, 0)
})

test("the console interrupt: the cut answers the queued words and the machine idles; an idle machine refuses", async () => {
  const tape = new MemoryTape()
  let calls = 0
  const model: Model = {
    complete: async () => {
      calls += 1
      return { stop: "halt", content: [{ kind: "text", text: "served" }] }
    },
  }
  const processor = new Processor(tape, model, TRAP_TABLE, { backoffMs: 5 })
  const port = new Port(processor)
  // nothing outstanding: the interrupt refuses — there is nothing to cut
  assert.equal(port.interrupt(), false)
  // words arrive but the loop has not run: the operator cuts FIRST — the
  // cut consumes the queue as its answer, and the model is never called
  port.deliver("do the long thing")
  assert.equal(port.interrupt(), true)
  await processor.drain()
  assert.equal(calls, 0)
  assert.equal(processor.state().chain.inputQueue.length, 0)
  const tip = processor.read(processor.state().chain.tip as Hash)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "watchdog")
  assert.equal(tip.provenance, "world") // the operator's hand, told apart by provenance
  assert.match(JSON.stringify(tip.body), /operator_interrupt/)
  // the machine idles honestly after the cut
  assert.equal(processor.runnable(processor.state()), false)
  // the next knock serves normally — the cut ended a turn, not the trace
  port.deliver("carry on")
  await processor.drain()
  assert.equal(calls, 1)
})

test("the console interrupt reaches a RUNNING handler — busy shows the held trap, the cut pairs the stated fault", async () => {
  const tape = new MemoryTape()
  const slow: Handler = async ({ signal }) => {
    await new Promise<void>((wake) => signal?.addEventListener("abort", () => wake(), { once: true }))
    return { content: [{ kind: "json", value: { fault: "slow_interrupted", hint: "the operator cut the turn" } }] }
  }
  const model = new ScriptedModel([trap("slow", {}), say("after the cut")])
  const processor = new Processor(tape, model, { ...TRAP_TABLE, slow })
  const port = new Port(processor)
  port.deliver("do the long thing")
  const settling = processor.drain()
  await new Promise((wake) => setTimeout(wake, 20)) // the handler holds the trap
  const held = processor.state()
  assert.equal(processor.runnable(held), false) // not the model's pending work: the result must come first
  assert.equal(processor.busy(held), true) // but a cycle IS in flight — the client sees it
  assert.equal(port.interrupt(), true) // the operator's cut reaches the handler
  await settling
  assert.match(String(resultsOf(processor, tape)[0]), /slow_interrupted/) // the pairing law stayed total
  assert.equal(processor.busy(processor.state()), false) // honestly idle after the cut
})

test("the console interrupt aborts the in-flight completion — the turn discards without a carrier backoff", async () => {
  const tape = new MemoryTape()
  const heard: string[] = []
  let calls = 0
  const model: Model = {
    complete: (_context, signal) =>
      new Promise((resolve, reject) => {
        calls += 1
        if (calls > 1) {
          resolve({ stop: "halt", content: [{ kind: "text", text: "after the cut" }] })
          return
        }
        // the first turn hangs on the wire until the operator pulls it
        signal?.addEventListener("abort", () => reject(new Error("aborted")))
      }),
  }
  const processor = new Processor(tape, model, TRAP_TABLE, { backoffMs: 5, telemetry: (fault) => heard.push(fault) })
  const port = new Port(processor)
  port.deliver("hang on this one")
  const settling = processor.drain()
  await new Promise((wake) => setTimeout(wake, 20)) // the wire is in flight
  assert.equal(port.interrupt(), true)
  await settling
  // the hung turn died as an interrupt, never as a carrier fault
  assert.deepEqual(heard, ["turn_interrupted"])
  const tip = processor.read(processor.state().chain.tip as Hash)
  assert.match(JSON.stringify(tip?.body), /operator_interrupt/)
  assert.equal(processor.runnable(processor.state()), false)
  // the machine lives on: the next knock is served by the freed wire
  port.deliver("carry on")
  await processor.drain()
  assert.match(JSON.stringify(processor.read(processor.state().chain.tip as Hash)?.body), /after the cut/)
})


test("the one signature value — a machine's name is its key, the reader is strict, the verdict is total, and the record carries the value unchanged", () => {
  const keyDir = mkdtempSync(join(tmpdir(), "berry-sign-"))
  try {
    const identity = peerIdentity(keyDir)
    assert.match(identity.name, /^ed25519:[0-9a-f]{64}$/) // the algorithm written in the name, as sha256: in an address
    const over = addressOf(new TextEncoder().encode("what is attested"))
    const value = identity.sign(over)
    assert.equal(value.key, identity.name)
    assert.equal(verifySignature(value), true)
    // the value survives the wire as plain json and reads back strictly
    assert.deepEqual(readSignature(JSON.parse(JSON.stringify(value))), value)
    assert.equal(readSignature({ ...value, extra: 1 }), undefined) // exactly three fields, one shape everywhere
    assert.equal(readSignature({ ...value, key: "ed25519:short" }), undefined)
    // the verdict is total: a moved address, a foreign key, junk — false, never a throw
    assert.equal(verifySignature({ ...value, over: addressOf(new TextEncoder().encode("another")) }), false)
    assert.equal(verifySignature({ ...value, key: `ed25519:${"0".repeat(64)}` }), false)
    assert.equal(verifySignature({ ...value, sig: "f".repeat(128) }), false)
    // the record: the value in the json part, `over` a typed parent — what was signed rides the closure
    const record = signedDraft(value, "world")
    assert.deepEqual(signatureOf(record.body), value)
    assert.ok(record.parents.includes(over))
  } finally {
    rmSync(keyDir, { recursive: true, force: true })
  }
})

test("the names fold — the translation table read backwards: a binding claims first, a walk names the paths", () => {
  const tape = new MemoryTape()
  const processor = new Processor(tape, new ScriptedModel([]))
  const port = new Port(processor)
  const leaf = port.put("the declaration")
  const routine = port.put("the routine")
  const routines = port.put([
    { kind: "json", value: { tree: { "research.md": routine as string } } },
    { kind: "block", block: routine },
  ])
  const root = port.put([
    { kind: "json", value: { tree: { "system.md": leaf as string, routines: routines as string } } },
    { kind: "block", block: leaf },
    { kind: "block", block: routines },
  ])
  processor.writeRegisters([
    { name: "pinned", block: leaf }, // bound before the walk reaches it
    { name: "disk", block: root },
  ])
  const names = namesOf(processor.read, processor.state().registers)
  assert.equal(names.get(root), "disk")
  assert.equal(names.get(routines), "disk/routines")
  assert.equal(names.get(routine), "disk/routines/research.md")
  assert.equal(names.get(leaf), "pinned") // the first claim wins; the walk never overwrites
})

test("put writes a quiet value — the address returns, identical values collapse, nothing activates", async () => {
  const tape = new MemoryTape()
  const processor = new Processor(
    tape,
    new ScriptedModel([trap("put", { content: "the reusable routine" }), say("stored"), trap("put", { content: "the reusable routine" }), say("again")]),
  )
  const port = new Port(processor)
  port.deliver("keep this")
  await processor.drain()
  port.deliver("keep it again")
  await processor.drain()
  const stored: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "result") continue
    const part = block.body.content.find((held) => held.kind === "json")
    const value = part?.kind === "json" && typeof part.value === "object" && part.value !== null ? (part.value as { stored?: unknown }) : {}
    if (typeof value.stored === "string") stored.push(value.stored)
  }
  assert.equal(stored.length, 2)
  assert.equal(stored[0], stored[1]) // identical values collapse into one record
  // the ready reference token names the VALUE, never the confirmation (a
  // live model wrote the address column id of the put result and the
  // edge pointed one hop away from the report it meant)
  assert.match(resultsOf(processor, tape)[0] ?? "", new RegExp(`\\[${(stored[0] as string).slice(7, 19)}\\]`))
  const value = processor.read(stored[0] as Hash)
  assert.ok(value !== undefined)
  assert.equal(value.body.kind, "data")
  assert.equal(value.provenance, "model") // the author's own hand
  assert.equal(processor.runnable(processor.state()), false) // quiet: nothing activated
})

test("grep reads the tape by content — newest first, addresses beside excerpts, the asking call never itself", async () => {
  const tape = new MemoryTape()
  const processor = new Processor(
    tape,
    new ScriptedModel([trap("grep", { pattern: "AURORA" }), say("one"), trap("grep", { pattern: "aurora", limit: 1 }), say("two")]),
  )
  const port = new Port(processor)
  const early = port.put("aurora one stands early")
  const late = port.put("aurora two stands late")
  port.deliver("go")
  await processor.drain()
  port.deliver("go on")
  await processor.drain()
  const searches: { matched: number; matches: readonly { block: string; excerpt: string }[] }[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "result") continue
    const part = block.body.content.find((held) => held.kind === "json")
    const value = part?.kind === "json" ? (part.value as { matched?: unknown; matches?: unknown }) : {}
    if (typeof value.matched === "number" && Array.isArray(value.matches)) {
      searches.push({ matched: value.matched, matches: value.matches as { block: string; excerpt: string }[] })
    }
  }
  assert.equal(searches.length, 2)
  // the first search: both values, newest first, case-insensitive
  assert.equal(searches[0]?.matched, 2)
  assert.deepEqual(
    searches[0]?.matches.map((held) => held.block),
    [late as string, early as string],
  )
  assert.match(String(searches[0]?.matches[0]?.excerpt), /aurora two/)
  // the second search meets the first search's own result too — and the
  // limit caps the listing while matched counts the whole tape
  assert.equal(searches[1]?.matched, 3)
  assert.equal(searches[1]?.matches.length, 1)
})

test("compact moves the cursor to its own turn — the carry-over stays at the base, the tape keeps everything", async () => {
  const tape = new MemoryTape()
  const compacting = {
    stop: "trap",
    content: [{ kind: "text", text: "carry-over: the ancients settled on 42" }],
    call: { tool: "compact", args: {} },
  } as ReturnType<typeof say>
  const processor = new Processor(tape, new ScriptedModel([say("the ancient history speaks at length"), compacting, say("onward")]))
  const port = new Port(processor)
  port.deliver("begin")
  await processor.drain()
  port.deliver("compact now")
  await processor.drain()
  const state = processor.state()
  assert.ok(state.registers.after !== undefined) // the cursor stands on the chain block before the call
  const context = canonicalText(compile(processor.read, state.chain, state.registers) as unknown as Json)
  assert.match(context, /carry-over: the ancients settled on 42/) // the base of the fresh window
  assert.match(context, /compact now/) // the drawn input of the compacting turn stays
  assert.ok(!context.includes("the ancient history")) // the settled past left the sight
  const kept = processor.read(state.registers.after as Hash)
  assert.ok(kept !== undefined && kept.body.kind === "output") // the tape keeps what the window dropped
})

test("a compact on the chain's first turn unbinds the cursor — the whole window IS this turn", async () => {
  const tape = new MemoryTape()
  const speaking = {
    stop: "trap",
    content: [{ kind: "text", text: "clean start, nothing settled yet" }],
    call: { tool: "compact", args: {} },
  } as ReturnType<typeof say>
  const processor = new Processor(tape, new ScriptedModel([speaking, say("fresh")]))
  const port = new Port(processor)
  port.deliver("go")
  await processor.drain()
  assert.equal(processor.state().registers.after, undefined)
  const context = canonicalText(compile(processor.read, processor.state().chain, processor.state().registers) as unknown as Json)
  assert.match(context, /"compacted":null/)
})

test("a mute compact refuses — the cut must speak, and the cursor never moves on a refusal", async () => {
  // Wheeler's rule bought live: a model compacted with an empty turn,
  // the fresh window opened bare, and its next look misread the bare
  // window as an empty tape
  const tape = new MemoryTape()
  const processor = new Processor(tape, new ScriptedModel([say("history"), trap("compact", {}), say("noted the refusal")]))
  const port = new Port(processor)
  port.deliver("begin")
  await processor.drain()
  port.deliver("compact now")
  await processor.drain()
  assert.equal(processor.state().registers.after, undefined) // the refusal moved nothing
  const results = resultsOf(processor, tape)
  assert.match(String(results[results.length - 1]), /carry_over_missing/)
})

test("grep folds case and combining marks in any script — a diacritic variant finds its base spelling", async () => {
  const tape = new MemoryTape()
  const processor = new Processor(tape, new ScriptedModel([trap("grep", { pattern: "resume" }), say("found")]))
  const port = new Port(processor)
  const noted = port.put("the résumé stands ready") // precomposed diacritics in the writer's spelling
  port.deliver("go")
  await processor.drain()
  const results = resultsOf(processor, tape)
  assert.match(String(results[0]), /"matched":1/)
  assert.match(String(results[0]), new RegExp(noted as string))
})

test("the words that asked never answer themselves — the grep turn's own drawn inputs are excluded", async () => {
  const tape = new MemoryTape()
  const processor = new Processor(tape, new ScriptedModel([trap("grep", { pattern: "aurora" }), say("judged")]))
  const port = new Port(processor)
  const stored = port.put("aurora stands on the tape")
  port.deliver("is there anything about aurora?") // the question itself carries the token
  await processor.drain()
  const results = resultsOf(processor, tape)
  // one real find — the stored value — and NOT the question that asked
  assert.match(String(results[0]), /"matched":1/)
  assert.match(String(results[0]), new RegExp(stored as string))
})

test("the short address canon — a unique prefix restores at the reader, ambiguity never guesses, the exact word still wins", () => {
  const one = `sha256:${"a".repeat(12)}${"1".repeat(52)}` as Hash
  const two = `sha256:${"a".repeat(12)}${"2".repeat(52)}` as Hash
  const scan = () => [one, two]
  const read = () => undefined
  const registers = { bindings: new Map<string, Hash>() }
  // a unique prefix restores — with or without the notation, any case
  assert.equal(resolve(read, registers, `${"a".repeat(12)}1111`, scan), one)
  assert.equal(resolve(read, registers, `sha256:${"A".repeat(12)}2222`, scan), two)
  // a shared prefix resolves to NOTHING — never a guess
  assert.equal(resolve(read, registers, "a".repeat(12), scan), undefined)
  // below the floor a prefix is not an address
  assert.equal(resolve(read, registers, "aaaa", scan), undefined)
  // the exact bound word beats the abbreviation — the exact word is the law
  registers.bindings.set("aaaaaaaaaaaa1111", two)
  assert.equal(resolve(read, registers, "aaaaaaaaaaaa1111", scan), two)
  // no scan, no expansion: the old reader's behavior stands
  assert.equal(resolve(read, registers, `${"a".repeat(12)}2222`), undefined)
})

test("the address column — every compiled message wears its record's short id, and the id is an operand", async () => {
  const stored = draftOf({ kind: "data", content: [{ kind: "text", text: "the reusable note" }] }, "world")
  const short = (idOf(stored) as string).slice(7, 19)
  const { tape, processor, port } = fixture([trap("load", { name: short }), say("read it")])
  port.put("the reusable note")
  port.deliver("go")
  await processor.drain()
  const state = processor.state()
  const context = compile(processor.read, state.chain, state.registers)
  for (const message of context.messages) {
    const held = message as { id?: unknown }
    assert.match(String(held.id), /^[0-9a-f]{12}$/) // the column stands on every message
  }
  // the id was an operand: load by the twelve-hex short resolved the record
  const results = resultsOf(processor, tape)
  assert.match(String(results[0]), /the reusable note/)
  assert.match(String(results[0]), new RegExp(short))
})

test("load exposes the graph it read — full parents beside the kind and content", async () => {
  const leaf = draftOf({ kind: "data", content: [{ kind: "text", text: "evidence" }] }, "world")
  const root = draftOf({ kind: "data", content: [{ kind: "text", text: "report" }, { kind: "block", block: idOf(leaf) }] }, "world")
  const { tape, processor, port } = fixture([trap("load", { name: (idOf(root) as string).slice(7, 19) }), say("walked")])
  port.commit([leaf, root])
  port.deliver("inspect")
  await processor.drain()
  const loaded = [...tape.scan()]
    .map((address) => processor.read(address))
    .find((block) => block?.body.kind === "result" && block.body.content.some((part) => part.kind === "json" && JSON.stringify(part.value).includes('"loaded"')))
  assert.ok(loaded !== undefined && loaded.body.kind === "result")
  const json = loaded.body.content.find((part) => part.kind === "json")
  assert.ok(json?.kind === "json")
  assert.deepEqual(json.value, { loaded: idOf(root) as string, kind: "data", parents: [idOf(leaf) as string] })
})

test("put authors a tree — the manifest convention verbatim, the path walks it, and a rebind is a commit", async () => {
  const one = draftOf({ kind: "data", content: [{ kind: "text", text: "the first routine" }] }, "world")
  const two = draftOf({ kind: "data", content: [{ kind: "text", text: "the second routine" }] }, "model")
  const shortOne = (idOf(one) as string).slice(7, 19)
  const { tape, processor, port } = fixture([
    trap("put", { content: "the second routine" }),
    say("stored"),
    // the tree names one value by its SHORT address, one by a bound name
    trap("put", { json: { tree: { "a.md": shortOne, "b.md": "second" } } }),
    say("a library"),
    trap("load", { name: "lib/a.md" }),
    say("read through the tree"),
  ])
  port.put("the first routine")
  port.deliver("store")
  await processor.drain()
  processor.writeRegisters([{ name: "second", block: idOf(two) }])
  port.deliver("build the tree")
  await processor.drain()
  // fish the tree root off the second put's result and bind it as lib
  let root: Hash | undefined
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "result") continue
    const part = block.body.content.find((held) => held.kind === "json")
    const value = part?.kind === "json" ? (part.value as { stored?: string }) : {}
    if (typeof value.stored === "string") root = value.stored as Hash
  }
  assert.ok(root !== undefined)
  const manifest = processor.read(root)
  assert.ok(manifest !== undefined)
  // the frozen convention verbatim: the json manifest AND each value as a typed part
  const json = manifest.body.kind === "data" ? manifest.body.content.find((held) => held.kind === "json") : undefined
  assert.ok(json?.kind === "json")
  assert.deepEqual(json.value, { tree: { "a.md": idOf(one) as string, "b.md": idOf(two) as string } })
  assert.ok(manifest.parents.includes(idOf(one)) && manifest.parents.includes(idOf(two))) // the closure carries the leaves
  processor.writeRegisters([{ name: "lib", block: root }])
  port.deliver("read a")
  await processor.drain()
  const results = resultsOf(processor, tape)
  assert.match(String(results[results.length - 1]), /the first routine/) // lib\/a.md walked
})

test("put writes general structured values — json is arbitrary and blocks alone carry its graph", async () => {
  const source = draftOf({ kind: "data", content: [{ kind: "text", text: "the source" }] }, "world")
  const short = (idOf(source) as string).slice(7, 19)
  const { tape, processor, port } = fixture([trap("put", { json: { queue: ["first", 2], settled: false }, blocks: [short] }), say("stored")])
  port.commit([source])
  port.deliver("write structure")
  await processor.drain()
  const stored = [...tape.scan()]
    .map((address) => processor.read(address))
    .find((block) => block?.body.kind === "data" && block.provenance === "model")
  assert.ok(stored !== undefined && stored.body.kind === "data")
  assert.deepEqual(stored.body.content, [
    { kind: "json", value: { queue: ["first", 2], settled: false } },
    { kind: "block", block: idOf(source) },
  ])
  assert.ok(stored.parents.includes(idOf(source)))
})

test("a bracketed address materializes one typed edge for closure and retention", async () => {
  const leaf = draftOf({ kind: "data", content: [{ kind: "text", text: "raw evidence" }] }, "world")
  const source = draftOf(
    { kind: "data", content: [{ kind: "text", text: "audited report" }, { kind: "block", block: idOf(leaf) }] },
    "world",
  )
  const short = (idOf(source) as string).slice(7, 19)
  const { tape, processor, port } = fixture([say(`revenue grew [${short}]`)])
  port.commit([leaf, source])
  port.deliver("answer with evidence")
  await processor.drain()
  const state = processor.state()
  const output = processor.read(state.chain.tip as Hash)
  assert.ok(output !== undefined && output.body.kind === "output")
  assert.deepEqual(output.body.completion.content, [
    { kind: "text", text: `revenue grew [${short}]` },
    { kind: "block", block: idOf(source) },
  ])
  assert.ok(output.parents.includes(idOf(source)))
  assert.ok(reach(processor.read, output.id).has(idOf(leaf)))
  const keep = workingSet(processor.read, state.chain, {})
  assert.ok(keep.has(idOf(source)) && keep.has(idOf(leaf)))
})

test("bracketed notation without a standing target remains text and creates no graph edge", async () => {
  const missing = `sha256:${"f".repeat(64)}`
  const { processor, port } = fixture([say(`no target [${missing}]`)])
  port.deliver("write unresolved notation")
  await processor.drain()
  const output = processor.read(processor.state().chain.tip as Hash)
  assert.ok(output !== undefined && output.body.kind === "output")
  assert.deepEqual(output.body.completion.content, [{ kind: "text", text: `no target [${missing}]` }])
  assert.equal(output.parents.includes(missing as Hash), false)
})
