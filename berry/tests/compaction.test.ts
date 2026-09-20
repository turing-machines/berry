import { systemOf } from "../scripts/eval-value.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { compact as decideCompaction, viewAt, SummaryCompaction, pressure } from "../processor/compaction.ts"
import { Machine } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { VolatileStorage } from "../adapters/storage/volatile-storage.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { contextBytes } from "../processor/context-size.ts"
import { appendValue } from "../processor/invocation.ts"
import { isObservation } from "../processor/compile.ts"
import type { Context, Generation, Model } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { invocationAt, appendContent, eventReader, readEvent } from "../processor/record.ts"
import { reference, resolveReference } from "../processor/references.ts"
import { decodeJson, type Json } from "../utils/json.ts"


/** the gauge speaks: the window carries the sample as words; the sample itself stands at the observation address. */
const sampleOf = (memory: Memory, context: Context): Json => {
  const text = (context.messages.find(isObservation)?.content ?? []).map((part) => part.kind === "text" ? part.text : "").join("\n")
  const token = /\*\*This observation's data\.\*\* (sha256:[0-9a-f]+)/.exec(text)?.[1]
  assert.ok(token !== undefined)
  const address = resolveReference(context.addresses, token)
  assert.ok(address !== undefined)
  const block = memory.get(address)
  assert.ok(block !== undefined)
  return decodeJson(block.data())
}

const options = { resultBytes: 4096 }
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object", additionalProperties: false, properties: {} } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const defer = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}
const text = (context: Context) => context.messages.filter(message => !isObservation(message)).flatMap(message => message.content.map(part => part.kind === "text" ? part.text : "")).join("\n")
/** Words that keep the turn open ride with a call, as a model's ongoing turn does: the cut words makes a limited
 * generation without a call a rejection, never an output. */
const ongoing = (words: string): Generation => ({ items: [{ kind: "text", text: words }, { kind: "call", tool: "store", arguments: { value: words.slice(0, 64) } }], finishReason: "tool" })

test("restoring a recorded generation after maintenance preserves its admission and completion", async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const processor = new Processor(memory, options)
  const origin = processor.origin(root, appendValue(memory, {}))
  const requested = processor.invoke(origin, compact, appendValue(memory, {}))
  const child = processor.execution(requested).children[0]!
  const answer = processor.step(processor.state(requested), ScriptedModel.say("Already answered."))
  const summary = processor.step(processor.state(child.head), ScriptedModel.say("Retained summary."))
  const joined = processor.join(processor.select(answer, summary), summary)
  assert.equal(processor.status(joined), "ready", "result semantics are stable, independently of scheduling policy")
  const sampled = processor.observation(joined, appendValue(memory, { utc: "2026-09-14T08:00:00Z" }))
  const recorded = processor.step(processor.state(sampled), ScriptedModel.say("A previously admitted follow-up."))
  const replay = volatileMemory()
  const head = importBundle(replay, exportBundle(memory, recorded))
  const fresh = new Processor(replay, options)
  assert.equal(fresh.status(head), "terminal")
  assert.match(text(fresh.compile(head)), /previously admitted follow-up/)

  const heads = new VolatileHead()
  heads.compareExchange(undefined, joined)
  const runtime = new Machine({ memory, heads, ...options, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async () => { throw new Error("maintenance must not admit a new generation") } }) })
  await runtime.start()
  assert.equal((await runtime.run(2)).steps, 0)
  assert.equal(runtime.status, "terminal")
  const event = readEvent(memory, runtime.head)
  assert.equal(event.kind, "return")
  if (event.kind === "return") assert.ok(event.value.equals(appendContent(memory, [{ kind: "text", text: "Already answered." }])))
})

