import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { compileSeed } from "../composition/seed.ts"
import { Machine } from "../machine.ts"
import type { Context, Model } from "../model.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendEvent, decodeContent, readEvent } from "../processor/record.ts"
import { standingReturn } from "../processor/execution.ts"
import { Processor } from "../processor/processor.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { continuationDefinition, continuationJson, continuationValue } from "../processor/continuation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { encodeJson, type Json } from "../utils/json.ts"
import { Block } from "../memory/block.ts"
import { Conversation } from "../server/conversation.ts"
import { isReply } from "../server/wire.ts"

for (const contract of ["returns: {type: object}", "on_stop:\n  return: $($head.edges[json($head.data()).content])"]) test(`input during a generation does not publish an unaccepted candidate: ${contract}`, async () => {
  const f = await fixture(`---\nmodel: generation\nname: main\ndescription: A contracted answer.\n${contract}\n---\nAnswer.`, () => ({ generate: async () => ScriptedModel.say("unused") }))
  const processor = new Processor(f.memory, { resultBytes: 16000 })
  const snapshot = processor.state(f.machine.head)
  const input = processor.input(f.machine.head, [{ kind: "text", text: "Also include the new figures" }])
  const candidate = processor.step(snapshot, ScriptedModel.say("unaccepted answer"), input)
  assert.equal(readEvent(f.memory, candidate).kind, "output")
  const reader = { head: candidate, read: (address: import("../memory/address.ts").Address) => f.memory.get(address) }
  const page = new Conversation(reader).page()
  assert.equal(page.messages.filter(isReply).length, 0)
  assert.ok(page.messages.some(message => message.role === "assistant" && message.working === true))
  assert.equal(new Conversation(reader).page(candidate, [], { limit: 1 }).messages.filter(isReply).length, 0)
})

