import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Json } from "../utils/json.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { sessionHeard, stopSources } from "../processor/session-view.ts"
import { appendEvent } from "../processor/record.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { compileSeed } from "../composition/seed.ts"
import { Machine } from "../machine.ts"
import type { Context } from "../model.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"

/** A task line whose receipts the test lands by hand, as the tools spell them. */
const line = (tools: readonly string[]) => {
  const memory = volatileMemory()
  const stub = (name: string): Tool => ({ definition: { name, description: name, parameters: { type: "object", properties: { url: { type: "string" }, query: { type: "string" } } } }, execute: () => Promise.reject(new Error("the test lands the receipts")) })
  const offered = tools.map(stub)
  const processor = new Processor(memory, { resultBytes: 4096, tools: offered })
  const system = memory.append(new TextEncoder().encode("task"), [])
  const edges = edgeSet([system, ...offered.map(tool => toolDefinitionAddress(memory, tool.definition))])
  const program = memory.append(contextDescriptorData({ name: "task", description: "task", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
  let head: Address = processor.input(processor.origin(program, appendValue(memory, { request: "Find kebab places in Madrid" })), [{ kind: "text", text: "go" }])
  return {
    memory,
    get head() { return head },
    call(tool: string, args: Readonly<Record<string, Json>>, receipt: Json) {
      head = processor.step(processor.state(head), { items: [{ kind: "call", tool, arguments: args }], finishReason: "tool" })
      const pending = processor.state(head).tools[0]!
      head = processor.result(head, pending.request, pending.slot, appendValue(memory, receipt))
    },
    hear(words: string) { head = processor.input(head, [{ kind: "text", text: words }]) },
    /** Machine input the line carries between: no words heard, only events to walk past. */
    carry(count: number) { for (let n = 0; n < count; n++) head = appendEvent(memory, { kind: "input", predecessor: head, content: [{ kind: "text", text: `status ${n}` }], source: "machine", origin: { via: "host:status" } }) },
    /** A stop as a declared check holds it: the words stand as an output, not yet a return. */
    stop(words: string) { head = appendEvent(memory, { kind: "output", predecessor: head, items: [{ kind: "text", text: words }] }) },
  }
}

test("a web link the stop's words name that no read of the task opened stands as an unopened fact; a search result is no opening", () => {
  // Stan staging trace 2026-09-23: 38 searches, no fetch, and ratings cited from pages never opened.
  const task = line(["web_search", "web_fetch", "browser_navigate"])
  task.call("web_search", { query: "kebab Madrid" }, { results: [{ url: "https://www.tripadvisor.com/Vira_Vira" }, { url: "https://example.org/spitiko" }] })
  task.call("web_fetch", { url: "https://www.traveler.es/articulos/los-mejores-kebabs-de-madrid/" }, "Los mejores kebabs de Madrid")
  task.call("web_fetch", { url: "https://example.com/redirect" }, { status: 200, mediaType: "text/html", url: "https://example.com/landed" })
  task.call("web_fetch", { url: "https://blocked.example/page" }, { status: 403, mediaType: "text/html", outcome: "challenged", challenge: "bot check" })
  task.call("browser_navigate", { url: "https://maps.example/start" }, "### Page\n- Page URL: https://maps.example/after-click\n- Page Title: Map")
  task.stop([
    "Vira Vira rates 4.7 ([TripAdvisor](https://www.tripadvisor.com/Vira_Vira#reviews)), Traveler lists it too ([Traveler](http://traveler.es/articulos/los-mejores-kebabs-de-madrid)).",
    "Spitiko: https://example.org/spitiko. Redirected: https://example.com/landed. Blocked: [page](https://blocked.example/page). Map: https://maps.example/after-click and [start](https://maps.example/start?x=1).",
  ].join("\n"))
  const facts = stopSources(task.memory, task.head)
  assert.deepEqual(facts.map(fact => fact.subject), ["https://www.tripadvisor.com/Vira_Vira#reviews", "https://blocked.example/page", "https://example.org/spitiko"],
    "opened by fetch (scheme, www, trailing slash aside), by redirect and by the browser's own page stand grounded; searched and challenged ones do not")
  assert.ok(facts.every(fact => fact.tool === "cite" && fact.outcome === "unopened"))
})

test("unopened links beyond the named few are counted, and a stop with no web link has none", () => {
  const task = line(["web_search"])
  task.stop(Array.from({ length: 11 }, (_, n) => `https://example.com/source-${n}`).join(" "))
  const facts = stopSources(task.memory, task.head)
  assert.equal(facts.length, 9)
  assert.equal(facts.at(-1)!.subject, "3 more unopened links")
  const quiet = line(["web_search"])
  quiet.stop("Done: [the page](madrid-kebabs/index.html)")
  assert.deepEqual(stopSources(quiet.memory, quiet.head), [])
})

test("what a session heard is read back to its origin however long its line, and a view held at an earlier head is extended, not reread", () => {
  // Stan staging trace 2026-09-23: task ce41d1ab's refinements stood more than 256 events back, and its view heard nothing.
  const task = line(["web_search"])
  task.hear("only places where vegetables are the structure")
  task.carry(1200)
  assert.deepEqual(sessionHeard(task.memory, task.head), ["only places where vegetables are the structure", "go"])
  const earlier = task.head, held = sessionHeard(task.memory, earlier)
  task.hear("and near Malasaña")
  let reads = 0
  const counted = (address: Address) => { reads++; return task.memory.get(address) }
  const extended = sessionHeard({ get: counted }, task.head, undefined, { since: { head: earlier, heard: held } })
  assert.deepEqual(extended, ["and near Malasaña", "only places where vegetables are the structure", "go"])
  assert.ok(reads < 5, `the walk stops at the head already read (${reads} reads)`)
})

const sourced = `---
model: {class: generation}
name: main
description: Answer with sources until the declared check approves.
on_stop:
  if:
    call: check
    args:
      calls: calls(head)
  matches:
    type: object
    required: [claimed]
    properties:
      claimed:
        type: object
        required: [noul]
        properties: {noul: {type: number, exclusiveMaximum: 0.5}}
  then:
    return: $($head.edges[json($head.data()).content])
  else: {resume: true}
---
Work.
---
model: {class: classifier}
name: check
description: Check the claims.
parameters:
  type: object
  required: [calls]
  properties: {calls: {type: object}}
  additionalProperties: false
questions:
  claimed: {type: noul, instructions: Does the answer claim a read it did not make?}
---
Check.
`

test("a refusal names the answer's links no read opened, so the next generation opens them or says they were only seen in search", async () => {
  const memory = volatileMemory()
  const definitions = parseSourceBlock(sourced, "routine.md")
  const bundle = compileSeed(new Map(definitions.map(definition => [definition.name, definition])), "main")
  const windows: Context[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000, model: target => ({ generate: async context => {
    if (readContextDescriptor(memory, target).name === "check") return ScriptedModel.say(JSON.stringify({ claimed: { noul: 0.9 } }))
    windows.push(context)
    return ScriptedModel.say("Vira Vira rates 4.7 on [TripAdvisor](https://www.tripadvisor.com/Vira_Vira).")
  } }) })
  await machine.start(bundle, appendValue(memory, {}))
  await machine.run(40)
  assert.match(JSON.stringify(windows[1]!.messages), /your answer links https:\/\/www\.tripadvisor\.com\/Vira_Vira, which no read of this task opened/)
})