test("manual compaction inherits a frozen window, runs in parallel and returns through the ordinary result path", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [compact, worker])
  const summary = defer<Generation>()
  const workerResult = defer<Generation>()
  const parentResult = defer<Generation>()
  const parentEntered = defer<void>()
  const summaryEntered = defer<void>()
  let summaryContext: Context | undefined
  const parents: Context[] = []
  const model: Model = { generate: async context => {
    assert.doesNotThrow(() => responsesInput(context))
    if (systemOf(context) === "compact") { summaryContext = context; summaryEntered.resolve(); return summary.promise }
    if (systemOf(context) === "worker") return workerResult.promise
    parents.push(context)
    if (parents.length === 1) return ScriptedModel.bundle({ tool: "compact", args: {} }, { tool: "worker", args: {} })
    if (parents.length === 2) { parentEntered.resolve(); return parentResult.promise }
    return ScriptedModel.say("done")
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, { task: "preserve evidence" }))
  const origin = machine.head
  await machine.input([{ kind: "text", text: "OLD SOURCE " + "prior ".repeat(2000) }])
  const run = machine.run(12)
  await Promise.all([parentEntered.promise, summaryEntered.promise])
  assert.ok(summaryContext, "parent has a generation while the compactor is pending")
  assert.match(text(summaryContext), /OLD SOURCE/)
  assert.match(text(summaryContext), /preserve evidence/)
  assert.deepEqual(summaryContext.tools.map(tool => tool.name), ["load", "store", "history", "diff", "referrers", "call"])
  const sourceText = text(summaryContext)
  await machine.input([{ kind: "text", text: "NEW OPERATOR CORRECTION" }])
  workerResult.resolve(ScriptedModel.say("NEW WORKER RESULT"))
  summary.resolve(ScriptedModel.say("SUMMARY OF OLD SOURCE"))
  await setImmediate()
  await setImmediate()
  assert.ok(machine.registers.base.equals(origin), "delivery during generation must not move base")
  assert.equal(text(summaryContext), sourceText, "the compactor's source never follows the parent head")
  parentResult.resolve(ongoing("NEW PARENT WORK"))
  await run
  const resumed = text(parents[2]!)
  assert.doesNotMatch(resumed, /prior prior/)
  assert.ok(resumed.indexOf("NEW PARENT WORK") < resumed.indexOf("NEW OPERATOR CORRECTION"))
  assert.ok(resumed.indexOf("NEW OPERATOR CORRECTION") < resumed.indexOf("SUMMARY OF OLD SOURCE"))
  assert.match(resumed, /NEW WORKER RESULT/)
  const events = machine.trace().events
  assert.equal(events.filter(({ event }) => event.kind === "origin").length, 1)
  const frame = events.find(({ event }) => event.kind === "frame" && invocationAt(memory, event.request, event.slot).tool.equals(compact))!.event
  assert.ok(frame.kind === "frame")
  const argument = invocationAt(memory, frame.request, frame.slot).argument
  assert.deepEqual(decodeJson(memory.get(argument)!.data()), {}, "no copied messages or source archive in the argument")
  assert.equal(memory.get(argument)!.edges.length, 0)
  assert.ok(machine.registers.base.equals(frame.request), "the full launch batch and all later events stay in the window")
  const results = events.filter(({ event }) => event.kind === "result" && event.request.equals(frame.request) && event.slot === frame.slot)
  assert.equal(results.length, 1)
  const result = results[0]!.event
  assert.ok(result.kind === "result")
  assert.ok(parents[2]!.messages.some(message => "address" in message && message.address === reference(result.value)))
  const restored = volatileMemory()
  const head = importBundle(restored, machine.export())
  assert.deepEqual(new Processor(restored, options).compile(head), machine.compile())
})