const source = `---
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
Work. After a negative check, finish the remaining work before answering again.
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

const fixture = async (text: string, model: (name: string) => Model) => {
  const memory = volatileMemory(), heads = new VolatileHead()
  const definitions = parseSourceBlock(text, "routine.md")
  const bundle = compileSeed(new Map(definitions.map(definition => [definition.name, definition])), "main")
  const machine = new Machine({ memory, heads, resultBytes: 16000, model: target => model(readContextDescriptor(memory, target).name) })
  await machine.start(bundle, appendValue(memory, {}))
  return { memory, heads, machine }
}

test("effects none forbids declarative calls as well as model calls", async () => {
  let checks = 0
  const f = await fixture(source.replace("name: main", "name: main\neffects: none"), name => ({ generate: async () => {
    if (name === "check") checks++
    return ScriptedModel.say("Candidate")
  } }))
  await assert.rejects(f.machine.run(5), /permits no tool calls/)
  assert.equal(checks, 0)
})

test("a declared loop checks each stop and resumes the same model invocation; only the approved candidate returns", async () => {
  let generations = 0, checks = 0
  const windows: Context[] = []
  const f = await fixture(source, name => ({ generate: async context => {
    if (name === "check") {
      checks++
      const page = new Conversation({ get head() { return f.machine.head }, read: address => f.memory.get(address) }).page()
      assert.equal(page.messages.filter(message => message.role === "assistant").length, 0, "candidates awaiting or rejected by on_stop are not delivered answers")
      assert.equal(f.machine.sessionsView()[0]!.doing, "finishing")
      assert.equal(JSON.parse(context.argument!.text).answer, checks === 1 ? "unfinished" : "finished")
      return ScriptedModel.say(JSON.stringify({ ok: { noul: checks === 2 ? 0.9 : 0.1 } }))
    }
    windows.push(context)
    return ScriptedModel.say(++generations === 1 ? "unfinished" : "finished")
  } }))
  await f.machine.run(10)
  assert.equal(generations, 2)
  assert.equal(checks, 2)
  assert.equal(windows[0]!.request, windows[1]!.request)
  assert.match(JSON.stringify(windows[1]!.messages), /unfinished/)
  assert.match(JSON.stringify(windows[1]!.messages), /0.1/, "the negative classifier receipt reaches the resumed model")
  assert.match(JSON.stringify(windows[1]!.messages), /proposed answer was NOT delivered/, "resumption explicitly denies delivery")
  assert.match(JSON.stringify(windows[1]!.messages), /refusal 1 of at most 2/, "the refusal is counted against its bound")
  assert.match(JSON.stringify(windows[1]!.messages), /- ok \(0\.10\): Is the work done\?/, "the refusal names the unmet question with its own words and value")
  assert.equal(windows[1]!.argument!.text, windows[0]!.argument!.text, "feedback does not replace the invocation argument")
  assert.equal(f.machine.status, "terminal")
  const returned = standingReturn(f.memory, f.machine.head)!
  assert.deepEqual(decodeContent(f.memory.get(returned.value)!), [{ kind: "text", text: "finished" }])
  const conversation = new Conversation({ head: f.machine.head, read: address => f.memory.get(address) })
  for (const window of [{}, { limit: 1 }]) assert.deepEqual(conversation.page(undefined, [], window).messages.filter(message => message.role === "assistant").map(message => message.content), [[{ kind: "text", text: "finished" }]], "one final answer, including after pagination or reopening")
})

test("a routine must declare its model; a graph is not a model-free routine", () => {
  assert.throws(() => parseSourceBlock(source.replace("model: {class: generation}\n", ""), "routine.md"), /first field is model/)
})

test("missing branch data fails instead of certifying completion", async () => {
  const f = await fixture(source.replace("answer: json($($head.edges[json($head.data()).content]).data())[0].text", "answer: json($argument.data()).missing"), () => ({ generate: async () => ScriptedModel.say("candidate") }))
  await assert.rejects(f.machine.run(5), /continuation field is unavailable/)
})

test("a check refused by a bounded resume that cannot answer admits the stop unchecked: never a refusal that restarts the caller, never a failure of its work", async () => {
  let generations = 0, checks = 0
  const f = await fixture(source, name => ({ generate: async () => {
    if (name === "check") { checks++; throw new Error("classification refused") }
    generations++
    return ScriptedModel.say("candidate")
  } }))
  await f.machine.run(10)
  assert.equal(generations, 1, "the caller is not sent back to work by a check that did not answer")
  assert.equal(checks, 1)
  const returned = standingReturn(f.memory, f.machine.head)!
  assert.deepEqual(decodeContent(f.memory.get(returned.value)!), [{ kind: "text", text: "candidate" }], "the work stands, as the spent bound would admit it")
  assert.deepEqual(returned.unconfirmed, ["unchecked"], "and it is never approved: the ending says it went unchecked")
})

test("a check whose refusal is no resume stays a gate: when it cannot answer, the invocation fails", async () => {
  const gate = source.replace("  else: {resume: true}", "  else:\n    return: $($head.edges[json($head.data()).content])")
  const f = await fixture(gate, name => ({ generate: async () => {
    if (name === "check") throw new Error("classification refused")
    return ScriptedModel.say("candidate")
  } }))
  await assert.rejects(f.machine.run(10), /continuation call failed:.*classification refused/)
  assert.equal(standingReturn(f.memory, f.machine.head), undefined, "an unavailable check cannot approve the candidate")
})

test("the former graph language is rejected; continuation forms have no aliases or implicit coercion", () => {
  assert.throws(() => parseSourceBlock(source.replace("call: check", "$call: check"), "routine.md"), /unknown continuation operator/)
  assert.throws(() => continuationDefinition({ return: { $call: "check", args: {} } }), /unknown continuation operator/)
  assert.throws(() => parseSourceBlock(source.replace("on_stop:", "flow:"), "routine.md"), /unknown frontmatter field flow/)
  for (const value of [{ resume: false }, { call: "x", args: {} }, { return: "x", next: "y" }, { if: true, matches: {}, then: { resume: true } }]) assert.throws(() => continuationDefinition(value))
  for (const op of ["$ref", "$register", "$read", "$select", "$history"]) assert.throws(() => continuationDefinition({ return: { [op]: "head" } }), /unknown continuation operator/)
})

test("a routine called by the model runs its continuation before its one return reaches the caller", async () => {
  const nested = `---
