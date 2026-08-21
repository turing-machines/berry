import { test } from "node:test"
import assert from "node:assert/strict"
import { canonicalText, isJsonRecord } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { draftOf, idOf } from "../tape/block.ts"
import { readerOf } from "../tape/closure.ts"
import { Processor } from "../processor/processor.ts"
import { foldChain } from "../processor/chain.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Port } from "../world/port.ts"
import { activeContextSpawn, boundariesOf, contextWindow, imageContent, monitorReturn, monitorSend, monitorSwitch, processOf, processTable } from "../monitor/monitor.ts"
import { evict } from "../monitor/evict.ts"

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
  const processor = new Processor(tape, model, TABLE, { window: contextWindow })
  const port = new Port(processor)
  return { tape, model, processor, port }
}

/** The production fixture: the monitor's idle hook configured into the loop beside the table. */
const supervisedFixture = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  const processor = new Processor(tape, model, TABLE, { idle: monitorReturn, window: contextWindow })
  const port = new Port(processor)
  return { tape, model, processor, port }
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
  const { processor: m, model: mm, port: p } = fixture([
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
  await m.drain()
  p.deliver("spawn the worker")
  await m.drain()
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
  const { processor, model, port } = fixture([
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
  await processor.drain()
  port.deliver("go")
  await processor.drain()
  port.deliver("come home") // the worker's terminal is knocked; it switches back
  await processor.drain()
  // after the round trip the root image is back, verbatim
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin)
  assert.equal(registers.after, undefined) // root never had a cursor; the restore unbinds it
  // the process record stands on the tape and reads back as the image
  const record = processor.read(savedRoot)
  assert.ok(record !== undefined)
  assert.deepEqual(processOf(record.body), { system: rootPin })
  // the Wheeler register: `returned` names the worker's last block, while
  // the restored context excludes the worker's private trajectory
  const returned = registers.bindings.get("returned")
  assert.ok(returned !== undefined)
  const home = model.contexts[model.contexts.length - 1]
  const text = canonicalText(home as unknown as Json)
  assert.match(text, /hello from root/) // its own history is back
  assert.doesNotMatch(text, /worker done/) // another context never enters this compile
  assert.match(text, /returned/) // the explicit return register crosses the boundary
})

test("the mask never crosses a switch — attenuation is monotone through the monitor", async () => {
  const { processor, port } = fixture([
    trap("mask", { tools: ["bind", "mask", "load", "close"] }), // switch masked off
    say("narrowed"),
    trap("switch", { system: "somewhere" }),
    say("held"),
  ])
  const pin = port.put("declaration")
  processor.writeRegisters([{ name: "system", block: pin }])
  port.deliver("narrow")
  await processor.drain()
  port.deliver("try to switch")
  await processor.drain()
  const registers = processor.state().registers
  assert.equal(registers.system, pin) // the masked switch switched nothing
  assert.deepEqual(registers.tools, ["bind", "mask", "load", "close"]) // the sandbox held
})

test("send mails a suspended image — the successor commits, the name follows, and switch-in delivers", async () => {
  const { tape, processor, model, port } = fixture([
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
  await processor.drain()
  port.deliver("spawn")
  await processor.drain()
  // the round trip settled: root is back and the mailed note arrived as an input
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin)
  const home = model.contexts[model.contexts.length - 1]
  const text = canonicalText(home as unknown as Json)
  // canonical notation of a delivered user message: the mail became an input
  assert.match(text, /"content":\[\{"kind":"text","text":"progress: half done"\}\],"id":"[0-9a-f]{12}","role":"user"/)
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
  const { processor, model, port } = fixture([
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
  await processor.drain()
  // the send acked and the worker halted: nothing outstanding, nothing delivered
  const state = processor.state()
  assert.equal(processor.runnable(state), false)
  assert.equal(state.chain.inputQueue.length, 0)
  const before = canonicalText(model.contexts[model.contexts.length - 1] as unknown as Json)
  assert.ok(!/"content":\[\{"kind":"text","text":"for later"\}\],"id":"[0-9a-f]{12}","role":"user"/.test(before)) // not an input yet
  // the world knocks; the worker goes home; the mail delivers at switch-in
  port.deliver("come home")
  await processor.drain()
  const after = canonicalText(model.contexts[model.contexts.length - 1] as unknown as Json)
  assert.match(after, /"content":\[\{"kind":"text","text":"for later"\}\],"id":"[0-9a-f]{12}","role":"user"/)
})

test("send states its shape — missing fields, unknown targets and non-process pins refuse with the fix", async () => {
  const { tape, processor, port } = fixture([
    trap("send", {}),
    trap("send", { to: "caller" }),
    trap("send", { to: "ghost", input: "x" }),
    trap("send", { to: "just-data", input: "x" }),
    say("stated"),
  ])
  const pin = port.put("standing, not a process")
  processor.writeRegisters([{ name: "just-data", block: pin }])
  port.deliver("go")
  await processor.drain()
  const results = resultsOf(processor, tape)
  assert.match(String(results[0]), /send_target_missing/)
  assert.match(String(results[1]), /send_note_missing/)
  assert.match(String(results[2]), /send_target_unknown/)
  assert.match(String(results[3]), /process_invalid/)
  // the table's fold is total against the faulted results: none of them
  // carries the service's keys, so only the current row stands
  assert.deepEqual(processTable(processor.read, tape.scan(), processor.state().registers), [{ state: "current", mail: 0 }])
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
  const { tape, processor, port } = fixture([trap("send", { to: image as string, input: "pinned note" }), say("ok")])
  port.put("the program")
  port.put([{ kind: "json", value: { process: { system: declaration as string } } }, { kind: "block", block: declaration }])
  port.deliver("go")
  await processor.drain()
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
  const { tape, processor, port } = fixture([trap("switch", { system: "worker-pin" }), say("switched")])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  // power-off: registers die with the machine; the record does not
  const reborn = new Processor(tape, new ScriptedModel([trap("switch", { to: "saved" }), say("restored")]), TABLE, { window: contextWindow })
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
  await reborn.drain()
  assert.equal(reborn.state().registers.system, rootPin) // restored from the tape alone
})

test("a called context's idle returns to its caller with its last word", async () => {
  // the worker HALTS instead of switching back — the dropped-return class
  // a live eval measured; the monitor's idle hook performs the return
  const { tape, processor, model, port } = supervisedFixture([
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
  await processor.drain()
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
  const { tape, processor, model, port } = supervisedFixture([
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
  await processor.drain()
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin) // unwound to the base
  assert.equal(returnsOn(processor, tape), 2) // one pop per dropped return
  // the table off the unwound tape: the base current, both idlers standing
  // re-enterable, every consumed frame gone — the returns named what they moved
  assert.deepEqual(
    processTable(processor.read, tape.scan(), registers).map((held) => held.state),
    ["current", "returned", "returned"],
  )
  // the outer frame resumed BETWEEN the pops: it saw inner's words
  const text = canonicalText(model.contexts as unknown as Json)
  assert.match(text, /inner says 42/)
  const home = canonicalText(model.contexts[model.contexts.length - 1] as unknown as Json)
  assert.match(home, /outer adds 100: 142/)
})

test("a base context idles freely — a bound caller alone owes no return", async () => {
  // the coroutine driver's guard: after a model-issued round trip the
  // root halts with `caller` bound, and the machine goes honestly idle —
  // the discriminator is the spawn road, never the register
  const { tape, processor, port } = supervisedFixture([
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
  await processor.drain()
  const registers = processor.state().registers
  assert.equal(registers.system, rootPin)
  assert.ok(registers.bindings.get("caller") !== undefined) // bound, and still idling
  assert.equal(returnsOn(processor, tape), 0) // no fire at the base
  assert.equal(processor.runnable(processor.state()), false)
})

test("the return carries one complete value, never the called context's trajectory", async () => {
  const report = `the market report: ${"a very long line of findings. ".repeat(20)}`
  const { tape, processor, port } = supervisedFixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    say(report),
    say("root concludes"),
  ])
  const rootPin = port.put("You are the root persona.")
  const workerPin = port.put("You are the worker.")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  let returned = ""
  let note = ""
  let source = ""
  let edge = ""
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "input" || block.provenance !== "monitor") continue
    const record = block.body.content.find((part) => part.kind === "json")
    if (record?.kind !== "json" || !isJsonRecord(record.value) || typeof record.value["returned"] !== "string") continue
    note = String(record.value["note"])
    source = String(record.value["returned"])
    const words = block.body.content.find((part) => part.kind === "text")
    returned = words?.kind === "text" ? words.text : ""
    const typed = block.body.content.find((part) => part.kind === "block")
    edge = typed?.kind === "block" ? (typed.block as string) : ""
  }
  assert.equal(returned, report.trim())
  assert.match(note, /internal trajectory is outside your context/)
  assert.match(note, /complete last output rides this input/)
  assert.match(note, /operator's document collapses the other context/)
  assert.match(note, /never say it is above/)
  // the return speaks the address-reference notation: the note hands the source
  // block's bracketed token, and the typed part makes it a durable edge
  assert.equal(edge, source)
  assert.ok(note.includes(`[${source.slice(7, 19)}]`))
})

test("compact moves a called context's cursor without erasing its stable spawn identity", async () => {
  const { tape, processor, model, port } = supervisedFixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    { stop: "trap", content: [{ kind: "text", text: "carry-over: work continues" }], call: { tool: "compact", args: {} } } as ReturnType<typeof say>,
    say("worker result after compaction"),
    say("root received the result"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  assert.equal(processor.state().registers.system, rootPin)
  assert.equal(returnsOn(processor, tape), 1)
  const home = canonicalText(model.contexts[model.contexts.length - 1] as unknown as Json)
  assert.match(home, /worker result after compaction/) // the return value crosses
  assert.doesNotMatch(home, /worker declaration/) // the called context itself does not
})

test("eviction retains an active called context's spawn boundary after compact", async () => {
  const { tape, processor, port } = fixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    { stop: "trap", content: [{ kind: "text", text: "carry-over: work continues" }], call: { tool: "compact", args: {} } } as ReturnType<typeof say>,
    say("worker waits after compaction"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  const state = processor.state()
  const spawn = activeContextSpawn(processor.read, state.chain)
  assert.ok(spawn !== undefined)
  assert.notEqual(state.registers.after, spawn) // compact moved visibility past identity
  const compacted = new MemoryTape()
  evict(tape, compacted, {
    ...(state.registers.system === undefined ? {} : { system: state.registers.system }),
    ...(state.registers.after === undefined ? {} : { after: state.registers.after }),
    pins: [...state.registers.bindings.values()],
  })
  const read = readerOf(compacted)
  const chain = foldChain(compacted, read)
  assert.equal(activeContextSpawn(read, chain), spawn)
  assert.ok(read(spawn) !== undefined)
})

test("a restore states a resumption, never a first sight — the two roads of switch speak apart", async () => {
  // the same tape showed a restored context, met by "the new context's
  // first sight" with no new input, re-emit its whole settled report
  const { tape, processor, port } = fixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    trap("switch", { to: "caller" }),
    say("home"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  const results = resultsOf(processor, tape)
  assert.match(String(results[0]), /first sight/) // the spawn road
  assert.match(String(results[1]), /resumes where it left/) // the restore road
  assert.ok(!String(results[1]).includes("first sight"))
})

test("the restore road returns a value — parting words ride, the source block is a typed part, the note hands its token", async () => {
  // measured on a live tape: a researcher put its report and dutifully
  // switched home — the restore result carried no value at all, and the
  // resumed base told the operator the finished work was still pending
  const { tape, processor, port } = fixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    { stop: "trap" as const, content: [{ kind: "text" as const, text: "report filed: the answer is 42" }], call: { tool: "switch", args: { to: "caller" } } },
    say("home"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  let restore: { call: Hash; content: readonly { kind: string; text?: string; block?: Hash }[] } | undefined
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "result") continue
    const record = block.body.content.find((part) => part.kind === "json")
    if (record?.kind !== "json" || !isJsonRecord(record.value)) continue
    if (String(record.value["note"]).includes("resumes where it left")) restore = { call: block.body.call, content: block.body.content }
  }
  assert.ok(restore !== undefined)
  const met = restore
  const source = met.call as string
  // the transfer value, the return program's shape: the parting words as
  // text, the switching context's output record as a durable typed edge,
  // the note speaking its bracketed token and the relay law
  assert.ok(met.content.some((part) => part.kind === "text" && part.text === "report filed: the answer is 42"))
  assert.ok(met.content.some((part) => part.kind === "block" && part.block === met.call))
  const note = String((met.content.find((part) => part.kind === "json") as unknown as { value: Record<string, unknown> }).value["note"])
  assert.ok(note.includes(`[${source.slice(7, 19)}]`))
  assert.match(note, /operator's document collapses the other context/)
  assert.match(note, /never return a pointer/)
  // and the register names the same block the note hands
  assert.equal(processor.state().registers.bindings.get("returned"), met.call)
})

test("the boundaries name what each seam enters — the spawn road a fresh context, the restore road the image, the return the caller", async () => {
  // a full round trip on the bare machine (no idle hook): spawn the
  // worker, let it halt, knock, and it switches back by its own call
  const { tape, processor, port } = fixture([
    say("hello from root"),
    trap("switch", { system: "worker-pin", input: "work" }),
    say("worker done"),
    trap("switch", { to: "caller" }),
    say("home again"),
  ])
  const rootPin = port.put("You are the root persona.")
  const workerPin = port.put("You are the worker.")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("hi")
  await processor.drain()
  port.deliver("go")
  await processor.drain()
  port.deliver("come home")
  await processor.drain()
  const boundaries = boundariesOf(processor.read, tape.scan())
  const entered = [...boundaries.values()]
  assert.equal(entered.length, 2)
  // the spawn road: a fresh context on the declaration, named by its call
  assert.equal(entered[0]?.system, workerPin)
  assert.ok(entered[0]?.spawn !== undefined)
  // the restore road: the saved base image — its declaration, no spawn
  assert.equal(entered[1]?.system, rootPin)
  assert.equal(entered[1]?.spawn, undefined)
})

test("a return's input is a boundary too — it enters the restored caller", async () => {
  const { tape, processor, port } = supervisedFixture([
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
  await processor.drain()
  const boundaries = boundariesOf(processor.read, tape.scan())
  const entered = [...boundaries.values()]
  assert.equal(entered.length, 2) // the spawn seam, then the return seam
  assert.equal(entered[1]?.system, rootPin) // the return enters the base
  assert.equal(entered[1]?.spawn, undefined)
})

test("the process table of a bare machine is one current row — the base context, no spawn call", async () => {
  const { tape, processor, port } = fixture([say("hi")])
  const pin = port.put("root declaration")
  processor.writeRegisters([{ name: "system", block: pin }])
  port.deliver("hello")
  await processor.drain()
  assert.deepEqual(processTable(processor.read, tape.scan(), processor.state().registers), [{ state: "current", mail: 0, system: pin }])
})

test("the process table folds off the tape — a spawn shows the current guest and the caller's standing frame", async () => {
  const { tape, processor, port } = fixture([
    say("hello from root"),
    trap("switch", { system: "worker-pin", input: "work" }),
    say("working"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("hi")
  await processor.drain()
  port.deliver("spawn")
  await processor.drain()
  const registers = processor.state().registers
  const rows = processTable(processor.read, tape.scan(), registers)
  assert.equal(rows.length, 2)
  // the current context: the guest, named by the switch call it serves
  assert.deepEqual(rows[0], { state: "current", mail: 0, spawn: registers.after, system: workerPin })
  // the caller's frame, filed by the switch and read off the chain alone —
  // a base context, so no spawn call names it
  assert.equal(rows[1]?.state, "suspended")
  assert.equal(rows[1]?.system, rootPin)
  assert.equal(rows[1]?.spawn, undefined)
  assert.equal(rows[1]?.mail, 0)
  const frame = rows[1]?.image
  const record = frame === undefined ? undefined : processor.read(frame)
  assert.ok(record !== undefined)
  assert.deepEqual(processOf(record.body), { system: rootPin })
})

test("the process table follows a send — the successor carries the row and the mail counts", async () => {
  const { tape, processor, port } = fixture([
    trap("switch", { system: "worker-pin", input: "work" }),
    trap("send", { to: "caller", input: "progress: half done" }),
    say("still working"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  const rows = processTable(processor.read, tape.scan(), processor.state().registers)
  assert.equal(rows.length, 2)
  assert.equal(rows[0]?.state, "current")
  assert.equal(rows[0]?.system, workerPin)
  // one standing image: the mailed successor, never the superseded frame
  assert.equal(rows[1]?.state, "suspended")
  assert.equal(rows[1]?.system, rootPin)
  assert.equal(rows[1]?.mail, 1)
})

test("the process table follows the operator's post — a world input naming { posted, process } supersedes the image", async () => {
  const { tape, processor, port } = fixture([trap("switch", { system: "worker-pin", input: "work" }), say("working")])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  const rows = processTable(processor.read, tape.scan(), processor.state().registers)
  const frame = rows[1]?.image
  assert.ok(frame !== undefined)
  const held = processor.read(frame)
  assert.ok(held !== undefined)
  const image = processOf(held.body)
  assert.ok(image !== undefined)
  // the operator's act, as the endpoint performs it: the successor quiet,
  // one input naming the supersession
  const successor = port.put(imageContent({ ...image, mail: [...(image.mail ?? []), "wrap up"] }))
  port.deliver([{ kind: "json", value: { posted: frame as string, process: successor as string } }])
  const after = processTable(processor.read, tape.scan(), processor.state().registers)
  assert.equal(after[1]?.image, successor)
  assert.equal(after[1]?.mail, 1)
})

test("the process table shows a returned idler — filed by the return, the caller's consumed frame gone", async () => {
  const { tape, processor, port } = supervisedFixture([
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
  await processor.drain()
  const registers = processor.state().registers
  const rows = processTable(processor.read, tape.scan(), registers)
  assert.equal(rows.length, 2)
  // the base is back and owes nothing
  assert.deepEqual(rows[0], { state: "current", mail: 0, system: rootPin })
  // the idler stands re-enterable, named by its spawn call — the very
  // frame the `caller` register points at, now readable off the tape alone
  assert.equal(rows[1]?.state, "returned")
  assert.equal(rows[1]?.system, workerPin)
  assert.ok(rows[1]?.spawn !== undefined)
  assert.equal(rows[1]?.image, registers.bindings.get("caller"))
})