test("automatic compaction uses the loaded seed descriptor and records machine authorship", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  // The compaction programs are the machine's own, compiled by their names as roots of their own, never from the chat.
  const source = readSource(new URL("../seed", import.meta.url).pathname)
  const compact = importBundle(memory, compileSeed(source, "compact-summary", seedOffer(source)))
  assert.deepEqual(readContextDescriptor(memory, compact).parameters, { type: "object", additionalProperties: false, properties: {} })
  const root = descriptor(memory, "root", [compact])
  let summaries = 0
  const parents: Context[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    assert.doesNotThrow(() => responsesInput(context))
    if (systemOf(context) !== "root") {
      summaries += 1
      assert.match(context.system, /Summarize the inherited conversation/)
      assert.match(text(context), /KEEP THIS CONSTRAINT/)
      assert.match(text(context), /old old old/)
      return ScriptedModel.say("Keep this constraint and continue.")
    }
    parents.push(context)
    return ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "KEEP THIS CONSTRAINT " + "old ".repeat(20_000) }])
  await machine.run(12)
  assert.equal(summaries, 1)
  assert.match(text(machine.compile()), /Keep this constraint and continue/)
  assert.doesNotMatch(text(machine.compile()), /old old old/)
  assert.ok(parents.every(context => context.messages.every(message => message.role !== "assistant" || (message.calls ?? []).every(call => call.tool !== "compact"))), "a machine call is never fabricated as model speech")
  const launches = machine.trace().events.filter(({ event }) => event.kind === "output" && event.source === "machine")
  assert.equal(launches.length, 1)
  assert.equal(machine.status, "terminal")
  assert.equal(parents.length, 1, "a late maintenance result cannot generate a second answer after return")
})

test("a failed compactor keeps base and does not trigger automatic retries", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  let summaries = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") { summaries += 1; throw new Error("summary unavailable") }
    return ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const origin = machine.head
  await machine.input([{ kind: "text", text: "old ".repeat(20_000) }])
  await machine.run(12)
  assert.equal(summaries, 1)
  assert.ok(machine.registers.base.equals(origin))
  assert.match(text(machine.compile()), /summary unavailable/)
  assert.match(text(machine.compile()), /old old old/)
})

test("restart resumes the existing inherited frame and never repeats a completed load", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const artifact = appendValue(memory, { evidence: "exact" })
  const cancellation = new AbortController()
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") {
      if (!context.messages.some(message => message.role === "tool")) return ScriptedModel.call("load", { from: reference(artifact) })
      cancellation.abort(new Error("restart"))
      throw cancellation.signal.reason
    }
    if (!context.messages.some(message => message.role === "assistant")) return ScriptedModel.call("compact", {})
    return ScriptedModel.say("waiting")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "source ".repeat(2000) }, { kind: "data", address: artifact, mediaType: "application/json" }])
  await assert.rejects(machine.run(12, cancellation.signal), /restart/)
  const replay = volatileMemory()
  const head = importBundle(replay, machine.export())
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  let summaries = 0
  const restored = new Machine({ memory: replay, heads, ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") {
      summaries += 1
      assert.equal(context.messages.filter(message => message.role === "tool").length, 1)
      return ScriptedModel.say(`Evidence is ${reference(artifact)}`)
    }
    return ScriptedModel.say("done")
  } }) })
  await restored.start()
  await restored.run(12)
  assert.equal(summaries, 1)
  assert.equal(restored.trace().events.filter(({ event }) => event.kind === "frame").length, 1)
  assert.match(text(restored.compile()), /Evidence is/)
  assert.ok(restored.compile().addresses.includes(artifact.toString()))
})

test("delivered summary is adopted after restart without reexecuting its frame", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const origin = processor.origin(root, appendValue(memory, {}))
  const input = processor.input(origin, [{ kind: "text", text: "source ".repeat(2000) }])
  let head = processor.invoke(input, compact, appendValue(memory, {}))
  const child = processor.state(head).children[0]!
  const inherited = processor.setBase(child.head, origin)
  head = processor.select(head, inherited)
  const returned = processor.step(processor.state(inherited), ScriptedModel.say("Prepared note"))
  head = processor.join(processor.select(head, returned), returned)
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const machine = new Machine({ memory, heads, ...options, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    assert.equal(systemOf(context), "root")
    assert.match(text(context), /Prepared note/)
    assert.doesNotMatch(text(context), /source source/)
    return ScriptedModel.say("done")
  } }) })
  await machine.start()
  assert.equal((await machine.run(3)).steps, 1)
  assert.ok(machine.registers.base.equals(child.request))
})