model: {class: generation}
name: main
description: Ask a worker.
tools: [worker]
---
Delegate.
${source.replace("name: main", "name: worker\nwait: true")}`
  let parentTurns = 0, workerTurns = 0, checks = 0
  const f = await fixture(nested, name => ({ generate: async context => {
    if (name === "main") {
      if (++parentTurns === 1) return ScriptedModel.call("worker", {})
      assert.match(JSON.stringify(context.messages), /approved/)
      assert.doesNotMatch(JSON.stringify(context.messages), /rejected candidate/)
      return ScriptedModel.say("Delivered")
    }
    if (name === "check") return ScriptedModel.say(JSON.stringify({ ok: { noul: ++checks === 1 ? 0.1 : 0.9 } }))
    if (++workerTurns === 1) return ScriptedModel.call("store", { value: { evidence: "work" } })
    return ScriptedModel.say(workerTurns === 2 ? "rejected candidate" : "approved")
  } }))
  await f.machine.run(20)
  assert.equal(parentTurns, 2)
  assert.equal(checks, 2)
  assert.equal(workerTurns, 3)
  assert.equal(f.machine.status, "terminal")
})

test("cold restoration consumes settled calls once and retains the candidate through window compaction", async () => {
  const f = await fixture(source, () => ({ generate: async () => { throw new Error("unused") } }))
  const processor = new Processor(f.memory, { resultBytes: 16000 })
  const candidate = processor.step(processor.state(f.machine.head), ScriptedModel.say("candidate"))
  const pending = processor.control(candidate)!
  const child = processor.execution(pending).children[0]!
  const checked = processor.step(processor.state(child.head), ScriptedModel.say('{"ok":{"noul":0.9}}'))
  const settled = processor.join(processor.select(pending, checked), checked)
  const branched = processor.control(settled)!
  const compacted = processor.setBase(branched, branched)
  for (const snapshot of [candidate, pending, settled, branched, compacted]) {
    const memory = volatileMemory(), heads = new VolatileHead()
    const head = importBundle(memory, exportBundle(f.memory, snapshot))
    heads.compareExchange(undefined, head)
    let checks = 0
    const machine = new Machine({ memory, heads, resultBytes: 16000, model: target => ({ generate: async () => {
      assert.equal(readContextDescriptor(memory, target).name, "check", "work is not repeated")
      checks++
      return ScriptedModel.say('{"ok":{"noul":0.9}}')
    } }) })
    await machine.start()
    await machine.run(10)
    assert.equal(checks, snapshot.equals(candidate) || snapshot.equals(pending) ? 1 : 0)
    assert.equal(machine.status, "terminal")
    assert.deepEqual(decodeContent(memory.get(standingReturn(memory, machine.head)!.value)!), [{ kind: "text", text: "candidate" }])
  }
})

test("generation results can feed another generation; JSON-looking free text remains text", async () => {
  const chained = `---
model: {class: generation}
name: main
description: Transform a result.
on_stop:
  return:
    call: transform
    args:
      text: json($($head.edges[json($head.data()).content]).data())[0].text
