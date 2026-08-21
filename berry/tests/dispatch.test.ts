import { test } from "node:test"
import assert from "node:assert/strict"
import { canonicalText, isJsonRecord } from "../tape/hash.ts"
import type { Json } from "../tape/hash.ts"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { draftOf, encodeDraft, idOf } from "../tape/block.ts"
import { readerOf } from "../tape/closure.ts"
import { Processor } from "../processor/processor.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { ScriptedModel, bundle, say, trap } from "../adapters/scripted-model.ts"
import { Port } from "../world/port.ts"
import { attachedThreads, contextWindow, monitorAttach, monitorReturn, monitorSend, monitorSwitch, processTable } from "../monitor/monitor.ts"
import { dispatcherOf } from "../monitor/dispatch.ts"

/**
 * The dispatcher (§13; OS/360 MVT): attached threads run BESIDE the base
 * — the attach files a thread on the tape, the tag slices the queue and
 * attributes the interleaved records, the end-of-task returns the value
 * by message, and the base answers the operator while the work runs.
 */

const TABLE = { ...TRAP_TABLE, switch: monitorSwitch, attach: monitorAttach, send: monitorSend }

const fixture = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  const processor = new Processor(tape, model, TABLE, { window: contextWindow, idle: monitorReturn, dispatch: dispatcherOf() })
  const port = new Port(processor)
  return { tape, model, processor, port }
}

test("attach runs beside — the value returns by message and the base's registers never move", async () => {
  const { tape, model, processor, port } = fixture([
    trap("attach", { system: "worker-pin", input: "solve 6*7" }), // base spawns the parallel thread
    say("attached; carrying on"), // base's continuation — INTERLEAVED before the worker's work
    { stop: "trap" as const, content: [{ kind: "text" as const, text: "zebra-inner-step" }], call: { tool: "grep", args: { query: "zebra" } } }, // the worker's inner trajectory
    say("the answer is 42"), // the worker's last output — the return value
    say("worker reported 42"), // base meets the return input
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()

  // the thread was filed and ended on the tape — the fold's truth
  const threads = attachedThreads(processor.read, tape.scan())
  assert.equal(threads.length, 1)
  assert.ok(threads[0]?.ended)

  // the worker's records wear its tag; the base's wear none
  let taggedOutputs = 0
  let returnInput: { readonly [key: string]: Json } | undefined
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "output" && block.body.spawn !== undefined) taggedOutputs += 1
    if (block?.body.kind === "input" && block.provenance === "monitor") {
      const record = block.body.content.find((part) => part.kind === "json")
      if (record?.kind === "json" && isJsonRecord(record.value) && typeof record.value["attached"] === "string") {
        returnInput = record.value
        assert.equal(block.body.spawn, undefined) // the attacher is base: the return rides untagged
        assert.ok(block.body.content.some((part) => part.kind === "text" && part.text === "the answer is 42")) // the value rides
        assert.ok(block.body.content.some((part) => part.kind === "block")) // the durable typed edge
      }
    }
  }
  assert.equal(taggedOutputs, 2) // exactly the worker's two turns
  assert.ok(returnInput !== undefined)
  assert.equal(returnInput["attached"], threads[0]?.spawn)
  assert.match(String(returnInput["note"]), /never return a pointer/) // the one relay law

  // isolation both ways: the worker never saw the base's words, the base
  // never compiled the worker's trajectory — only the returned value
  const contexts = model.contexts.map((held) => canonicalText(held as unknown as Json))
  const worker = contexts.find((held) => String(held).includes('"text":"solve 6*7"')) // the task as a delivered message, not the attach args
  assert.ok(worker !== undefined) // the worker compiled its task
  assert.ok(!String(worker).includes('"go"')) // and never the base's words
  const final = String(contexts[contexts.length - 1])
  assert.match(final, /the answer is 42/) // the return value entered base's window
  assert.ok(!final.includes("zebra-inner-step")) // the inner trajectory never did

  // the base's registers never moved: attach saves no frame
  assert.equal(processor.state().registers.bindings.get("caller"), undefined)
  assert.equal(processor.state().registers.system, rootPin)
})