test("context admission counts binary and continuation bytes and refuses an irreducible request", async () => {
  const bare = { system: "system", tools: [], messages: [{ role: "assistant" as const, content: [], continuation: { address: "a", mediaType: "application/octet-stream", data: new Uint8Array(1) } }] }
  const large = { ...bare, messages: [{ ...bare.messages[0]!, continuation: { ...bare.messages[0]!.continuation, data: new Uint8Array(10_001) } }] }
  assert.equal(contextBytes(large) - contextBytes(bare), 10_000)
  const memory = volatileMemory()
  let calls = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 30_000, contextBytes: 10_000, model: () => ({ generate: async () => { calls += 1; return ScriptedModel.say("never") } }) })
  await machine.start(exportBundle(memory, descriptor(memory, "root")), appendValue(memory, { large: "x".repeat(20_000) }))
  await assert.rejects(machine.run(2), /needs a window of/)
  assert.equal(calls, 0)
})

test("the hard bound parks only the parent, retaining arrivals without consuming extra model steps", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const summary = defer<Generation>()
  const parked = defer<void>()
  const parents: Context[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], observe: event => {
    if (event.kind === "machine.wait") parked.resolve()
  }, model: () => ({ generate: async context => {
    assert.ok(contextBytes(context) <= 100_000)
    if (systemOf(context) === "compact") return summary.promise
    parents.push(context)
    return parents.length === 1 ? ongoing("NEW TAIL " + "tail ".repeat(5000)) : ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "old ".repeat(20_000) }])
  const run = machine.run(12)
  await parked.promise
  assert.equal(parents.length, 1)
  await machine.input([{ kind: "text", text: "ARRIVAL WHILE PARKED" }])
  summary.resolve(ScriptedModel.say("Earlier history summarized."))
  const result = await run
  assert.equal(result.steps, 3, "one compactor and two parent generations, with no waiting-step charge")
  assert.match(text(parents[1]!), /NEW TAIL/)
  assert.match(text(parents[1]!), /ARRIVAL WHILE PARKED/)
  assert.match(text(parents[1]!), /Earlier history summarized/)
})

test("a nonreducing manual summary stays an ordinary result without moving base", async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  let calls = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") return ScriptedModel.say("large note ".repeat(3000))
    if (++calls === 1) return ScriptedModel.call("compact", {})
    return ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const origin = machine.head
  await machine.input([{ kind: "text", text: "Short original history." }])
  await machine.run(12)
  assert.ok(machine.registers.base.equals(origin))
  assert.match(text(machine.compile()), /Short original history/)
  assert.match(text(machine.compile()), /large note large note/)
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "frame").length, 1)
})

test("successive compactions move base forward and retain original blocks in the exported graph", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  let summaries = 0
  let rounds = 0
  const accepted: string[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], observe: event => {
    if (event.kind === "machine.compaction") accepted.push(event.base)
  }, model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") { summaries += 1; return ScriptedModel.say(`NOTE ${summaries}`) }
    if (accepted.length > rounds && rounds < 2) { rounds += 1; return ongoing(`ROUND ${rounds} ` + "new ".repeat(20_000)) }
    return accepted.length < 3 ? ongoing("Continuing current work.") : ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const original = (await machine.input([{ kind: "text", text: "ORIGINAL " + "old ".repeat(20_000) }]))
  await machine.run(24)
  assert.equal(summaries, 3)
  assert.equal(new Set(accepted).size, 3)
  assert.equal(machine.registers.base.toString(), accepted[2])
  assert.match(text(machine.compile()), /NOTE 3/)
  assert.doesNotMatch(text(machine.compile()), /old old old|new new new/)
  const replay = volatileMemory()
  const head = importBundle(replay, machine.export())
  assert.deepEqual(replay.get(original)!.data(), memory.get(original)!.data())
  assert.deepEqual(new Processor(replay, options).compile(head), machine.compile())
})

