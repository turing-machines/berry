import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Json } from "../utils/json.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import { PROCESSOR_TOOL_NAMES } from "../processor/tools.ts"
import { CALL_NAME } from "../processor/invocation.ts"
import { readSource } from "../composition/source.ts"
import { callSubject, HOLDS_GLIMPSE, HOLDS_ITEMS, sessionAsked, sessionCalls, sessionEnd, sessionHeard, sessionHolds, sessionMade, sessionTitle } from "../processor/session-view.ts"
import { appendContent, appendEvent, type Content, type InputOptions } from "../processor/record.ts"
import type { Address } from "../memory/address.ts"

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
  assert.deepEqual(sessionCalls(memory, head, undefined, { items: 8 }).map(({ id: _id, result: _result, ...held }) => held), [
    { tool: "exec", subject: "npm run build", outcome: "pending" },
    { tool: "exec", subject: "npm test", outcome: "failed", error: "exit 1: 1 failing" },
    { tool: "web_fetch", subject: "https://example.com/missing", outcome: "failed", error: "web_fetch failed: 404 Not Found" },
    { tool: "web_fetch", subject: "https://example.com/build-notes", outcome: "returned" },
  ], "newest first")
  assert.match(sessionCalls(memory, head)[0]!.id, /^[0-9a-f]{64}:0$/, "a call is named as a process it starts is, by its request and slot")
  assert.deepEqual(sessionHeard(memory, head, undefined, { items: 1 }), ["and keep the old name"])
  assert.deepEqual(sessionHeard(memory, head), ["and keep the old name", "Run the tests as well", "go"], "the view's own bounds stand where none are asked for")
})

/** One call of every tool a line can be offered, as its definition spells the argument (world/, processor/tools.ts,
 * the seed's own programs, the pinned Playwright server's README), with the subject the view reads from it. */