---
Say true.
---
model: {class: generation}
name: transform
description: Transform supplied text.
parameters: {type: object, required: [text], properties: {text: {type: string}}}
---
Transform.
`
  const f = await fixture(chained, name => ({ generate: async context => {
    if (name === "main") return ScriptedModel.say("true")
    assert.deepEqual(JSON.parse(context.argument!.text), { text: "true" })
    return ScriptedModel.say("transformed")
  } }))
  await f.machine.run(10)
  assert.deepEqual(decodeContent(f.memory.get(standingReturn(f.memory, f.machine.head)!.value)!), [{ kind: "text", text: "transformed" }])
})

test("cancellation and execution limits cannot turn a negative check into an approved return", async () => {
  const f = await fixture(source, name => ({ generate: async () => ScriptedModel.say(name === "check" ? '{"ok":{"noul":0.1}}' : "unapproved") }))
  await f.machine.run(4).catch(() => undefined)
  assert.equal(standingReturn(f.memory, f.machine.head), undefined)
  assert.ok(f.machine.trace().events.some(({ event }) => event.kind === "control"))
})

const structuredChain = `---
model: {class: generation}
name: main
description: Produce a typed answer.
returns:
  type: object
  required: [answer]
  properties: {answer: {type: integer, minimum: 1}}
  additionalProperties: false
on_stop:
  if:
    call: consume
    args: json(json($($head.edges[json($head.data()).content]).data())[0].text)
  matches: {const: accepted}
  then:
    return: $($head.edges[json($head.data()).content])
  else: {resume: true}
---
Answer.
---
model: {class: generation}
name: consume
description: Consume a typed answer.
parameters:
  type: object
  required: [answer]
  properties: {answer: {type: number}}
---
Consume.
`

test("the runtime repairs structured candidates before invoking the next routine, whose input may be broader", async () => {
  let attempts = 0, consumed = 0
  const requests: string[] = []
  const f = await fixture(structuredChain, name => ({ generate: async context => {
    if (name === "consume") {
      consumed++
      assert.equal(attempts, 3, "invalid candidates cannot cross the contract boundary")
      assert.deepEqual(JSON.parse(context.argument!.text), { answer: 2 })
      return ScriptedModel.say("accepted")
    }
    requests.push(context.request)
    if (++attempts === 1) return ScriptedModel.say("not JSON")
    const feedback = JSON.stringify(context.messages)
    assert.match(feedback, /expected schema/)
    assert.match(feedback, /minimum/)
    if (attempts === 2) return ScriptedModel.say('{"answer":"two"}')
    assert.match(feedback, /result.answer: expected integer, received string/)
    return ScriptedModel.say('{"answer":2}')
  } }))
  await f.machine.run(10)
  assert.equal(new Set(requests).size, 1, "repair retains the same invocation")
  assert.equal(consumed, 1)
  assert.deepEqual(decodeContent(f.memory.get(standingReturn(f.memory, f.machine.head)!.value)!), [{ kind: "text", text: '{"answer":2}' }])
})

test("a deterministic argument mapping that violates the next contract fails before calling its model", async () => {
  let generations = 0
  const broken = structuredChain.replace("args: json(json($($head.edges[json($head.data()).content]).data())[0].text)", "args: {answer: 'wrong'}")
  const f = await fixture(broken, name => ({ generate: async () => {
    assert.equal(name, "main", "the incompatible callee is never invoked")
    generations++
    return ScriptedModel.say('{"answer":2}')
  } }))
  await assert.rejects(f.machine.run(10), /consume arguments.answer: expected number, received string/)
  assert.equal(generations, 1, "a declaration error is not repaired by re-running a conforming model")
  assert.equal(standingReturn(f.memory, f.machine.head), undefined)
})

test("nested call expressions run in dependency order and restored receipts are not dispatched again", async () => {
  const text = `---
model: {class: generation}
name: main
description: Compose two calls of the same routine.
on_stop:
  return:
    call: echo
    args:
      text:
        call: echo
        args:
          text: json($($head.edges[json($head.data()).content]).data())[0].text