test("fan-out — one bundle attaches two threads; both run, both return, the table says so", async () => {
  const { tape, processor, port } = fixture([
    bundle({ tool: "attach", args: { system: "worker-pin", input: "first task" } }, { tool: "attach", args: { system: "worker-pin", input: "second task" } }),
    say("both attached"), // base's continuation — the foreground runs first
    say("first done"), // then the rotor serves the attached threads in filing order
    say("second done"),
    say("both returns heard"), // one base turn draws both return inputs
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("fan out")
  await processor.drain()
  const threads = attachedThreads(processor.read, tape.scan())
  assert.equal(threads.length, 2)
  assert.ok(threads.every((held) => held.ended))
  const rows = processTable(processor.read, tape.scan(), processor.state().registers)
  assert.equal(rows.filter((row) => row.state === "returned").length, 2)
})

test("the attached mask — switch is masked off a worker, and the fault says so", async () => {
  const { tape, processor, port } = fixture([
    trap("attach", { system: "worker-pin", input: "try to escape" }),
    say("attached"), // base's continuation — interleaved first
    trap("switch", { to: "caller" }), // the worker's forbidden transfer
    say("staying put"), // the worker concludes
    say("heard the return"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  await processor.drain()
  let masked = false
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind !== "result") continue
    const record = block.body.content.find((part) => part.kind === "json")
    if (record?.kind === "json" && isJsonRecord(record.value) && record.value["fault"] === "tool_masked") masked = true
  }
  assert.ok(masked)
})

test("the operator speaks to base while the worker runs — untagged mail is base's alone", async () => {
  const { processor, model, port } = fixture([
    trap("attach", { system: "worker-pin", input: "long task" }),
    say("attached; hello operator"), // base's continuation — interleaved first
    say("working done"), // the worker's run
    say("worker done heard"),
  ])
  const rootPin = port.put("root declaration")
  const workerPin = port.put("worker declaration")
  processor.writeRegisters([
    { name: "system", block: rootPin },
    { name: "worker-pin", block: workerPin },
  ])
  port.deliver("go")
  const running = processor.drain()
  port.deliver("how is it going") // the operator's note, untagged — base's slice
  await running
  await processor.drain()
  // the worker never compiled the operator's note — its slice is its tag's
  const contexts = model.contexts.map((held) => canonicalText(held as unknown as Json))
  const worker = contexts.find((held) => String(held).includes('"text":"long task"'))
  assert.ok(worker !== undefined)
  assert.ok(!String(worker).includes("how is it going"))
  // base drew it
  assert.ok(contexts.some((held) => String(held).includes("how is it going")))
})

test("send to a RUNNING thread delivers now — a tagged input, never a dead letter", async () => {
  // the live window exists only mid-flight, so the road is pinned as a
  // unit: a tape holding a live attach filing (no end record), and send
  // aimed at its image — the discriminator must take the delivery road
  const tape = new MemoryTape()
  const read = readerOf(tape)
  const declaration = idOf(draftOf({ kind: "data", content: [{ kind: "text", text: "worker declaration" }] }, "world"))
  tape.append(encodeDraft(draftOf({ kind: "data", content: [{ kind: "text", text: "worker declaration" }] }, "world")))
  const callDraft = draftOf({ kind: "output", completion: { stop: "trap", content: [], call: { tool: "attach", args: { system: declaration as string, input: "task" } } } }, "model")
  const call = idOf(callDraft)
  tape.append(encodeDraft(callDraft))
  const seedDraft = draftOf({ kind: "data", content: [{ kind: "json", value: { attach: { call: call as string, at: 0 } } }, { kind: "block", block: call }] }, "monitor")
  const spawn = idOf(seedDraft)
  tape.append(encodeDraft(seedDraft))
  const imageDraftHeld = draftOf(
    { kind: "data", content: [{ kind: "json", value: { process: { system: declaration as string, after: call as string, spawn: spawn as string } } }, { kind: "block", block: declaration }] },
    "monitor",
  )
  const image = idOf(imageDraftHeld)
  tape.append(encodeDraft(imageDraftHeld))
  tape.append(encodeDraft(draftOf({ kind: "result", call, content: [{ kind: "json", value: { attached: spawn as string, image: image as string } }] }, "processor")))
  const outcome = await monitorSend({
    read,
    scan: () => tape.scan(),
    registers: { bindings: new Map() },
    args: { to: image as string, input: "a note for the runner" },
    call,
  })
  const record = outcome.content.find((part) => part.kind === "json")
  assert.ok(record?.kind === "json" && isJsonRecord(record.value))
  assert.equal(record.value["delivered"], spawn as string) // the live road, not the mailbox
  const delivered = outcome.appends?.[0]
  assert.ok(delivered !== undefined && delivered.body.kind === "input")
  assert.equal(delivered.body.spawn, spawn) // the note wears the thread's tag
})
