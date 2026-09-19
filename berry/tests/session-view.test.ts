import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Json } from "../utils/json.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import { HOLDS_ITEMS, sessionCalls, sessionHeard, sessionHolds, sessionMade } from "../processor/session-view.ts"

test("what a session made stays in its view however many calls came after: the files its writes put in place, each by its path once, and the screens it stored, read from the receipts and apart from the rolling holds", () => {
  const memory = volatileMemory()
  // The receipts are landed by hand, as the tools spell them: the view reads the record, never a tool.
  const stub = (name: string, properties: Readonly<Record<string, Json>>): Tool => ({ definition: { name, description: name, parameters: { type: "object", properties } }, execute: () => Promise.reject(new Error("the test lands the receipts")) })
  const tools = [stub("write_file", { path: { type: "string" }, text: { type: "string" } }), stub("edit_file", { path: { type: "string" } }), stub("web_search", { query: { type: "string" } })]
  const processor = new Processor(memory, { resultBytes: 4096, tools })
  const system = memory.append(new TextEncoder().encode("task"), [])
  const edges = edgeSet([system, ...tools.map(tool => toolDefinitionAddress(memory, tool.definition))])
  const program = memory.append(contextDescriptorData({ name: "task", description: "task", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
  let head = processor.input(processor.origin(program, appendValue(memory, { request: "Build a page about table lamps" })), [{ kind: "text", text: "go" }])
  const call = (tool: string, args: Readonly<Record<string, Json>>, receipt: Json): void => {
    head = processor.step(processor.state(head), { items: [{ kind: "call", tool, arguments: args }], finishReason: "tool" })
    const pending = processor.state(head).tools[0]!
    head = processor.result(head, pending.request, pending.slot, appendValue(memory, receipt))
  }
  const bytes = (text: string): string => reference(memory.append(new TextEncoder().encode(text), []))
  call("write_file", { path: "/work/lamps/index.html", text: "<h1>Lamps</h1>" }, { file: bytes("<h1>Lamps</h1>"), path: "/work/lamps/index.html", bytes: 14, outcome: "created" })
  call("write_file", { path: "/work/lamps/refused.css", text: "" }, { error: "write_file refused: /work/lamps/refused.css already stands" })
  call("store", { value: { title: "Table lamps", url: "https://example.com/lamps" } }, { title: "Table lamps", url: "https://example.com/lamps" })
  call("store", { value: "a note, no screen" }, "a note, no screen")
  call("edit_file", { path: "/work/lamps/index.html" }, { file: bytes("<h1>Table lamps</h1>"), bytes: 20, changed: 1 })
  for (let n = 1; n <= HOLDS_ITEMS; n++) call("web_search", { query: `table lamp picture ${n}` }, { results: [] })
  assert.ok(!sessionHolds(memory, head).some(held => held.includes("index.html")), "five newer searches pushed the file out of what the session holds")
  assert.deepEqual(sessionMade(memory, head), ["/work/lamps/index.html", "screen: Table lamps"], "newest first, a file once however often it was written, a refused write and a stored note never")
})

test("a session's calls are read with how each came out: the machine's failure value and a command's exit other than zero are failed with the head of the fault, a call without a receipt is pending, and what was heard is read within the bounds its reader asks for", () => {
  const memory = volatileMemory()
  const stub = (name: string, properties: Readonly<Record<string, Json>>): Tool => ({ definition: { name, description: name, parameters: { type: "object", properties } }, execute: () => Promise.reject(new Error("the test lands the receipts")) })
  const tools = [stub("web_fetch", { url: { type: "string" } }), stub("exec", { command: { type: "string" } })]
  const processor = new Processor(memory, { resultBytes: 4096, tools })
  const system = memory.append(new TextEncoder().encode("task"), [])
  const edges = edgeSet([system, ...tools.map(tool => toolDefinitionAddress(memory, tool.definition))])
  const program = memory.append(contextDescriptorData({ name: "task", description: "task", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
  let head = processor.input(processor.origin(program, appendValue(memory, { request: "Fix the failing build" })), [{ kind: "text", text: "go" }])
  const call = (tool: string, args: Readonly<Record<string, Json>>, receipt?: Json): void => {
    head = processor.step(processor.state(head), { items: [{ kind: "call", tool, arguments: args }], finishReason: "tool" })
    const pending = processor.state(head).tools[0]!
    if (receipt !== undefined) head = processor.result(head, pending.request, pending.slot, appendValue(memory, receipt))
  }
  call("web_fetch", { url: "https://example.com/build-notes" }, { outcome: "read", text: "Notes" })
  call("web_fetch", { url: "https://example.com/missing" }, { error: "web_fetch failed: 404 Not Found" })
  head = processor.input(head, [{ kind: "text", text: "Run the tests as well" }])
  head = processor.input(head, [{ kind: "text", text: "and keep the old name" }])
  call("exec", { command: "npm test" }, { exitCode: 1, signal: null, stdout: "", stderr: "1 failing" })
  call("exec", { command: "npm run build" })
  assert.deepEqual(sessionCalls(memory, head, undefined, { items: 8 }).map(({ id: _id, ...held }) => held), [
    { tool: "exec", subject: "npm run build", outcome: "pending" },
    { tool: "exec", subject: "npm test", outcome: "failed", error: "exit 1: 1 failing" },
    { tool: "web_fetch", subject: "https://example.com/missing", outcome: "failed", error: "web_fetch failed: 404 Not Found" },
    { tool: "web_fetch", subject: "https://example.com/build-notes", outcome: "ok" },
  ], "newest first")
  assert.match(sessionCalls(memory, head)[0]!.id, /^[0-9a-f]{64}:0$/, "a call is named as a process it starts is, by its request and slot")
  assert.deepEqual(sessionHeard(memory, head, undefined, { items: 1 }), ["and keep the old name"])
  assert.deepEqual(sessionHeard(memory, head), ["and keep the old name", "Run the tests as well", "go"], "the view's own bounds stand where none are asked for")
})