---
Start.
---
model: {class: generation}
name: echo
description: Echo with a suffix.
parameters: {type: object, required: [text], properties: {text: {type: string}}}
---
Echo.
`
  const f = await fixture(text, () => ({ generate: async () => ScriptedModel.say("unused") }))
  const processor = new Processor(f.memory, { resultBytes: 16000 })
  let head = processor.step(processor.state(f.machine.head), ScriptedModel.say("start"))
  for (const answer of ["start one", "start one two"]) {
    head = processor.control(head)!
    const child = processor.execution(head).children[0]!
    assert.equal(JSON.parse(processor.compile(child.head).argument!.text).text, answer === "start one" ? "start" : "start one")
    const returned = processor.step(processor.state(child.head), ScriptedModel.say(answer))
    head = processor.join(processor.select(head, returned), returned)
  }
  const memory = volatileMemory(), heads = new VolatileHead()
  heads.compareExchange(undefined, importBundle(memory, exportBundle(f.memory, head)))
  const restored = new Machine({ memory, heads, resultBytes: 16000, model: () => ({ generate: async () => { throw new Error("settled calls must not run again") } }) })
  await restored.start()
  await restored.run(5)
  assert.deepEqual(decodeContent(memory.get(standingReturn(memory, restored.head)!.value)!), [{ kind: "text", text: "start one two" }])
})

const historySource = (range = "history(head)") => `---
model: {class: generation}
name: main
description: Read the stopped invocation.
on_stop:
  return:
    call: inspect
    args:
      snapshot: head
      start: sessid
      events: ${range}
