import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { compileSeed } from "../composition/seed.ts"
import { Machine } from "../machine.ts"
import type { Context, Generation, Model } from "../model.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue, RETURN_VIA } from "../processor/invocation.ts"
import { decodeContent, inputOptions, readEvent } from "../processor/record.ts"
import { standingReturn } from "../processor/execution.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import { sessionCalls, sessionDoing, sessionHolds } from "../processor/session-view.ts"
import { CONTINUATION_RESUMES, unmetConditions } from "../processor/continuation.ts"
import { encodeUtf8 } from "../utils/utf8.ts"

// Stan staging trace 2026-09-23: a task's declared check refused one research answer 63 times and a finished page
// 12 times; these witnesses hold the laws that end that loop and make each refusal say what it found.

const checked = `---
model: {class: generation}
name: main
description: Generate until the declared check approves.
on_stop:
  if:
    call: check
    args:
      answer: json($($head.edges[json($head.data()).content]).data())[0].text
  matches:
    type: object
    required: [ok]
    properties:
      ok:
        type: object
        required: [noul]
        properties: {noul: {type: number, minimum: 0.5}}
  then:
    return: $($head.edges[json($head.data()).content])
  else: {resume: true}
---
Work.
---
model: {class: classifier}
name: check
description: Check the result.
parameters:
  type: object
  required: [answer]
  properties: {answer: {type: string}}
  additionalProperties: false
questions:
  ok: {type: noul, instructions: Is the work done?}
---
Check.
`

const inspected = `---
model: {class: generation}
name: main
description: Report what the stop delivered.
on_stop:
  return:
    call: inspect
    args:
      events: calls(head)
---
Work.
---
model: {class: generation}
name: inspect
description: Inspect the evidence.
parameters: {type: object}
---
Inspect.
`

const plain = `---
model: {class: generation}
name: main
description: Answer.
---
Work.
`

const fixture = async (text: string, model: (name: string) => Model = () => ({ generate: async () => ScriptedModel.say("unused") })) => {
  const memory = volatileMemory(), heads = new VolatileHead()
  const definitions = parseSourceBlock(text, "routine.md")
  const bundle = compileSeed(new Map(definitions.map(definition => [definition.name, definition])), "main")
  const machine = new Machine({ memory, heads, resultBytes: 16000, model: target => model(readContextDescriptor(memory, target).name) })
  await machine.start(bundle, appendValue(memory, {}))
  return { memory, machine, processor: new Processor(memory, { resultBytes: 16000 }) }
}

const texts = (context: Context): string => JSON.stringify(context.messages)

test("a check that never approves resumes the model a bounded number of times, then admits the stop unconfirmed", async () => {
  let generations = 0, checks = 0
  const windows: Context[] = []
  const f = await fixture(checked, name => ({ generate: async context => {
    if (name === "check") { checks++; return ScriptedModel.say(JSON.stringify({ ok: { noul: 0.1 } })) }
    windows.push(context)
    return ScriptedModel.say(`attempt ${++generations}`)
  } }))
  await f.machine.run(40)
  assert.equal(CONTINUATION_RESUMES, 2)
  assert.equal(generations, CONTINUATION_RESUMES + 1, "the model is sent back twice, never more")
  assert.equal(checks, CONTINUATION_RESUMES + 1, "each stop is checked, the admitted one too")
  assert.equal(f.machine.status, "terminal")
  const returned = standingReturn(f.memory, f.machine.head)!
  assert.deepEqual(decodeContent(f.memory.get(returned.value)!), [{ kind: "text", text: "attempt 3" }])
  assert.deepEqual(readEvent(f.memory, f.machine.head).kind === "return" ? (readEvent(f.memory, f.machine.head) as { unconfirmed?: readonly string[] }).unconfirmed : undefined, ["ok"], "the return names the condition it was admitted without")
  assert.match(texts(windows[1]!), /refusal 1 of at most 2/)
  assert.match(texts(windows[1]!), /- ok \(0\.10\): Is the work done\?/, "a refusal names the question's words and its value")
  assert.match(texts(windows[1]!), /Never send the answer/)
  assert.match(texts(windows[2]!), /refusal 2 of at most 2/)
  assert.match(texts(windows[2]!), /delivered whatever the check says/, "the last resume says the next stop is delivered")
})

test("an approved stop returns without unconfirmed conditions", async () => {
  const f = await fixture(checked, name => ({ generate: async () => name === "check" ? ScriptedModel.say(JSON.stringify({ ok: { noul: 0.9 } })) : ScriptedModel.say("done") }))
  await f.machine.run(20)
  const event = readEvent(f.memory, f.machine.head)
  assert.equal(event.kind, "return")
  assert.equal((event as { unconfirmed?: readonly string[] }).unconfirmed, undefined)
})

test("unmet conditions are read field by field against the condition's schema", () => {
  const schema = { type: "object", required: ["covered", "failed"], properties: { covered: { type: "object", properties: { noul: { type: "number", minimum: 0.5 } } } }, additionalProperties: { type: "object", properties: { noul: { type: "number", exclusiveMaximum: 0.5 } } } }
  assert.deepEqual(unmetConditions({ covered: { noul: 0.9 }, failed: { noul: 0.1 } }, schema), [])
  assert.deepEqual(unmetConditions({ covered: { noul: 0.2 }, failed: { noul: 0.8 }, claimed: { noul: 0.1 } }, schema), ["covered", "failed"])
  assert.deepEqual(unmetConditions({ covered: { noul: 0.9 } }, schema), ["failed"], "a required field that is absent is named")
  assert.deepEqual(unmetConditions("no", schema), ["condition"])
})

