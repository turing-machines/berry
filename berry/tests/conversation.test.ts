import { Address } from "../memory/address.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { VolatileStorage, volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Memory } from "../memory/memory.ts"
import { appendContent, appendEvent, contentBlock, decodeContent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import { toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { Conversation } from "../server/conversation.ts"
import { SessionSpans, sessionTitle } from "../server/server.ts"

test("conversation survives base movement and child selection, replays and identifies repeated messages by event", () => {
  const memory = volatileMemory()
  const target = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target, argument: target })
  const user = appendContent(memory, [{ kind: "text", text: "Open the browser" }])
  const input = appendEvent(memory, { kind: "input", predecessor: origin, content: [{ kind: "text", text: "Open the browser" }], contentAddress: user })
  const answer = appendContent(memory, [{ kind: "text", text: "Opening it." }])
  const returned = appendEvent(memory, { kind: "return", predecessor: input, value: answer })
  const read = (address: Parameters<typeof memory.get>[0]) => memory.get(address)
  const before = new Conversation({ head: returned, read }).page()
  const automatic = appendEvent(memory, { kind: "output", predecessor: returned, source: "machine", items: [{ kind: "invoke", tool: target, argument: target }] })
  const frame = appendEvent(memory, { kind: "frame", request: automatic, slot: 0 })
  const summary = appendContent(memory, [{ kind: "text", text: "INTERNAL SUMMARY" }])
  const child = appendEvent(memory, { kind: "return", predecessor: frame, value: summary })
  const selected = appendEvent(memory, { kind: "selection", predecessor: automatic, head: child })
  assert.deepEqual(new Conversation({ head: selected, read }).page().messages, before.messages)
  const joined = appendEvent(memory, { kind: "result", predecessor: selected, request: automatic, slot: 0, value: summary })
  const moved = appendEvent(memory, { kind: "base", predecessor: joined, value: automatic })
  assert.deepEqual(new Conversation({ head: moved, read }).page().messages, before.messages)
  const repeated = appendEvent(memory, { kind: "input", predecessor: moved, content: [{ kind: "text", text: "Open the browser" }], contentAddress: user })
  const page = new Conversation({ head: repeated, read }).page()
  assert.equal(page.messages.length, 3)
  assert.equal(page.messages[0]!.address, page.messages[2]!.address)
  assert.notEqual(page.messages[0]!.id, page.messages[2]!.id)
  const replay = volatileMemory()
  const head = importBundle(replay, exportBundle(memory, repeated))
  assert.deepEqual(new Conversation({ head, read: address => replay.get(address) }).page(), page)
  assert.ok(!JSON.stringify(page).includes("INTERNAL SUMMARY"))
})

test("conversation retains tool result pairing and observed file attachments beyond a model base", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const tool = toolDefinitionAddress(memory, { name: "read_file", description: "Read bytes", parameters: { type: "object" } })
  const argument = appendValue(memory, { path: "/workspace/report.csv" })
  const request = appendEvent(memory, { kind: "output", predecessor: origin, items: [{ kind: "invoke", tool, argument }] })
  const file = memory.append(new TextEncoder().encode("x,y\n1,2\n"), [])
  const result = appendEvent(memory, { kind: "result", predecessor: request, request, slot: 0, value: file })
  const base = appendEvent(memory, { kind: "base", predecessor: result, value: result })
  const words = appendContent(memory, [{ kind: "text", text: "Download [report](report.csv)." }])
  const head = appendEvent(memory, { kind: "return", predecessor: base, value: words })
  const page = new Conversation({ head, read: address => memory.get(address) }).page()
  assert.equal(page.messages[0]!.role, "assistant")
  assert.equal(page.messages[1]!.role, "tool")
  assert.equal(page.messages[2]!.files?.[0]?.address, file.toString())
  assert.equal(page.messages[2]!.files?.[0]?.name, "report.csv")
  const binary = memory.append(new Uint8Array([0xff, 0xfe, 0x80]), [])
  const binaryResult = appendEvent(memory, { kind: "result", predecessor: head, request, slot: 0, value: binary })
  assert.doesNotThrow(() => new Conversation({ head: binaryResult, read: address => memory.get(address) }).page(), "arbitrary binary receipts cannot break the conversation endpoint")
})