---
Work.
---
model: {class: generation}
name: inspect
description: Inspect exact history.
parameters: {type: object}
---
Inspect.
`

test("signal projections bound large payloads, retain failures and the latest stop, and exclude maintenance", async () => {
  const text = historySource("calls(head)").replace("      start: sessid", "      start: sessid\n      inputs: inputs(head)\n      returned: json($($head.edges[json($head.data()).content]).data())[0].text")
  const f = await fixture(text, () => ({ generate: async () => ScriptedModel.say("unused") }))
  const processor = new Processor(f.memory, { resultBytes: 16000 })
  let head = processor.input(f.machine.head, [{ kind: "text", text: "Also test it on a phone" }])
  head = processor.input(head, [{ kind: "text", text: "internal maintenance" }], { source: "machine", wake: false })
  for (let index = 0; index < 50; index++) {
    head = processor.step(processor.state(head), ScriptedModel.call("store", { value: { path: `file-${index}`, text: "SOURCE_CODE".repeat(4000) } }))
    const called = processor.state(head).tools[0]!
    head = processor.result(head, called.request, called.slot, appendValue(f.memory, index === 0 ? { error: "verification failed" } : { exitCode: 0, stdout: "large receipt ".repeat(300) }))
  }
  head = processor.step(processor.state(head), ScriptedModel.say("I will test it now."))
  head = processor.control(head)!
  const args = JSON.parse(processor.compile(processor.execution(head).children[0]!.head).argument!.text)
  assert.equal(args.returned, "I will test it now.", "the promise at stop is not lost in a history tail")
  assert.ok(Buffer.byteLength(JSON.stringify(args.events)) < 25_000)
  assert.ok(args.events.omitted > 0, "selection never masquerades as the whole history")
  assert.equal(args.events.items[0].outcome, "failed", "an old failure survives newer successful bulk output")
  assert.match(args.events.items[0].error, /verification failed/)
  assert.ok(!JSON.stringify(args.events).includes("SOURCE_CODE"))
  assert.deepEqual(args.inputs.items.map((input: { text: string }) => input.text), ["Also test it on a phone"])
})

test("history carries raw binary receipts by address and preserves complete UTF-8 and JSON receipts", async () => {
  const f = await fixture(historySource(), () => ({ generate: async () => ScriptedModel.say("done") }))
  const processor = new Processor(f.memory, { resultBytes: 16000 })
  const values = [
    f.memory.append(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 255]), []),
    f.memory.append(new TextEncoder().encode("Verified: site ready ✓ 🚀"), []),
    appendValue(f.memory, { ok: true }),
    f.memory.append(Uint8Array.from([...new TextEncoder().encode("x".repeat(5000)), 255]), []),
  ]
  let head = f.machine.head
  for (const value of values) {
    const argument = f.memory.append(encodeJson({ from: reference(value) }), [value])
    const request = appendEvent(f.memory, { kind: "output", predecessor: head, items: [{ kind: "invoke", tool: processor.tool("load")!, argument }] })
    head = processor.result(request, request, 0, value)
  }
  head = processor.step(processor.state(head), ScriptedModel.say("done"))
  const controlled = processor.control(head)!
  const child = processor.execution(controlled).children[0]!
  const events = JSON.parse(processor.compile(child.head).argument!.text).events
  const receipts = events.filter((event: { kind: string }) => event.kind === "result")
  assert.deepEqual(receipts.map((event: { value: unknown }) => event.value), [
    { kind: "data", address: reference(values[0]!), mediaType: "image/png" },
    "Verified: site ready ✓ 🚀",
    { ok: true },
    { kind: "data", address: reference(values[3]!), mediaType: "application/octet-stream" },
  ])
})

test("history is an inclusive predecessor range frozen at stop, independent of the moving base and later input", async () => {
  const source = historySource().replace("  return:\n", "  if:\n").replace("---\nWork.", "  matches: {}\n  then:\n    return: $($head.edges[json($head.data()).content])\n  else: {resume: true}\n---\nWork.")
  const f = await fixture(source, () => ({ generate: async () => ScriptedModel.say("unused") }))
  const processor = new Processor(f.memory, { resultBytes: 16000 })
  let head = processor.input(f.machine.head, [{ kind: "text", text: "before stop" }])
  head = processor.step(processor.state(head), ScriptedModel.say("candidate"))
  const stopped = readEvent(f.memory, head)
  assert.ok(stopped.kind === "control")
  head = processor.setBase(head, head)
  head = processor.input(head, [{ kind: "text", text: "after stop" }])
  // The final return must resume for this input; the inspection call still reads its immutable snapshot.
  const pending = processor.control(head)!
  const child = processor.execution(pending).children[0]!
  const argument = JSON.parse(processor.compile(child.head).argument!.text)
  assert.equal(argument.snapshot, reference(stopped.at))
  assert.equal(argument.events[0].kind, "origin")
  assert.equal(argument.events.at(-1).address, argument.snapshot)
  assert.match(JSON.stringify(argument.events), /before stop/)
  assert.doesNotMatch(JSON.stringify(argument.events), /after stop/)
})

test("history with identical bounds contains one event; a foreign bound and exhausted read budget fail explicitly", async () => {
  const single = await fixture(historySource("history(head, head)"), name => ({ generate: async context => {
    if (name === "inspect") assert.equal(JSON.parse(context.argument!.text).events.length, 1)
    return ScriptedModel.say("done")
  } }))
  await single.machine.run(5)
  const foreign = await fixture(historySource("history(argument, head)"), () => ({ generate: async () => ScriptedModel.say("done") }))
  await assert.rejects(foreign.machine.run(5), /history.from is not on/)
  const bounded = await fixture(historySource(), () => ({ generate: async () => ScriptedModel.say("unused") }))
  const processor = new Processor(bounded.memory, { resultBytes: 16000, inspection: { blocks: 1, bytes: 100000 } })
  const stopped = processor.step(processor.state(bounded.machine.head), ScriptedModel.say("done"))
  assert.throws(() => processor.control(stopped), /inspection exceeds/)
})

test("literal data that resembles expressions is not executed or linked", async () => {
  const text = historySource().replace("events: history(head)", 'events: {$literal: {call: missing, args: {$ref: "#/schema"}}}')
  const f = await fixture(text, name => ({ generate: async context => {
    if (name === "inspect") assert.deepEqual(JSON.parse(context.argument!.text).events, { call: "missing", args: { $ref: "#/schema" } })
    return ScriptedModel.say("done")
  } }))
  await f.machine.run(5)
  assert.equal(f.machine.status, "terminal")
})

test("a nested invocation's history starts at its frame and does not absorb the caller's line", async () => {
  const nested = `---