test("a failure a later call of its tool went past is marked superseded; calls of one batch never supersede each other", async () => {
  const f = await fixture(plain)
  const { processor, memory } = f
  let head = processor.step(processor.state(f.machine.head), ScriptedModel.bundle({ tool: "store", args: { value: "one" } }, { tool: "store", args: { value: "two" } }))
  const batch = processor.state(head).tools
  head = processor.result(head, batch[0]!.request, batch[0]!.slot, appendValue(memory, { error: "refused in the batch" }))
  head = processor.result(head, batch[1]!.request, batch[1]!.slot, appendValue(memory, { stored: true }))
  let calls = sessionCalls(memory, head, undefined, { items: 10 })
  assert.deepEqual(calls.map(call => [call.outcome, call.superseded ?? false]), [["returned", false], ["failed", false]], "a sibling in the same batch is no later step")
  head = processor.step(processor.state(head), ScriptedModel.call("store", { value: "three" }))
  const later = processor.state(head).tools[0]!
  head = processor.result(head, later.request, later.slot, appendValue(memory, { stored: true }))
  calls = sessionCalls(memory, head, undefined, { items: 10 })
  assert.deepEqual(calls.map(call => [call.outcome, call.superseded ?? false]), [["returned", false], ["returned", false], ["failed", true]])
})

test("the machine's own check calls are no act of the session: doing and holds read the work", async () => {
  const f = await fixture(checked)
  const { processor, memory } = f
  let head = processor.step(processor.state(f.machine.head), ScriptedModel.call("store", { value: "draft" }))
  const stored = processor.state(head).tools[0]!
  head = processor.result(head, stored.request, stored.slot, appendValue(memory, { stored: true }))
  head = processor.step(processor.state(head), ScriptedModel.say("The catalog is published."))
  head = processor.control(head)!
  assert.equal(processor.execution(head).children.length, 1, "the check runs as the machine's call")
  assert.equal(sessionDoing(memory, head), "The catalog is published.", "doing names the proposed answer, never `calling check`")
  assert.deepEqual(sessionHolds(memory, head), [], "holds lists no machine check: its request names a subject, the store names none")
})

test("a page the stop's link published is evidence the check reads first, as the machine's own act", async () => {
  const f = await fixture(inspected)
  const { processor, memory } = f
  const page = appendValue(memory, { title: "Kebabs", content: "sha256:" + memory.append(encodeUtf8("<html></html>"), []).toString(), mediaType: "text/html" })
  const file = memory.append(encodeUtf8("a,b\n"), [])
  const generation: Generation = { ...ScriptedModel.say(`Done: [Kebabs](screen:${reference(page)}) and [the data](${reference(file)}).`), made: [page.toString(), file.toString()] }
  let head = processor.step(processor.state(f.machine.head), generation)
  head = processor.control(head)!
  const events = JSON.parse(processor.compile(processor.execution(head).children[0]!.head).argument!.text).events
  assert.deepEqual(events.items.slice(0, 2).map((item: Record<string, unknown>) => [item["tool"], item["made"], item["subject"], item["outcome"]]), [["publish", "page", "Kebabs", "returned"], ["publish", "attachment", "the data", "returned"]])
})

test("words stand canonical: the margin a model emits around them is not admitted", async () => {
  const f = await fixture(plain)
  const head = f.processor.step(f.processor.state(f.machine.head), ScriptedModel.say("\n\n\n  Hello there.  \n\n"))
  const event = readEvent(f.memory, head)
  assert.equal(event.kind, "return")
  assert.deepEqual(decodeContent(f.memory.get((event as { value: import("../memory/address.ts").Address }).value)!), [{ kind: "text", text: "Hello there." }])
})

test("a cut is named before its words are read: an invented reference in cut words is kept as said, the limit is the cause", async () => {
  const f = await fixture(plain)
  const head = f.processor.step(f.processor.state(f.machine.head), { items: [{ kind: "text", text: "Let me sharpen the answer [address=sha256:7c83c25fa89c] and" }], finishReason: "limit", limit: "the output limit cut the words" })
  const event = readEvent(f.memory, head)
  assert.equal(event.kind, "rejection")
  if (event.kind !== "rejection") return
  assert.equal(event.cause, "cut")
  assert.equal(event.reason, "the output limit cut the words")
  assert.match(JSON.stringify(decodeContent(f.memory.get(event.value!)!)), /7c83c25fa89c/, "the cut words rest as data, unresolved")
})

test("an ending admitted unconfirmed says so to the line that reads it", async () => {
  const f = await fixture(plain)
  assert.throws(() => inputOptions({ unconfirmed: ["covered"] }), /invalid input unconfirmed/, "only the machine's delivery carries it")
  const head = f.processor.input(f.machine.head, [{ kind: "text", text: "The catalog." }], { source: "machine", origin: { via: RETURN_VIA, from: reference(f.machine.head) }, unconfirmed: ["covered", "unanswered"] })
  const event = readEvent(f.memory, head)
  assert.deepEqual(event.kind === "input" ? event.unconfirmed : undefined, ["covered", "unanswered"], "the record keeps it")
  assert.match(JSON.stringify(f.processor.compile(head).messages), /without confirming it: its declared check still found covered, unanswered unmet/)
})