test("returned documents publish content once; a link to their descriptor cannot manufacture a JSON attachment", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const file = memory.append(new TextEncoder().encode("# Meeting\n\nDecisions and next steps."), [])
  const descriptor = appendValue(memory, { title: "Meeting report", content: `sha256:${file}`, mediaType: "text/markdown" })
  const returned = appendContent(memory, [{ kind: "text", text: JSON.stringify({ text: "Report ready.", artifact: `sha256:${descriptor}` }) }])
  const delivery = appendEvent(memory, { kind: "input", predecessor: origin, source: "machine", origin: { via: "runtime:return" }, contentAddress: returned, content: decodeContent(memory.get(returned)!) })
  const reply = appendContent(memory, [{ kind: "text", text: `Done. [Summary](sha256:${descriptor})` }])
  const head = appendEvent(memory, { kind: "return", predecessor: delivery, value: reply })
  const page = new Conversation({ head, read: address => memory.get(address) }).page()
  assert.equal(page.messages.length, 1)
  assert.deepEqual(page.messages[0]!.content, [{ kind: "text", text: `Done. [Summary](sha256:${descriptor})` }, { kind: "data", address: file.toString(), mediaType: "text/markdown", name: "Meeting report", bytes: memory.get(file)!.dataSize }])
  assert.equal(page.messages[0]!.files, undefined, "a descriptor link is not a second document")
  const replay = volatileMemory()
  const restored = importBundle(replay, exportBundle(memory, head))
  assert.deepEqual(new Conversation({ head: restored, read: address => replay.get(address) }).page(), page)

  const json = appendValue(memory, { count: 5 })
  const jsonReply = appendContent(memory, [{ kind: "text", text: `[Data](sha256:${json})` }, { kind: "data", address: descriptor, mediaType: "application/json", name: "descriptor.json" }])
  const jsonHead = appendEvent(memory, { kind: "return", predecessor: head, value: jsonReply })
  const shown = new Conversation({ head: jsonHead, read: address => memory.get(address) }).page().messages.at(-1)!
  assert.equal(shown.files?.[0]?.address, json.toString(), "ordinary JSON documents remain publishable")
  assert.deepEqual(shown.content[1], { kind: "data", address: descriptor.toString(), mediaType: "application/json", name: "descriptor.json" }, "explicit attachments preserve their exact bytes")
})

test("returned websites retain their screen target; plain HTML remains an attachment", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const file = memory.append(new TextEncoder().encode("<!doctype html><h1>Website</h1>"), [])
  const directory = memory.append(new TextEncoder().encode(JSON.stringify({ entries: [{ name: "index.html", kind: "file", edge: 0 }] })), [file])
  for (const [content, mediaType] of [[file, "text/html"], [directory, "application/vnd.berry.directory"]] as const) {
    const screen = appendValue(memory, { title: "Website", content: `sha256:${content}`, mediaType })
    const returned = appendContent(memory, [{ kind: "text", text: `[Website](screen:sha256:${screen})` }])
    const delivery = appendEvent(memory, { kind: "input", predecessor: origin, source: "machine", origin: { via: "runtime:return" }, contentAddress: returned, content: decodeContent(memory.get(returned)!) })
    assert.deepEqual(new Conversation({ head: delivery, read: address => memory.get(address) }).page().messages, [], "delivery waits for the caller's reply")
    const head = appendEvent(memory, { kind: "return", predecessor: delivery, value: appendContent(memory, [{ kind: "text", text: "Your website is ready." }]) })
    const page = new Conversation({ head, read: address => memory.get(address) }).page()
    assert.deepEqual(page.messages[0]!.content, [{ kind: "text", text: "Your website is ready." }, { kind: "data", address: String(content), mediaType, name: "Website", bytes: memory.get(content)!.dataSize, screen: String(screen) }])
    assert.ok(page.addresses.includes(String(screen)))
    const replay = volatileMemory(), restored = importBundle(replay, exportBundle(memory, head))
    assert.deepEqual(new Conversation({ head: restored, read: address => replay.get(address) }).page(), page)
  }
  const raw = appendEvent(memory, { kind: "input", predecessor: origin, content: [{ kind: "data", address: file, mediaType: "text/html" }] })
  assert.deepEqual(new Conversation({ head: raw, read: address => memory.get(address) }).page().messages[0]!.content, [{ kind: "data", address: String(file), mediaType: "text/html" }])
})

