import { test } from "node:test"
import assert from "node:assert/strict"
import { canonicalText, isJsonRecord } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { draftOf, idOf } from "../tape/block.ts"
import { Processor } from "../processor/processor.ts"
import { loopOf } from "../processor/loop.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Port } from "../world/port.ts"
import { monitorReturn, monitorSend, monitorSwitch, processOf } from "../monitor/monitor.ts"

/**
 * The monitor (§13): its services, observed. A process is a register
 * image; switch saves the caller as a stored record and writes the
 * target's image — spawn starts a fresh window, restore is verbatim, the
 * mask never crosses, and the monitor's state derives from the tape.
 * send mails a suspended image — one-way, delivered at switch-in.
 */

const TABLE = { ...TRAP_TABLE, switch: monitorSwitch, send: monitorSend }

const resultsOf = (processor: Processor, tape: MemoryTape): string[] => {
  const out: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "result") out.push(JSON.stringify(block.body.content))
  }
  return out
}

const fixture = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  const processor = new Processor(tape, model, TABLE)
  const loop = loopOf(processor)
  const port = new Port(processor)
  return { tape, model, processor, loop, port }
}

/** The production fixture: the monitor's idle hook configured into the loop beside the table. */
const supervisedFixture = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  const processor = new Processor(tape, model, TABLE)
  const loop = loopOf(processor, { idle: monitorReturn })
  const port = new Port(processor)
  return { tape, model, processor, loop, port }
}

/** Machine-provenance return inputs on the tape — the fire's own footprint. */
const returnsOn = (processor: Processor, tape: MemoryTape): number => {
  let count = 0
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "input" || block.provenance !== "monitor") continue
    const record = block.body.content.find((part) => part.kind === "json")
    if (record?.kind === "json" && isJsonRecord(record.value) && typeof record.value["returned"] === "string") count += 1
  }
  return count
}

test("switch spawns a fresh context — the window starts at the call, the handoff is its first sight", async () => {
  // reel: root chats, then spawns; the worker answers in its own window
  const { processor: m, loop: l, model: mm, port: p } = fixture([
    say("hello from root"),
    trap("switch", { system: "worker-pin", input: "solve 6*7" }),
    say("42 — solved in a clean window"),
  ])
  const rp = p.put("You are the root persona.")
  const wp = p.put("You follow the research routine.")
  m.writeRegisters([
    { name: "system", block: rp },
    { name: "worker-pin", block: wp },
  ])
  p.deliver("hi")
  await l.drain()
  p.deliver("spawn the worker")
  await l.drain()
  // the registers switched: the worker's declaration rules, the window starts at the call
  const registers = m.state().registers
  assert.equal(registers.system, wp)
  assert.ok(registers.after !== undefined)
  assert.ok(registers.bindings.get("caller") !== undefined) // the way back stands in the registers, never only in prose
  // the worker's compiled context: fresh window — the handoff pair and the
  // queued input, NOTHING of the root's conversation
  const worker = mm.contexts[mm.contexts.length - 1]
  assert.ok(worker !== undefined)
  const text = canonicalText(worker as unknown as Json)
  assert.match(text, /research routine/) // the new declaration rules
  assert.match(text, /first sight/) // the handoff arrived
  assert.match(text, /solve 6\*7/) // the first activation queued
  assert.ok(!text.includes("hello from root")) // the old window is out of sight
  assert.ok(!text.includes("root persona")) // and so is the old declaration
})

test("switch restores a saved image verbatim and `returned` carries the Wheeler register", async () => {
  const declarationText = "You are the root persona."
  const { processor, loop, model, port } = fixture([
    say("hello from root"),
    trap("switch", { system: "worker-pin", input: "work" }),
    say("worker done"),
    trap("switch", { to: "caller" }), // the way back by its register name — the road the live tape demanded
    say("home again"),
  ])
  const rootPin = port.put(declarationText)
  const workerPin = port.put("You are the worker.")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  // the saved root image is deterministic — derive its address ahead and hand
  // it to the reel through a binding, the model's own road
  const savedRoot = idOf({
    parents: [rootPin],
    body: {
      kind: "data",
      content: [{ kind: "json", value: { process: { system: rootPin as string } } }, { kind: "block", block: rootPin }],
    },
    provenance: "monitor",
  })
  processor.writeRegisters([{ name: "saved-root", block: savedRoot }])
  port.deliver("hi")
  await loop.drain()
  port.deliver("go")
  await loop.drain()
  port.deliver("come home") // the worker's terminal is knocked; it switches back
  await loop.drain()
  // after the round trip the root image is back, verbatim
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin)
  assert.equal(registers.after, undefined) // root never had a cursor; the restore unbinds it
  // the process record stands on the tape and reads back as the image
  const record = processor.read(savedRoot)
  assert.ok(record !== undefined)
  assert.deepEqual(processOf(record.body), { system: rootPin })
  // the Wheeler register: `returned` names the worker's last block, and the
  // resumed root sees the whole terminal history (its window was unbounded)
  const returned = registers.bindings.get("returned")
  assert.ok(returned !== undefined)
  const home = model.contexts[model.contexts.length - 1]
  const text = canonicalText(home as unknown as Json)
  assert.match(text, /hello from root/) // its own history is back
  assert.match(text, /worker done/) // and the guest segment reads in sequence — the terminal truth
})