const SUBJECTS: Readonly<Record<string, readonly (readonly [Json, string | undefined])[]>> = {
  web_search: [[{ query: "ferry timetable Lisbon", limit: 5 }, "ferry timetable Lisbon"]],
  web_fetch: [[{ url: "https://example.com/ferries" }, "https://example.com/ferries"]],
  read_file: [[{ path: "notes/ferries.md", start_line: 1 }, "notes/ferries.md"]], write_file: [[{ path: "notes/ferries.md", text: "Ferries" }, "notes/ferries.md"]], edit_file: [[{ path: "notes/ferries.md", edits: [{ old: "a", new: "b" }] }, "notes/ferries.md"]],
  import_directory: [[{ path: "dist" }, "dist"]], export_directory: [[{ path: "dist", from: `sha256:${"ab".repeat(32)}` }, "dist"]],
  exec: [[{ command: "npm test", timeoutMs: 60000 }, "npm test"]], spawn: [[{ command: "npm run serve", until: "output" }, "npm run serve"]],
  stdin: [[{ process: `${"5c".repeat(32)}:0`, text: "yes" }, "5c5c5c5c5c5c:0 yes"]], stop: [[{ process: `${"5c".repeat(32)}:0` }, "5c5c5c5c5c5c:0"]],
  // Phone 2026-09-19T22:13Z: a routine set as asked reached the completion's facts as a bare `timer`, and was held back.
  timer: [[{ op: "set", at: "2026-09-21T09:00:00+03:00", action: { kind: "input", value: "Review the ferry bookings" } }, "set 2026-09-21T09:00:00+03:00 input Review the ferry bookings"],
    [{ op: "set", at: "2026-09-21T09:00:00+03:00", action: { kind: "invoke", tool: `sha256:${"cd".repeat(32)}`, args: { request: "Check the morning ferry prices" } } }, "set 2026-09-21T09:00:00+03:00 invoke Check the morning ferry prices cdcdcdcdcdcd"],
    [{ op: "cancel", id: `sha256:${"ef".repeat(32)}` }, "cancel efefefefefef"], [{ op: "list" }, "list"]],
  recording: [[{ op: "close", id: `sha256:${"ef".repeat(32)}` }, "close efefefefefef"]],
  mail: [[{ op: "address" }, "address"], [{ op: "send", to: ["shop@example.com"], subject: "Re: Order 4321", text: "Thanks, received." }, "send Re: Order 4321 Thanks, received. shop@example.com"]],
  understanding: [[{ op: "read" }, "read"]],
  reflect: [[{ evidence: [`sha256:${"ab".repeat(32)}`] }, "abababababab"]],
  "reflection-signal": [[{ observations: [{ source: `sha256:${"ab".repeat(32)}`, text: "Prefer concise status" }], current: "" }, "abababababab Prefer concise status"]],
  send: [[{ to: "caller", value: "Two of the three quotes are in" }, "caller Two of the three quotes are in"]],
  interrupt: [[{ session: `sha256:${"12".repeat(32)}`, reason: "the person withdrew it" }, "the person withdrew it 121212121212"]],
  recall: [[{ query: "ferry bookings last week" }, "ferry bookings last week"]],
  task: [[{ request: "Book the morning ferry" }, "Book the morning ferry"]],
  look: [[{ question: "What does the ferry timetable say?", pictures: [`sha256:${"ab".repeat(32)}`] }, "What does the ferry timetable say?"]],
  language: [[{ task: "Translate the notice into Portuguese" }, "Translate the notice into Portuguese"]], workflow: [[{ task: "Compare three ferry lines", acceptance: "A table of three rows" }, "Compare three ferry lines"]],
  acceptance: [[{ task: "Compare three ferry lines", evidence: ["a table"] }, "Compare three ferry lines"]], counterexample: [[{ task: "Compare three ferry lines", candidate: "a table" }, "Compare three ferry lines"]],
  diagnose: [[{ task: "Compare three ferry lines", failure: "no prices" }, "Compare three ferry lines"]], replan: [[{ task: "Compare three ferry lines", state: "two read" }, "Compare three ferry lines"]],
  "compact-fold": [[{ goal: "Compare three ferry lines", recent: ["read two"] }, "Compare three ferry lines read two"]], "compact-summary": [[{}, undefined]],
  build: [[{ sources: [`sha256:${"34".repeat(32)}`] }, "343434343434"]],
  mcp: [[{ action: "connect", command: "npx calendar-server", name: "calendar" }, "npx calendar-server"], [{ action: "disconnect", connection: "calendar" }, "disconnect calendar"], [{ action: "list" }, "list"]],
  browser: [[{ action: "open", url: "https://example.com/ferries" }, "https://example.com/ferries"], [{ action: "list" }, "list"]],
  browser_navigate: [[{ url: "https://example.com/ferries" }, "https://example.com/ferries"]],
  browser_click: [[{ element: "Book now button", target: "e12" }, "Book now button e12"]], browser_type: [[{ element: "Destination field", target: "e7", text: "Cacilhas", submit: true }, "Destination field e7 Cacilhas"]],
  browser_select_option: [[{ element: "Class", target: "e9", values: ["Deck"] }, "Class e9 Deck"]], browser_press_key: [[{ key: "Enter" }, "Enter"]], browser_wait_for: [[{ time: 2 }, "2"], [{ text: "Booked" }, "Booked"]],
  browser_fill_form: [[{ fields: [{ name: "Passenger", type: "textbox", target: "e3", value: "A. Reader" }] }, "Passenger"]], browser_tabs: [[{ action: "select", index: 1 }, "select 1"]], browser_snapshot: [[{}, undefined]],
  [CALL_NAME]: [[{ tool: `sha256:${"56".repeat(32)}`, argument: { request: "Book the morning ferry" } }, "Book the morning ferry 565656565656"]],
  store: [[{ value: { title: "Ferry board", url: "https://example.com/board" } }, "https://example.com/board"], [{ value: { title: "Ferry notes", content: `sha256:${"78".repeat(32)}`, mediaType: "text/markdown" } }, "Ferry notes"]],
  load: [[{ from: `sha256:${"9a".repeat(32)}`, start_line: 1 }, "9a9a9a9a9a9a 1"]], history: [[{ head: `sha256:${"9a".repeat(32)}`, text: "ferry" }, "9a9a9a9a9a9a ferry"]],
  diff: [[{ before: `sha256:${"9a".repeat(32)}`, after: `sha256:${"bc".repeat(32)}` }, "bcbcbcbcbcbc 9a9a9a9a9a9a"]], referrers: [[{ root: `sha256:${"9a".repeat(32)}`, target: `sha256:${"bc".repeat(32)}` }, "9a9a9a9a9a9a bcbcbcbcbcbc"]],
}