test("routine returns publish ordinary files and native attachments through bound content across replay and pagination", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const pdf = memory.append(Buffer.from("%PDF-1.4\nreport"), [])
  const csv = memory.append(Buffer.from("item,total\nA,42\n"), [])
  const hidden = memory.append(Buffer.from("not a deliverable"), [])
  const body = appendContent(memory, [
    { kind: "text", text: `Done. [AI report.pdf](sha256:${pdf}) and [the same report](sha256:${pdf}).\n\n[Table][table]\n\n[table]: sha256:${csv}\n\nBare sha256:${hidden}\n\n\`[Example](sha256:${hidden})\`\n\n\`\`\`md\n[Example](sha256:${hidden})\n\`\`\`` },
    { kind: "data", address: csv, mediaType: "text/csv", name: "table.csv" },
  ])
  const delivery = appendEvent(memory, { kind: "input", predecessor: origin, source: "machine", origin: { via: "runtime:return" }, contentAddress: body, content: decodeContent(memory.get(body)!) })
  let pending = delivery
  for (let at = 0; at < 520; at++) pending = appendEvent(memory, { kind: "observation", predecessor: pending, value: empty })
  assert.deepEqual(new Conversation({ head: pending, read: address => memory.get(address) }).page().messages, [], "files wait while the caller works")
  const reply = appendContent(memory, [{ kind: "text", text: "Your report is ready." }, { kind: "data", address: pdf, mediaType: "application/pdf", name: "AI report.pdf" }])
  const head = appendEvent(memory, { kind: "return", predecessor: pending, value: reply })
  const reader = { head, read: (address: Address) => memory.get(address) }
  const page = new Conversation(reader).page()
  assert.equal(page.messages.length, 1)
  const files = page.messages[0]!.content.filter(part => part.kind === "data")
  assert.equal(files.length, 2, "only published files, each once")
  assert.ok(files.some(part => part.kind === "data" && part.address === String(pdf) && part.mediaType === "application/pdf" && part.name !== undefined))
  assert.ok(files.some(part => part.kind === "data" && part.address === String(csv) && part.name === "table.csv"))
  assert.ok(!files.some(part => part.kind === "data" && part.address === String(hidden)))
  assert.ok(page.addresses.includes(String(pdf)))
  const latest = new Conversation(reader).page(head, [], { limit: 1 })
  assert.equal(latest.older, undefined, "there is no separate attachment entry before the reply")
  assert.deepEqual(latest.messages, page.messages)
  assert.deepEqual(new Conversation(reader).page(head, [], { before: head, limit: 1 }).messages, [])
  assert.deepEqual(new Conversation(reader).page(head, [], { since: delivery }).messages, page.messages)
  const later = appendEvent(memory, { kind: "return", predecessor: head, value: appendContent(memory, [{ kind: "text", text: "Anything else?" }]) })
  assert.deepEqual(new Conversation({ ...reader, head: later }).page().messages.at(-1)!.content, [{ kind: "text", text: "Anything else?" }], "later replies do not repeat attachments")
  const replay = volatileMemory(), restored = importBundle(replay, exportBundle(memory, head))
  assert.deepEqual(new Conversation({ head: restored, read: address => replay.get(address) }).page(), page)

  for (const items of [[], [{ kind: "text" as const, text: " \n " }]]) {
    const silent = appendEvent(memory, { kind: "output", predecessor: pending, items })
    const ended = appendEvent(memory, { kind: "return", predecessor: silent, value: reply })
    const feed = new Conversation({ ...reader, head: ended }).page()
    assert.deepEqual(feed.messages[0]!.content, items, "an empty stop cannot publish pending files as a separate chip")
    assert.ok(feed.messages[0]!.role === "assistant" && feed.messages[0]!.working)
    assert.deepEqual(feed.messages[1]!.content, page.messages[0]!.content, "the files still belong to the next actual reply")
    assert.deepEqual(new Conversation({ ...reader, head: ended }).page(ended, [], { limit: 1 }).messages.at(-1)!.content, page.messages[0]!.content)
  }

  const unbound = contentBlock([{ kind: "text", text: `[Not authorized](sha256:${hidden})` }], false)
  const unboundAddress = memory.append(unbound.data(), unbound.edges)
  const unboundDelivery = appendEvent(memory, { kind: "input", predecessor: origin, source: "machine", origin: { via: "runtime:return" }, contentAddress: unboundAddress, content: decodeContent(unbound) })
  assert.deepEqual(new Conversation({ ...reader, head: unboundDelivery }).page().messages, [], "printed addresses without bound edges grant no attachment authority")
})