model: {class: generation}
name: main
description: Delegate.
tools: [worker]
---
Caller-only instructions.
${historySource().replace("name: main", "name: worker\nwait: true")}`
  let turns = 0, inspected = false
  const f = await fixture(nested, name => ({ generate: async context => {
    if (name === "main") return ++turns === 1 ? ScriptedModel.call("worker", {}) : ScriptedModel.say("done")
    if (name === "inspect") {
      const events = JSON.parse(context.argument!.text).events
      assert.equal(events[0].kind, "frame")
      assert.equal(events.filter((event: { kind: string }) => event.kind === "origin").length, 0)
      assert.equal(events.at(-1).kind, "output")
      inspected = true
    }
    return ScriptedModel.say("done")
  } }))
  await f.machine.run(10)
  assert.equal(inspected, true)
})

test("a routine's valid structured error field is data, not a runtime failure envelope", async () => {
  const text = historySource().replace("parameters: {type: object}\n---", "parameters: {type: object}\nreturns: {type: object, required: [error], properties: {error: {type: string}}}\n---")
  const f = await fixture(text, name => ({ generate: async () => ScriptedModel.say(name === "inspect" ? '{"error":"measured error"}' : "done") }))
  await f.machine.run(5)
  assert.deepEqual(decodeContent(f.memory.get(standingReturn(f.memory, f.machine.head)!.value)!), [{ kind: "text", text: '{"error":"measured error"}' }])
})

test("argument templates and escaped call fields remain data", async () => {
  const text = historySource().replace(/    args:[\s\S]*?\n---/, "    args:\n      history: history(head)\n      returned: json($($head.edges[json($head.data()).content]).data())[0].text\n      read: {$literal: {call: head}}\n---")
  let inspected = false
  const f = await fixture(text, name => ({ generate: async context => {
    if (name === "inspect") {
      const args = JSON.parse(context.argument!.text)
      assert.ok(Array.isArray(args.history))
      assert.equal(args.returned, "done")
      assert.deepEqual(args.read, { call: "head" })
      inspected = true
    }
    return ScriptedModel.say("done")
  } }))
  await f.machine.run(5)
  assert.equal(inspected, true)
})

test("address expressions distinguish references, dereferences and own-field selection without evaluating returned data", () => {
  const values: Readonly<Record<string, Block>> = {
    first: new Block(encodeJson({ next: "second", items: [{ text: "answer" }], "a/b": { "~": 7 }, instruction: "$head" }), []),
    second: new Block(encodeJson({ text: "previous" }), []),
  }
  const reader = {
    register: () => "first",
    read: (address: Json) => { assert.equal(typeof address, "string"); return values[address as string]! },
    history: () => [],
    calls: () => ({ items: [], omitted: 0 }),
    inputs: () => ({ items: [], omitted: 0 }),
    call: () => { throw new Error("a data read cannot invoke a callable") },
  }
  const evaluate = (expression: string): Json => {
    const declaration = continuationDefinition({ return: { $expr: expression } })
    assert.ok("return" in declaration)
    return continuationJson(continuationValue(declaration.return, reader))
  }
  for (const name of ["head", "base", "sessid", "frame", "context", "argument"]) {
    assert.equal(evaluate(name), "first")
    assert.deepEqual(evaluate("$" + name), { data: Array.from(values.first!.data()), edges: [] })
  }
  assert.equal(evaluate('json($head.data()).items[0].text'), "answer")
  assert.equal(evaluate('json($head.data())["a/b"]["~"]'), 7)
  assert.equal(evaluate('json($(json($head.data()).next).data()).text'), "previous")
  assert.equal(evaluate('json($("second").data()).text'), "previous")
  assert.equal(evaluate('json($head.data()).instruction'), "$head", "data is never evaluated a second time")
  for (const expression of ["$head.items", "$head.contentAddress", "$head.toString", "json($head.data()).items.length", "json($head.data()).items[1]", "json($head.data()).items[0].constructor"]) assert.throws(() => evaluate(expression), /unavailable/)
  for (const expression of ["value", "result", "output", "read(head)", "json($head.data()).items[01]", "json($head.data()).items[-1]", "head + 1", "$".repeat(70) + "head", "head." + "x".repeat(8200)]) assert.throws(() => evaluate(expression))
})

test("source access reaches the physical Block: quotes, raw data, edges and computed addresses survive linking", async () => {
  const text = historySource().replace(/    args:[\s\S]*?\n---/, `    args:
      at: head
      quoted: "head"
      quotedRead: '$head'
      folded: >-
        $head.data()
      anchor: &literal "head"
      alias: *literal
      block: $head
      data: $head.data()
      bytes: $head.bytes()
      size: $head.dataSize
      event: json($head.data())
      predecessor: $head.edges[json($head.data()).predecessor]
      previous: json($($head.edges[json($head.data()).predecessor]).data())
      base: base
      baseBlock: $base
      origin: json($sessid.data())
      argument: json($argument.data())
      originalArgument: json($($sessid.edges[json($sessid.data()).argument]).data())
      contentBlock: $($head.edges[json($head.data()).content])
      content: json($($head.edges[json($head.data()).content]).data())[0].text