test("parallel manual compactions keep both results but a late result cannot move an already advanced base", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const gates = [defer<Generation>(), defer<Generation>()]
  const opened = defer<void>()
  const accepted = defer<void>()
  let children = 0
  let moves = 0
  let parents = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], observe: event => {
    if (event.kind === "machine.compaction") { moves += 1; accepted.resolve() }
  }, model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") {
      const gate = gates[children++]!
      if (children === 2) opened.resolve()
      return gate.promise
    }
    if (++parents === 1) return ScriptedModel.bundle({ tool: "compact", args: {} }, { tool: "compact", args: {} })
    return ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "source ".repeat(2000) }])
  const run = machine.run(12)
  await opened.promise
  gates[1]!.resolve(ScriptedModel.say("SECOND SLOT NOTE"))
  await accepted.promise
  const base = machine.registers.base
  gates[0]!.resolve(ScriptedModel.say("FIRST SLOT NOTE"))
  await run
  assert.equal(children, 2)
  assert.equal(moves, 1)
  assert.ok(machine.registers.base.equals(base))
  assert.match(text(machine.compile()), /SECOND SLOT NOTE/)
  assert.match(text(machine.compile()), /FIRST SLOT NOTE/)
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "result").length, 2)
})

test("inherited windows preserve automatic launch descriptions and exclude only sampled observations", async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  let summaries = 0
  let accepted = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 36_000, compactors: () => [new SummaryCompaction(compact)],
    observe: event => { if (event.kind === "machine.compaction") accepted += 1 },
    model: () => ({ generate: async context => {
      if (systemOf(context) === "compact") {
        summaries += 1
        assert.equal(context.messages.filter(isObservation).length, 1, "only this frame's current sample is projected")
        if (summaries === 2) {
          const source = context.messages.filter(message => !isObservation(message))
          // The caller's window is quoted as data: the launch description and its receipt stand inside the one inherited message, under their roles.
          assert.ok(source.some(message => message.content.some(part => part.kind === "text" && part.text.includes("Machine initiated these invocations:"))))
          assert.ok(source.some(message => message.content.some(part => part.kind === "text" && /--- message \d+, machine, the result of call /.test(part.text))), "the associated receipt/result stays with its launch, quoted under its role")
          assert.ok(!source.some(message => message.role === "assistant" || message.role === "tool"), "none of the caller's turns is this frame's own")
        }
        return ScriptedModel.say(`Summary ${summaries}`)
      }
      return accepted === 0 ? ongoing("Continuing current work.") : accepted === 1 ? ongoing("new ".repeat(5000)) : ScriptedModel.say("done")
    } }),
  })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "old ".repeat(5000) }])
  await machine.run(12)
  assert.equal(summaries, 2)
  assert.equal(accepted, 2)
})

test("an inherited frame has a bounded source reserve for its own load and continuation", async () => {
  for (const continuationBytes of [14_000, 80_000]) {
    const memory = volatileMemory()
    const compact = descriptor(memory, "compact")
    const root = descriptor(memory, "root", [compact])
    const artifact = appendValue(memory, "payload ".repeat(800))
    let accepted = 0
    let read = false
    const failures: string[] = []
    const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 40_000, compactors: () => [new SummaryCompaction(compact)],
      observe: event => {
        if (event.kind === "machine.compaction") accepted += 1
        if (event.kind === "machine.invocation.failure") failures.push(event.reason)
      },
      model: () => ({ generate: async context => {
        if (systemOf(context) !== "compact") return ScriptedModel.say("done")
        if (!read) {
          read = true
          return { ...ScriptedModel.call("load", { from: reference(artifact) }), continuation: { mediaType: "application/octet-stream", data: new Uint8Array(continuationBytes) } }
        }
        assert.ok(contextBytes(context) > 40_000 && contextBytes(context) <= 80_000)
        assert.equal((sampleOf(memory, context) as { context: { limitBytes: number } }).context.limitBytes, 80_000)
        return ScriptedModel.say(`Retained evidence ${reference(artifact)}`)
      } }),
    })
    await machine.start(exportBundle(memory, root), appendValue(memory, { artifact: reference(artifact) }))
    const origin = machine.head
    // Leave room for the declared tool schemas; the child's load and continuation cross the ordinary bound.
    await machine.input([{ kind: "text", text: "old ".repeat(6000) }])
    await machine.run(12)
    assert.equal(accepted, continuationBytes === 14_000 ? 1 : 0)
    assert.equal(machine.registers.base.equals(origin), continuationBytes === 80_000)
    assert.equal(failures.length, continuationBytes === 80_000 ? 1 : 0)
    if (failures.length > 0) assert.match(failures[0]!, /over its limit of 80000/)
  }
})