test("a session's span is the first and last admission clock its own record shows, read once as the line grows", () => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), trace => { if (trace.kind === "memory.get") reads++ })
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const spans = new SessionSpans({ get: (address: Address) => memory.get(address) })
  assert.deepEqual(spans.span(origin, origin), {}, "no admission yet, no span invented")
  const began = appendEvent(memory, { kind: "observation", predecessor: origin, value: appendValue(memory, { utc: "2026-09-16T08:00:00.000Z" }) })
  assert.deepEqual(spans.span(origin, began), { began: "2026-09-16T08:00:00.000Z", ended: "2026-09-16T08:00:00.000Z" })
  let head = began
  for (let n = 0; n < 200; n++) head = appendEvent(memory, { kind: "input", predecessor: head, content: [{ kind: "text", text: `Words ${n}` }] })
  assert.deepEqual(spans.span(origin, head), { began: "2026-09-16T08:00:00.000Z", ended: "2026-09-16T08:00:00.000Z" })
  const spoke = appendEvent(memory, { kind: "input", predecessor: head, content: [{ kind: "text", text: "Hello" }], contentAddress: appendContent(memory, [{ kind: "text", text: "Hello" }]) })
  const odd = appendEvent(memory, { kind: "observation", predecessor: spoke, value: appendValue(memory, { utc: "not a time" }) })
  const ended = appendEvent(memory, { kind: "observation", predecessor: odd, value: appendValue(memory, { utc: "2026-09-16T08:02:15.000Z" }) })
  head = appendEvent(memory, { kind: "return", predecessor: ended, value: appendContent(memory, [{ kind: "text", text: "Bye" }]) })
  reads = 0
  assert.deepEqual(spans.span(origin, head), { began: "2026-09-16T08:00:00.000Z", ended: "2026-09-16T08:02:15.000Z" }, "an unreadable clock is skipped")
  assert.ok(reads < 12, `a grown line is read back only to the head already read, not through its 200 older events: ${reads} reads`)
  reads = 0
  assert.deepEqual(spans.span(origin, head), { began: "2026-09-16T08:00:00.000Z", ended: "2026-09-16T08:02:15.000Z" })
  assert.equal(reads, 0, "an unchanged or ended session costs nothing on another listing")
  const fresh = new SessionSpans({ get: (address: Address) => memory.get(address) })
  assert.deepEqual(fresh.span(origin, head), spans.span(origin, head), "extending a span reads what a whole reading reads")
})

test("a session's title is the request it was asked with, in the person's words, or nothing", () => {
  const memory = volatileMemory()
  const read = { get: (address: Address) => memory.get(address) }
  assert.equal(sessionTitle(read, appendValue(memory, { title: "Latest quotes", request: "Find the three latest quotes", context: [] })), "Latest quotes")
  assert.equal(sessionTitle(read, appendValue(memory, { title: "x".repeat(200) })), "x".repeat(80), "cut to the width a row shows")
  assert.equal(sessionTitle(read, appendValue(memory, {})), undefined, "a session launched without a request keeps its routine's name")
  assert.equal(sessionTitle(read, appendValue(memory, { request: "   " })), undefined)
  assert.equal(sessionTitle(read, appendValue(memory, "not an object")), undefined)
})

test("conversation messages carry the wall time of their admission from the record's observations", () => {
  const memory = volatileMemory()
  const target = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target, argument: target })
  const read = (address: Parameters<typeof memory.get>[0]) => memory.get(address)
  const ask = appendEvent(memory, { kind: "input", predecessor: origin, content: [{ kind: "text", text: "What time is it?" }], contentAddress: appendContent(memory, [{ kind: "text", text: "What time is it?" }]) })
  assert.equal(new Conversation({ head: ask, read }).page().messages[0]!.time, undefined, "no admission yet, no time invented")
  const seen = appendEvent(memory, { kind: "observation", predecessor: ask, value: appendValue(memory, { utc: "2026-09-15T10:12:46.000Z", run: {} }) })
  const answered = appendEvent(memory, { kind: "return", predecessor: seen, value: appendContent(memory, [{ kind: "text", text: "Ten past twelve." }]) })
  const later = appendEvent(memory, { kind: "input", predecessor: answered, content: [{ kind: "text", text: "Thanks" }], contentAddress: appendContent(memory, [{ kind: "text", text: "Thanks" }]) })
  const page = new Conversation({ head: later, read }).page()
  assert.deepEqual(page.messages.map(message => [message.role, message.time]), [
    ["user", "2026-09-15T10:12:46.000Z"], ["assistant", "2026-09-15T10:12:46.000Z"], ["user", "2026-09-15T10:12:46.000Z"]])
  const seenAgain = appendEvent(memory, { kind: "observation", predecessor: later, value: appendValue(memory, { utc: "2026-09-16T08:00:00.000Z", run: {} }) })
  const replied = appendEvent(memory, { kind: "return", predecessor: seenAgain, value: appendContent(memory, [{ kind: "text", text: "Any time." }]) })
  assert.deepEqual(new Conversation({ head: replied, read }).page().messages.slice(2).map(message => message.time), ["2026-09-16T08:00:00.000Z", "2026-09-16T08:00:00.000Z"],
    "a person's message takes the admission that followed it")
  const odd = appendEvent(memory, { kind: "observation", predecessor: replied, value: appendValue(memory, { utc: "not a time" }) })
  const last = appendEvent(memory, { kind: "return", predecessor: odd, value: appendContent(memory, [{ kind: "text", text: "Still here." }]) })
  assert.equal(new Conversation({ head: last, read }).page().messages.at(-1)!.time, "2026-09-16T08:00:00.000Z", "an unreadable clock falls back to the last seen")
})

