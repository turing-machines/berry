import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import { pinnedArgument, systemOf, whole } from "../scripts/eval-value.ts"

const options = { resultBytes: 4096 }
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []): Address => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("the task stands in the system region: the argument rides the system text whole, spelled short, and the opening names only its address", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const evidence = appendValue(memory, { proof: true })
  const argument = appendValue(memory, { task: "count the words", evidence: reference(evidence) })
  const origin = processor.origin(descriptor(memory, "root"), argument)
  const context = processor.compile(origin)
  assert.equal(systemOf(context), "root")
  assert.match(pinnedArgument(context)!, /^\{"evidence":"sha256:[0-9a-f]{12}","task":"count the words"\}$/, "the pin follows the descriptor's system, references spelled short")
  assert.ok(context.addresses.includes(evidence.toString()), "a reference in the pinned argument is visible")
  const opening = context.messages[0]!.content[0]
  assert.ok(opening?.kind === "text")
  assert.match(opening.text, /^Execute this invocation using your instructions\. The argument stands in your system text; its address is sha256:[0-9a-f]{12}\.$/)
  assert.deepEqual(JSON.parse(pinnedArgument(context)!), { evidence: reference(evidence).slice(0, 19), task: "count the words" })
  const plain = processor.compile(processor.origin(descriptor(memory, "root"), appendValue(memory, "just words")))
  assert.equal(pinnedArgument(plain), "just words", "a string argument is pinned as its text")
})

test("a long argument pins its addressed head, and an empty argument also names its value", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 1_000_000 })
  const long = appendValue(memory, { text: "x".repeat(20_000) })
  const context = processor.compile(processor.origin(descriptor(memory, "root"), long))
  const pin = context.system.slice(context.system.indexOf("\n\nThe argument of this invocation") + 2)
  assert.match(pin, /^The argument of this invocation, its first 8192 characters \(the whole stands at sha256:[0-9a-f]{12}; load reads it\):\n/)
  const head = pinnedArgument(context)!
  assert.equal(head.length, 8192, "the pin holds the head, never more")
  const spelled = /the whole stands at (sha256:[0-9a-f]{12})/.exec(context.system)![1]!
  assert.equal(whole(context, spelled).toString(), long.toString())
  const empty = processor.compile(processor.origin(descriptor(memory, "root"), appendValue(memory, {})))
  assert.equal(systemOf(empty), "root")
  assert.equal(pinnedArgument(empty), "{}", "the empty argument is addressed too")
  assert.match(empty.messages[0]!.content[0]!.kind === "text" ? (empty.messages[0]!.content[0] as { text: string }).text : "", /The argument is empty: the work is stated in the messages that follow\.$/)
})

test("an inherited window's preface carries the parent's task, so a summarizer reads what the caller was asked", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const origin = processor.origin(root, appendValue(memory, { task: "preserve evidence" }))
  const worked = processor.step(processor.state(origin), ScriptedModel.call("store", { value: "work" }))
  const pending = processor.state(worked)
  assert.equal(pending.status, "waiting")
  const landed = pending.status === "waiting" ? processor.result(worked, pending.tools[0]!.request, pending.tools[0]!.slot, appendValue(memory, { ok: true })) : worked
  const launched = processor.step(processor.state(landed), ScriptedModel.call("compact", {}))
  const child = processor.state(launched).children[0]!
  // A child whose base is moved onto the caller's line inherits the caller's frozen window, as a compactor does.
  const inherited = processor.compile(processor.setBase(child.head, processor.registers(landed).base))
  const preface = inherited.messages[0]!.content[0]
  assert.ok(preface?.kind === "text")
  assert.match(preface.text, /^Inherited conversation from invocation [0-9a-f]{64}, frozen before this invocation\. Its argument, the task it was given: \{"task":"preserve evidence"\}/)
  assert.equal(systemOf(inherited), "compact")
  assert.equal(pinnedArgument(inherited), "{}", "the child's own argument is empty")
})