test("a restored result from a closed frame cannot stand in for a summary of inherited history", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const origin = processor.origin(root, appendValue(memory, {}))
  let head = processor.input(origin, [{ kind: "text", text: "SOURCE NOT READ " + "old ".repeat(2000) }])
  head = processor.invoke(head, compact, appendValue(memory, {}))
  const child = processor.state(head).children[0]!
  const returned = processor.step(processor.state(child.head), ScriptedModel.say("Note without inherited history"))
  head = processor.join(processor.select(head, returned), returned)
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const machine = new Machine({ memory, heads, ...options, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    assert.equal(systemOf(context), "root")
    assert.match(text(context), /SOURCE NOT READ/)
    return ScriptedModel.say("done")
  } }) })
  await machine.start()
  await machine.run(3)
  assert.ok(machine.registers.base.equals(origin))
})

test("the window is the model's: compaction starts at the pressure of the provider's own token count over the catalog's context length, and the record carries the count", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  let summaries = 0
  let parentGenerations = 0
  const parents: Context[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 10_000_000, contextTokens: () => 1000, contextPressure: 0.75, compactors: () => [new SummaryCompaction(compact)], model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") { summaries += 1; return ScriptedModel.say("note") }
    parents.push(context)
    parentGenerations += 1
    return parentGenerations === 1 ? { ...ongoing("work"), usage: { input: 800, output: 20 } } : ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "start" }])
  await machine.run(8)
  assert.equal(summaries, 1, "a fill of 0.82 over a pressure of 0.75 starts the compactor although the projection is a few hundred bytes")
  const observed = sampleOf(memory, parents[1]!) as { context: { contextTokens: number; inputTokens: number; outputTokens: number; fill: number } }
  assert.deepEqual([observed.context.contextTokens, observed.context.inputTokens, observed.context.outputTokens, observed.context.fill], [1000, 800, 20, 0.82], "the observation states the window's fill as the model measured it")
  const carried = machine.trace().events.find(({ event }) => event.kind === "output" && event.usage !== undefined)
  assert.ok(carried !== undefined && carried.event.kind === "output")
  assert.deepEqual(carried.event.usage, { input: 800, output: 20 }, "the provider's count rides the output event in the record")
  assert.equal(machine.status, "terminal")
})

test("one more at the wall: a failed compactor is not retried below the bound, and is retried at the bound after the frame's own work", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  let summaries = 0
  let parentGenerations = 0
  let adopted = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 34_000, compactors: () => [new SummaryCompaction(compact)], observe: event => { if (event.kind === "machine.compaction") adopted += 1 }, model: () => ({ generate: async context => {
    if (systemOf(context) === "compact") { summaries += 1; if (summaries === 1) throw new Error("summary unavailable"); return ScriptedModel.say("note") }
    parentGenerations += 1
    if (parentGenerations === 1) return ScriptedModel.call("store", { value: 1 })
    if (parentGenerations === 2) return ongoing("new ".repeat(6000))
    return ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "old ".repeat(5000) }])
  await machine.run(12)
  assert.equal(summaries, 2, "one attempt below the bound; at the bound, one more after the frame invoked something other than the compactor")
  assert.equal(adopted, 1, "the second summary moved the base")
  assert.equal(machine.status, "terminal")
})