test("the conversation pages over its line by the one window law: a tail, older pages to the origin, a since page read again, a stale since", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const read = (address: Parameters<typeof memory.get>[0]) => memory.get(address)
  const tool = toolDefinitionAddress(memory, { name: "read_file", description: "Read bytes", parameters: { type: "object" } })
  let head = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const clock = (index: number): string => `2026-09-${String(10 + Math.floor(index / 4)).padStart(2, "0")}T0${index % 4}:00:00.000Z`
  for (let index = 0; index < 12; index++) {
    head = appendEvent(memory, { kind: "input", predecessor: head, content: [{ kind: "text", text: `question ${index}` }], contentAddress: appendContent(memory, [{ kind: "text", text: `question ${index}` }]) })
    head = appendEvent(memory, { kind: "observation", predecessor: head, value: appendValue(memory, { utc: clock(index), run: {} }) })
    const argument = appendValue(memory, { path: `/workspace/f${index}.txt` })
    const request = appendEvent(memory, { kind: "output", predecessor: head, items: [{ kind: "invoke", tool, argument }] })
    head = appendEvent(memory, { kind: "result", predecessor: request, request, slot: 0, value: memory.append(new TextEncoder().encode(`bytes ${index}\n`), []) })
    head = appendEvent(memory, { kind: "return", predecessor: head, value: appendContent(memory, [{ kind: "text", text: `answer ${index}: see f${index}.txt` }]) })
  }
  const conversation = new Conversation({ head, read })
  const whole = conversation.page()
  assert.equal(whole.messages.length, 48, "twelve exchanges of four messages")
  assert.equal(whole.older, undefined)
  // The tail: the newest five, the older cursor naming the oldest of them.
  const tail = conversation.page(head, [], { limit: 5 })
  assert.deepEqual(tail.messages, whole.messages.slice(-5))
  assert.equal(tail.older, tail.messages[0]!.id)
  assert.ok(tail.addresses.every(address => whole.addresses.includes(address)) && tail.messages.every(message => message.address === undefined || tail.addresses.includes(message.address)), "a page's visible addresses are its own messages' and no others")
  assert.ok(tail.addresses.length < whole.addresses.length)
  // Older pages, until the origin: their concatenation is the whole line, times and files included, however the
  // cuts fall between a call and its result or a reply and the file version it names.
  let cursor: string | undefined = tail.older
  let joined: typeof whole.messages = tail.messages
  let pages = 1
  while (cursor !== undefined) {
    const older = conversation.page(head, [], { limit: 7, before: Address.parse(cursor) })
    assert.ok(older.messages.length > 0 && older.messages.length <= 7)
    joined = [...older.messages, ...joined]
    cursor = older.older
    pages += 1
  }
  assert.deepEqual(joined, whole.messages)
  assert.ok(pages >= 7)
  assert.deepEqual(conversation.page(head, [], { limit: 7, before: Address.parse(whole.messages[0]!.id) }), { head: head.toString(), addresses: [], messages: [] }, "before the oldest message stands nothing")
  assert.equal(conversation.page(head, [], { limit: 48 }).older, undefined, "a page that reaches the origin names no older cursor")
  // A since page: from the named message on, that one included, with the clocks that followed it.
  const since = Address.parse(whole.messages[40]!.id)
  const newer = conversation.page(head, [], { since })
  assert.deepEqual(newer.messages, whole.messages.slice(40))
  assert.equal(newer.older, undefined)
  assert.equal(newer.stale, undefined)
  assert.deepEqual(conversation.page(head, [], { since: head }).messages, whole.messages.slice(-1), "since the head is the last message alone")
  // A since the line does not show within reach is answered with the newest page, marked stale.
  const stale = conversation.page(head, [], { since: empty, limit: 5, reach: 8 })
  assert.equal(stale.stale, true)
  assert.deepEqual(stale.messages, tail.messages)
  assert.throws(() => conversation.page(head, [], { since, before: since }), /not both/)
  // The person's message takes the clock of the admission that followed it, also on the boundary of a since page.
  const asked = appendEvent(memory, { kind: "input", predecessor: head, content: [{ kind: "text", text: "one more" }], contentAddress: appendContent(memory, [{ kind: "text", text: "one more" }]) })
  assert.equal(new Conversation({ head: asked, read }).page(asked, [], { since: asked }).messages[0]!.time, clock(11), "without an admission yet, the last clock seen, found beyond the page")
  const admitted = appendEvent(memory, { kind: "observation", predecessor: asked, value: appendValue(memory, { utc: "2026-09-16T12:00:00.000Z", run: {} }) })
  const replied = appendEvent(memory, { kind: "return", predecessor: admitted, value: appendContent(memory, [{ kind: "text", text: "done" }]) })
  assert.deepEqual(new Conversation({ head: replied, read }).page(replied, [], { since: asked }).messages.map(message => [message.role, message.time]),
    [["user", "2026-09-16T12:00:00.000Z"], ["assistant", "2026-09-16T12:00:00.000Z"]], "the since message is read again with the clock that followed it")
})