test("the mask never crosses a switch — attenuation is monotone through the monitor", async () => {
  const { processor, loop, port } = fixture([
    trap("mask", { tools: ["bind", "mask", "load", "close"] }), // switch masked off
    say("narrowed"),
    trap("switch", { system: "somewhere" }),
    say("held"),
  ])
  const pin = port.put("declaration")
  processor.writeRegisters([{ name: "system", block: pin }])
  port.deliver("narrow")
  await loop.drain()
  port.deliver("try to switch")
  await loop.drain()
  const registers = processor.state().registers
  assert.equal(registers.system, pin) // the masked switch switched nothing
  assert.deepEqual(registers.tools, ["bind", "mask", "load", "close"]) // the sandbox held
})

test("send mails a suspended image — the successor commits, the name follows, and switch-in delivers", async () => {
  const { tape, processor, loop, model, port } = fixture([
    say("hello from root"),
    trap("switch", { system: "worker-pin", input: "work" }),
    trap("send", { to: "caller", input: "progress: half done" }),
    trap("switch", { to: "caller" }),
    say("root reads the mail"),
  ])
  const rootPin = port.put("You are the root persona.")
  const workerPin = port.put("You are the worker.")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("hi")
  await loop.drain()
  port.deliver("spawn")
  await loop.drain()
  // the round trip settled: root is back and the mailed note arrived as an input
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin)
  const home = model.contexts[model.contexts.length - 1]
  const text = canonicalText(home as unknown as Json)
  // canonical notation of a delivered user message: the mail became an input
  assert.match(text, /"content":\[\{"kind":"text","text":"progress: half done"\}\],"role":"user"/)
  // exactly one image on the tape carries the mail: the successor; the
  // drained mail never re-saved into any later image
  const mailed: (readonly string[])[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    const image = block === undefined ? undefined : processOf(block.body)
    if (image?.mail !== undefined) mailed.push(image.mail)
  }
  assert.deepEqual(mailed, [["progress: half done"]])
})