test("the return cycle: the last admitted generation of a frame carries no tools, so a frame at its step limit ends with words", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [worker])
  const workerContexts: Context[] = []
  let rootGenerations = 0
  const failures: string[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, frameSteps: 2, observe: event => { if (event.kind === "machine.invocation.failure") failures.push(event.reason) }, model: () => ({ generate: async context => {
    if (systemOf(context) === "worker") {
      workerContexts.push(context)
      return context.toolChoice === "none" ? ScriptedModel.say("the note") : ScriptedModel.call("store", { value: 1 })
    }
    rootGenerations += 1
    return rootGenerations === 1 ? ScriptedModel.call("worker", {}) : ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "go" }])
  await machine.run(12)
  assert.equal(workerContexts.length, 2, "the worker generated twice: an act, then the return cycle")
  assert.ok(workerContexts[0]!.toolChoice === undefined && workerContexts[1]!.toolChoice === "none" && workerContexts[1]!.tools.length === workerContexts[0]!.tools.length, "the second admission, the frame's last, declares the same tools and accepts no call")
  assert.deepEqual(failures, [], "the frame returned instead of exceeding its steps")
  assert.match(text(machine.compile()), /the note/, "the worker's words reached the root")
  assert.equal(machine.status, "terminal")
})

test("the return stands: a frame that returned at its last admitted generation with a child still open is joined with that return when the child lands, never killed at its limit", { timeout: 10_000 }, async () => {
  const memory = volatileMemory()
  const leaf = descriptor(memory, "leaf")
  const worker = descriptor(memory, "worker", [leaf])
  const root = descriptor(memory, "root", [worker])
  const failures: string[] = []
  const workerReturned = defer<void>()
  let workerGenerations = 0
  let rootGenerations = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, frameSteps: 2, observe: event => {
    if (event.kind === "machine.invocation.failure") failures.push(event.reason)
  }, model: () => ({ generate: async context => {
    if (systemOf(context) === "leaf") { await workerReturned.promise; return ScriptedModel.say("leaf done") }
    if (systemOf(context) === "worker") {
      workerGenerations += 1
      if (context.toolChoice !== "none") return ScriptedModel.call("leaf", {})
      // The leaf lands only after the worker's return is appended: the return cycle's words with a child still open.
      void setImmediate().then(() => workerReturned.resolve())
      return ScriptedModel.say("the note")
    }
    rootGenerations += 1
    return rootGenerations === 1 ? ScriptedModel.call("worker", {}) : ScriptedModel.say("done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.input([{ kind: "text", text: "go" }])
  await machine.run(12)
  assert.equal(workerGenerations, 2, "the worker generated twice: the call, then the return cycle while the leaf was still open")
  assert.deepEqual(failures, [], "the frame was joined with its standing return, not killed at its limit")
  assert.match(text(machine.compile()), /"status":"completed"[^\n]*the note/, "the root received the worker's words as a completed result")
  assert.equal(machine.status, "terminal")
})

test("two walls, one pressure: the model's fill and the projection's bytes each press on their own", () => {
  const policy = { contextBytes: 4_000_000, contextTokens: 1000, contextPressure: 0.75 }
  assert.equal(pressure({ contextTokens: 1000, inputTokens: 100, outputTokens: 10, fill: 0.11 }, 3_500_000, policy), "bytes", "text bytes use the same configured pressure as tokens")
  assert.equal(pressure({}, 2_500_000, policy), undefined, "loading useful tools below pressure does not immediately discard them")
  assert.equal(pressure({ contextTokens: 1000, inputTokens: 800, outputTokens: 20, fill: 0.82 }, 1_000, policy), "tokens", "a full window presses by tokens whatever its bytes")
  assert.equal(pressure({ contextTokens: 1000, inputTokens: 100, outputTokens: 10, fill: 0.11 }, 1_000, policy), undefined)
  assert.equal(pressure({}, 3_500_000, policy), "bytes", "without a count the bytes decide")
  assert.equal(pressure({}, 1_000, policy), undefined)
})

test("the compactor is admitted under the clock: it starts only while the remaining wall clock covers the return's reserve and one more generation", { timeout: 10_000 }, async () => {
  // The clock moves only inside the first generation, by exactly one second, so every later reading stands at that
  // second and the arithmetic is the machine's own: reserve 15 s plus the 1 s pace, one more generation on top.
  const attempt = async (deadlineAt: number): Promise<Readonly<{ launches: number; secondGeneration: Context | undefined; observations: Json[] }>> => {
    const memory = volatileMemory()
    const source = readSource(new URL("../seed", import.meta.url).pathname)
    const compact = importBundle(memory, compileSeed(source, "compact-summary", seedOffer(source)))
    const root = descriptor(memory, "root", [compact])
    let now = 0
    let generations = 0
    let secondGeneration: Context | undefined
    const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 100_000, compactors: () => [new SummaryCompaction(compact)], clock: () => now, deadlineAt, returnReserveMs: 15_000, model: () => ({ generate: async context => {
      if (systemOf(context) !== "root") return ScriptedModel.say("the summary")
      generations += 1
      if (generations === 1) { now = 1_000; return { items: [{ kind: "text", text: "old ".repeat(20_000) }, { kind: "call", tool: "store", arguments: { value: "work" } }], finishReason: "tool" } }
      secondGeneration = context
      return ScriptedModel.say("done")
    } }) })
    await machine.start(exportBundle(memory, root), appendValue(memory, {}))
    await machine.run(12)
    assert.equal(machine.status, "terminal")
    const observations = machine.trace().events.filter(({ event }) => event.kind === "observation").map(({ event }) => event.kind === "observation" ? decodeJson(memory.get(event.value)!.data()) : null)
    return { launches: machine.trace().events.filter(({ event }) => event.kind === "output" && event.source === "machine").length, secondGeneration, observations }
  }
  // 17 s remain against a 16 s reserve: a generation with tools is admitted, but a compactor would need 17 s and more.
  const uncovered = await attempt(18_000)
  const second = uncovered.observations[1] as { run: { wallClock: { remainingMilliseconds: number; reserveMilliseconds: number } }; computation: { lastGeneration?: boolean } }
  assert.deepEqual(second.run.wallClock, { remainingMilliseconds: 17_000, reserveMilliseconds: 16_000 }, "the premise: above the reserve, within the reserve plus one generation")
  assert.equal(second.computation.lastGeneration, undefined, "the frame's own generation still stands with tools")
  assert.ok(uncovered.secondGeneration !== undefined && uncovered.secondGeneration.tools.length > 0)
  assert.equal(uncovered.launches, 0, "no compactor starts when its summary could not land before the deadline")
  // One second more and the clock covers it: the same pressure starts the compactor.
  const covered = await attempt(19_000)
  assert.equal(covered.launches, 1)
})

test("the compaction decision shares the admission's reader instead of walking the line again", () => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), event => { if (event.kind === "memory.get") reads += 1 })
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const processor = new Processor(memory, options)
  let head = processor.origin(root, appendValue(memory, {}))
  for (let n = 0; n < 40; n++) head = processor.input(head, [{ kind: "text", text: `turn ${n} ${"x".repeat(2000)}` }])
  const policy = { contextBytes: 1 << 20, contextPressure: 0.8 }
  const read = eventReader(memory)
  const state = processor.state(head, read)
  assert.ok(state.status === "ready")
  reads = 0
  assert.equal(decideCompaction(viewAt(memory, processor, state, policy, { atWall: false, covered: true }, read), [new SummaryCompaction(compact)]).kind, "none")
  assert.equal(reads, 0, `the compaction decision reread ${reads} Blocks after the admission walk`)
  reads = 0
  assert.equal(decideCompaction(viewAt(memory, processor, state, policy, { atWall: false, covered: true }), [new SummaryCompaction(compact)]).kind, "none")
  assert.ok(reads > 40, "a fresh reader reverifies the line through Memory")
})