test("every tool a line is offered gets a subject from its own argument, bounded: what it names outright, or its verb and time first and its own values after, an address spelled short; a call with no argument has none, and what a session holds stays what its calls name outright", () => {
  for (const [tool, cases] of Object.entries(SUBJECTS)) for (const [argument, subject] of cases) assert.equal(callSubject(argument), subject, `${tool} ${JSON.stringify(argument)}`)
  // The seed is the offer: a tool it names that has no case here fails, so a new tool's argument is read before it ships.
  const offered = new Set([...readSource(new URL("../seed", import.meta.url).pathname).values()].flatMap(descriptor => [...descriptor.tools]))
  assert.deepEqual([...offered, ...PROCESSOR_TOOL_NAMES, CALL_NAME].filter(name => SUBJECTS[name] === undefined), [], "every tool the seed names and the Processor's own have a case")
  assert.equal(callSubject({ address: "sha256:" + "5".repeat(64) }), "5".repeat(12), "a subject never reads as a reference: the scheme is dropped, so the facts it rides in can be appended")
  assert.doesNotMatch(callSubject({ url: "https://example.org/a", note: "see sha256:514ecd7f067f" }) ?? "", /sha256:/)
  assert.ok(callSubject({ op: "set", action: { kind: "input", value: "word ".repeat(400) } })!.length <= 2 * HOLDS_GLIMPSE, "a composed subject is bounded before the view's glimpse")
  assert.equal(callSubject({ a: { b: { c: { d: { e: "too deep" } } } } }), undefined, "and so is how deep an argument is read")

  const memory = volatileMemory()
  const stub = (name: string, parameters: Readonly<Record<string, Json>>): Tool => ({ definition: { name, description: name, parameters }, execute: () => Promise.reject(new Error("the test lands the receipts")) })
  const tools = [stub("timer", { type: "object" }), stub("browser_click", { type: "object" }), stub("web_search", { type: "object" })]
  const processor = new Processor(memory, { resultBytes: 4096, tools })
  const system = memory.append(new TextEncoder().encode("task"), [])
  const edges = edgeSet([system, ...tools.map(tool => toolDefinitionAddress(memory, tool.definition))])
  const program = memory.append(contextDescriptorData({ name: "task", description: "task", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
  let head = processor.input(processor.origin(program, appendValue(memory, { request: "Remind me about the ferry" })), [{ kind: "text", text: "go" }])
  for (const [tool, argument] of [["web_search", SUBJECTS["web_search"]![0]![0]], ["browser_click", SUBJECTS["browser_click"]![0]![0]], ["timer", SUBJECTS["timer"]![0]![0]]] as const) {
    head = processor.step(processor.state(head), { items: [{ kind: "call", tool, arguments: argument as Record<string, Json> }], finishReason: "tool" })
    const pending = processor.state(head).tools[0]!
    head = processor.result(head, pending.request, pending.slot, appendValue(memory, { outcome: "ok" }))
  }
  assert.deepEqual(sessionCalls(memory, head).map(({ tool, subject }) => `${tool}: ${subject}`), ["timer: set 2026-09-21T09:00:00+03:00 input Review the ferry bookings", "browser_click: Book now button e12", "web_search: ferry timetable Lisbon"])
  assert.deepEqual(sessionHolds(memory, head), ["web_search: ferry timetable Lisbon"], "a verb and a button tell no request from another, so they take none of the five lines a routing reads")
})

test("how a line ended is one fact read from its return, exactly one of three: returned, cancelled or failed, and nothing while it stands open", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const asked = appendEvent(memory, { kind: "input", predecessor: origin, content: [{ kind: "text", text: "go" }] })
  const ended = (content: Content): Address => appendEvent(memory, { kind: "return", predecessor: asked, value: appendContent(memory, content), source: "machine" })
  const value = (held: Json): Content => [{ kind: "data", address: appendValue(memory, held), mediaType: "application/json" }]
  assert.equal(sessionEnd(memory, asked), undefined, "an open line has not ended")
  assert.deepEqual(sessionEnd(memory, ended([{ kind: "text", text: "Three quotes: A, B and C" }])), { returned: true })
  assert.deepEqual(sessionEnd(memory, ended(value({ status: "ended", reason: "hangup" }))), { returned: true }, "a call's own ending value is its return")
  assert.deepEqual(sessionEnd(memory, ended(value({ cancelled: true, by: "person", reason: "no longer wanted" }))), { cancelled: true, by: "person", reason: "no longer wanted" })
  // Phone tape 2026-09-20T00:22-00:25Z: the machine closed a task whose generation failed with this value, and no reader told it from a result.
  assert.deepEqual(sessionEnd(memory, ended(value({ error: "invalid_model_request" }))), { failed: true, reason: "invalid_model_request" })
  assert.deepEqual(sessionEnd(memory, ended(value({ error: "computation_step_limit" }))), { failed: true, reason: "computation_step_limit" })
  assert.ok((sessionEnd(memory, ended(value({ error: "x".repeat(900) }))) as { reason: string }).reason.length <= 160, "the reason is the fault's head")
  assert.deepEqual(sessionEnd(memory, ended([{ kind: "text", text: "  " }])), { failed: true, reason: "no_result" }, "a return that carries nothing is no result")
})

test("what the person asked is read from the origin's own binding, the input the asking generation answered; a generation the machine woke, a sender's words, several tasks at once and a host's launch bind nothing, and a continuation keeps what its session was asked", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const task = appendValue(memory, { name: "task" }), search = appendValue(memory, { name: "web_search" })
  const line = (): Address => appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const input = (predecessor: Address, text: string, options: InputOptions = {}): Address => appendEvent(memory, { kind: "input", predecessor, content: [{ kind: "text", text }], ...options })
  const output = (predecessor: Address, calls: readonly (readonly [Address, Address])[]): Address => appendEvent(memory, { kind: "output", predecessor, items: calls.map(([tool, argument]) => ({ kind: "invoke" as const, tool, argument })) })
  const launchedAt = (parent: Address, argument: Address): Address => appendEvent(memory, { kind: "origin", target: task, argument, parent })
  const elaborate = appendValue(memory, { request: "Create a self-contained HTML file with inline CSS and JS, a hero and three sections" })
  // A typed message, answered in one generation.
  const typed = output(appendEvent(memory, { kind: "observation", predecessor: input(line(), "make a site  in the style of an old film"), value: empty }), [[task, elaborate]])
  const site = launchedAt(typed, elaborate)
  assert.equal(sessionAsked(memory, site), "make a site in the style of an old film")
  assert.equal(sessionTitle(memory, appendValue(memory, { title: "Film website", request: "Create a self-contained HTML file" })), "Film website")
  assert.equal(sessionTitle(memory, elaborate), undefined, "a request is not a display name")
  assert.equal(sessionTitle(memory, appendValue(memory, { title: `  ${"x".repeat(200)}` })), "x".repeat(80))
  assert.ok(sessionAsked(memory, launchedAt(output(input(line(), "w ".repeat(900)), [[task, elaborate]]), elaborate))!.length <= 300, "bounded as the view's request is")
  assert.equal(sessionAsked(memory, launchedAt(output(input(line(), "w ".repeat(900)), [[task, elaborate]]), elaborate), undefined, 1200)!.length, 1200, "and as far as its reader asks: the completion reads the words whole")
  // A turn of several steps: the search and its receipt are walked past to the words that opened the turn.
  const looked = output(input(line(), "find me a quiet hotel in Porto"), [[search, appendValue(memory, { query: "quiet hotels Porto" })]])
  const found = appendEvent(memory, { kind: "result", predecessor: looked, request: looked, slot: 0, value: empty })
  assert.equal(sessionAsked(memory, launchedAt(output(found, [[task, elaborate]]), elaborate)), "find me a quiet hotel in Porto")
  // A call's hearing: the passages, which woke nobody, joined to the end that did, oldest first; a message sent in two the same way.
  const passage = input(input(line(), "book a table", { origin: { via: "call" }, wake: false }), "for four", { origin: { via: "call" }, wake: false })
  assert.equal(sessionAsked(memory, launchedAt(output(input(passage, "at eight tonight", { origin: { via: "call" } }), [[task, elaborate]]), elaborate)), "book a table for four at eight tonight")
  // Words before an earlier answer belong to an earlier asking.
  const answered = appendEvent(memory, { kind: "output", predecessor: input(line(), "make a site"), items: [{ kind: "text", text: "In what style?" }] })
  assert.equal(sessionAsked(memory, launchedAt(output(input(answered, "like an old film"), [[task, elaborate]]), elaborate)), "like an old film")
  // The machine woke the generation: a timer, a routine, an ending. An older message of the person is not what it answered.
  const due = input(input(line(), "remind me of the digest every morning"), "The morning routine is due", { source: "machine", origin: { via: "timer", from: "morning" } })
  assert.equal(sessionAsked(memory, launchedAt(output(due, [[task, elaborate]]), elaborate)), undefined)
  // Words that name a sender are someone else's: a routed refinement, a page's report.
  assert.equal(sessionAsked(memory, launchedAt(output(input(line(), "Screen-authored report", { origin: { via: "screen", from: "sha256:aa" } }), [[task, elaborate]]), elaborate)), undefined)
  // Several tasks asked at once: each is a part of the words, named only by its own request.
  const other = appendValue(memory, { request: "The flights to Porto" })
  const both = output(input(line(), "the weather in Porto and the flights there"), [[task, elaborate], [task, other]])
  assert.equal(sessionAsked(memory, launchedAt(both, elaborate)), undefined)
  assert.equal(sessionAsked(memory, launchedAt(appendEvent(memory, { kind: "result", predecessor: both, request: both, slot: 0, value: empty }), other)), undefined)
  // A host's launch stands on no pending call: the line's older call of the program, long settled, is not its asking.
  const settled = appendEvent(memory, { kind: "result", predecessor: typed, request: typed, slot: 0, value: empty })
  assert.equal(sessionAsked(memory, launchedAt(input(settled, "fired", { source: "machine", origin: { via: "host:timers" }, wake: false }), elaborate)), undefined)
  // A continuation the machine opened: the argument of the session it continues with `continues`, and that session's parent.
  const continuation = launchedAt(typed, appendValue(memory, { request: "Create a self-contained HTML file with inline CSS and JS, a hero and three sections", continues: reference(site) }))
  assert.equal(sessionAsked(memory, continuation), "make a site in the style of an old film")
  // A session no line launched has no asking.
  assert.equal(sessionAsked(memory, appendEvent(memory, { kind: "origin", target: task, argument: elaborate })), undefined)
})