test("send activates nothing — the mail waits for the target's slice, the machine goes honestly idle", async () => {
  const { processor, loop, model, port } = fixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    trap("send", { to: "caller", input: "for later" }),
    say("noted, still working"),
    trap("switch", { to: "caller" }),
    say("root got it"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await loop.drain()
  // the send acked and the worker halted: nothing outstanding, nothing delivered
  const state = processor.state()
  assert.equal(processor.runnable(state), false)
  assert.equal(state.chain.inputQueue.length, 0)
  const before = canonicalText(model.contexts[model.contexts.length - 1] as unknown as Json)
  assert.ok(!/"content":\[\{"kind":"text","text":"for later"\}\],"role":"user"/.test(before)) // not an input yet
  // the world knocks; the worker goes home; the mail delivers at switch-in
  port.deliver("come home")
  await loop.drain()
  const after = canonicalText(model.contexts[model.contexts.length - 1] as unknown as Json)
  assert.match(after, /"content":\[\{"kind":"text","text":"for later"\}\],"role":"user"/)
})

test("send states its shape — missing fields, unknown targets and non-process pins refuse with the fix", async () => {
  const { tape, processor, loop, port } = fixture([
    trap("send", {}),
    trap("send", { to: "caller" }),
    trap("send", { to: "ghost", input: "x" }),
    trap("send", { to: "just-data", input: "x" }),
    say("stated"),
  ])
  const pin = port.put("standing, not a process")
  processor.writeRegisters([{ name: "just-data", block: pin }])
  port.deliver("go")
  await loop.drain()
  const results = resultsOf(processor, tape)
  assert.match(String(results[0]), /send_target_missing/)
  assert.match(String(results[1]), /send_note_missing/)
  assert.match(String(results[2]), /send_target_unknown/)
  assert.match(String(results[3]), /process_invalid/)
})

test("a raw address pins — send to a written image rebinds nothing and the result writes the successor", async () => {
  // an address is a function of content: derive the image's address ahead, hand it to the reel
  const declaration = idOf(draftOf({ kind: "data", content: [{ kind: "text", text: "the program" }] }, "world"))
  const image = idOf(
    draftOf(
      { kind: "data", content: [{ kind: "json", value: { process: { system: declaration as string } } }, { kind: "block", block: declaration }] },
      "world",
    ),
  )
  const { tape, processor, loop, port } = fixture([trap("send", { to: image as string, input: "pinned note" }), say("ok")])
  port.put("the program")
  port.put([{ kind: "json", value: { process: { system: declaration as string } } }, { kind: "block", block: declaration }])
  port.deliver("go")
  await loop.drain()
  assert.equal(processor.state().registers.bindings.size, 0) // a pin follows nobody
  const results = resultsOf(processor, tape)
  assert.match(String(results[0]), /"posted":/)
  assert.match(String(results[0]), /"process":"sha256:/) // the successor, written for the sender to file
  // the successor stands and reads back with the mail
  const mailed = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    const held = block === undefined ? undefined : processOf(block.body)
    if (held?.mail !== undefined) mailed.push(held.mail)
  }
  assert.deepEqual(mailed, [["pinned note"]])
})

test("the monitor's state derives from the tape — a saved process survives power-off", async () => {
  const { tape, processor, loop, port } = fixture([trap("switch", { system: "worker-pin" }), say("switched")])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await loop.drain()
  // power-off: registers die with the machine; the record does not
  const reborn = new Processor(tape, new ScriptedModel([trap("switch", { to: "saved" }), say("restored")]), TABLE)
  const rebornLoop = loopOf(reborn)
  const rebornPort = new Port(reborn)
  const saved = idOf({
    parents: [rootPin],
    body: {
      kind: "data",
      content: [{ kind: "json", value: { process: { system: rootPin as string } } }, { kind: "block", block: rootPin }],
    },
    provenance: "monitor",
  })
  assert.ok(reborn.read(saved) !== undefined) // the image outlived the power cycle
  reborn.writeRegisters([{ name: "saved", block: saved }])
  rebornPort.deliver("restore the root")
  await rebornLoop.drain()
  assert.equal(reborn.state().registers.system, rootPin) // restored from the tape alone
})

test("a called context's idle returns to its caller with its last word", async () => {
  // the worker HALTS instead of switching back — the dropped-return class
  // a live eval measured; the monitor's idle hook performs the return
  const { tape, processor, loop, model, port } = supervisedFixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    say("the answer is 42"),
    say("root heard it"),
  ])
  const rootPin = port.put("You are the root persona.")
  const workerPin = port.put("You are the worker.")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await loop.drain()
  // the caller's frame is back and the way to the idling worker stands
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin)
  assert.ok(registers.bindings.get("caller") !== undefined)
  assert.ok(registers.bindings.get("returned") !== undefined)
  // exactly one machine return fired, and the resumed root saw the words
  assert.equal(returnsOn(processor, tape), 1)
  const home = model.contexts[model.contexts.length - 1]
  const text = canonicalText(home as unknown as Json)
  assert.match(text, /the answer is 42/)
  assert.match(text, /went idle without switching back/)
})

test("the return unwinds the whole stack — frame by frame to the base", async () => {
  // root spawns outer, outer spawns inner; BOTH drop their return; the
  // monitor pops inner→outer, then outer→root, and the base idles free
  const { tape, processor, loop, model, port } = supervisedFixture([
    trap("switch", { system: "outer-pin", input: "go deep" }),
    trap("switch", { system: "inner-pin", input: "work" }),
    say("inner says 42"),
    say("outer adds 100: 142"),
    say("root reports 142"),
  ])
  const rootPin = port.put("You are the root persona.")
  const outerPin = port.put("You are the outer frame.")
  const innerPin = port.put("You are the inner subroutine.")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "outer-pin", block: outerPin },
    { name: "inner-pin", block: innerPin },
  ])
  port.deliver("go")
  await loop.drain()
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin) // unwound to the base
  assert.equal(returnsOn(processor, tape), 2) // one pop per dropped return
  // the outer frame resumed BETWEEN the pops: it saw inner's words
  const text = canonicalText(model.contexts as unknown as Json)
  assert.match(text, /inner says 42/)
  const home = canonicalText(model.contexts[model.contexts.length - 1] as unknown as Json)
  assert.match(home, /outer adds 100: 142/)
})

test("a base context idles freely — a bound caller alone owes no return", async () => {
  // the coroutine driver's guard: after a model-issued round trip the
  // root halts with `caller` bound, and the machine goes honestly idle —
  // the discriminator is the birth road, never the register
  const { tape, processor, loop, port } = supervisedFixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    trap("switch", { to: "caller" }),
    say("home, idling"),
  ])
  const rootPin = port.put("You are the root persona.")
  const workerPin = port.put("You are the worker.")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await loop.drain()
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin)
  assert.ok(registers.bindings.get("caller") !== undefined) // bound, and still idling
  assert.equal(returnsOn(processor, tape), 0) // no fire at the base
  assert.equal(processor.runnable(processor.state()), false)
})