---
`)
  let received: string | undefined
  const f = await fixture(text, name => ({ generate: async context => {
    if (name === "inspect") received = context.argument!.text
    return ScriptedModel.say("answer")
  } }))
  await f.machine.run(5)
  assert.ok(received !== undefined)
  const args = JSON.parse(received)
  assert.equal(args.quoted, "head")
  assert.equal(args.quotedRead, "$head")
  assert.equal(args.folded, "$head.data()")
  assert.equal(args.alias, "head")
  const address = parseReference(args.at, "snapshot")
  const block = f.memory.get(address)!
  assert.deepEqual(args.block, { data: Array.from(block.data()), edges: block.edges.map(reference) })
  assert.deepEqual(args.data, Array.from(block.data()))
  assert.deepEqual(args.bytes, Array.from(block.bytes()))
  assert.equal(args.size, block.dataSize)
  assert.deepEqual(args.event, JSON.parse(new TextDecoder().decode(block.data())))
  assert.equal(args.event.event, "output")
  assert.equal(args.event.contentAddress, undefined)
  assert.deepEqual(args.event.items, [{ content: 0 }])
  assert.equal(args.content, "answer")
  const event = readEvent(f.memory, address)
  assert.ok(event.kind === "output")
  assert.equal(args.predecessor, reference(event.predecessor))
  const previous = f.memory.get(event.predecessor)!
  assert.deepEqual(args.previous, JSON.parse(new TextDecoder().decode(previous.data())))
  const contentBlock = new Block(Uint8Array.from(args.contentBlock.data), args.contentBlock.edges.map((value: string) => parseReference(value, "edge")))
  assert.ok(contentBlock.address.equals(event.contentAddress!))
  assert.deepEqual(args.argument, {})
  assert.deepEqual(args.originalArgument, args.argument)
  assert.equal(args.origin.event, "origin")
  assert.deepEqual(args.baseBlock.data, Array.from(f.memory.get(parseReference(args.base, "base"))!.data()))
  for (const bad of ["value", "$value", "$head.missing(", "\${head}"]) assert.throws(() => parseSourceBlock(text.replace("at: head", "at: " + bad), "invalid.md"))
  assert.throws(() => parseSourceBlock(text.replace("at: head", "at: {$expr: head}"), "invalid.md"), /compiled expression/)
})

test("an absent register and a non-address dereference fail instead of inventing a value", async () => {
  for (const [expression, reason] of [["$frame", /register is unavailable/], ["$($head.edges)", /requires an address/]] as const) {
    const f = await fixture(historySource(expression), () => ({ generate: async () => ScriptedModel.say("answer") }))
    await assert.rejects(f.machine.run(5), reason)
  }
})