test("what the person sees of the machine's own inputs is one law: words that wake no line, a host's or a result's, and nothing else", () => {
  // Phone tape 2026-09-20T01:45Z: a failed task's ending, the waking input of the chat, stood in the feed in the
  // machine's English above the chat's own account of it. A result that wakes no line is the person's message as it
  // stands (the chat re-told 32 of 44 of them otherwise). Every kind of machine input is listed here with its fate.
  const memory = volatileMemory()
  const target = appendValue(memory, {})
  let head = appendEvent(memory, { kind: "origin", target, argument: target })
  const machine = (via: string | undefined, value: unknown, wake?: false): void => {
    const address = appendValue(memory, value as Parameters<typeof appendValue>[1])
    head = appendEvent(memory, { kind: "input", predecessor: head, source: "machine", ...(via === undefined ? {} : { origin: { via } }), ...(wake === undefined ? {} : { wake }),
      content: [{ kind: "data", address, mediaType: "application/json" }] })
  }
  const asked = [{ kind: "text" as const, text: "Build the page" }]
  head = appendEvent(memory, { kind: "input", predecessor: head, content: asked, contentAddress: appendContent(memory, asked) })
  machine("runtime:return", { kind: "task", text: "The page is built.", at: "2026-09-20T10:00:00.000Z" }, false)
  machine("runtime:return", { kind: "task", failed: true, text: "The task failed before it finished: WAKING WORDS." })
  machine("runtime:return", { kind: "task" }, false)
  machine("host:timers", { status: "fired", firedAt: "2026-09-20T10:01:00.000Z", action: { kind: "say", words: "Time to water the ferns." } }, false)
  machine("host:timers", { status: "fired", action: { kind: "input", words: "FIRED INPUT" } })
  machine("host:timers", { status: "pending", action: { kind: "say", words: "PENDING WORDS" } }, false)
  machine("host:task", { text: "ANOTHER HOST" }, false)
  machine(undefined, { text: "NO ORIGIN" }, false)
  const note = [{ kind: "text" as const, text: "MACHINE TEXT" }]
  head = appendEvent(memory, { kind: "input", predecessor: head, source: "machine", content: note, contentAddress: appendContent(memory, note) })
  const page = new Conversation({ head, read: address => memory.get(address) }).page()
  assert.deepEqual(page.messages.map(message => [message.role, message.content.map(part => part.kind === "text" ? part.text : part.kind).join("")]),
    [["user", "Build the page"], ["assistant", "The page is built."], ["assistant", "Time to water the ferns."]])
  assert.ok(!page.messages.some(message => "source" in message && message.source === "machine"), "no machine input crosses the wire as words")
})
