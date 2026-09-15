import type { Address } from "../memory/address.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendContent, appendEvent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import { toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { Conversation } from "../server/conversation.ts"
import { sessionSpan } from "../server/server.ts"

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

test("a session's span is the first and last admission clock its own record shows", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const read = { get: (address: Address) => memory.get(address) }
  assert.deepEqual(sessionSpan(read, origin), {}, "no admission yet, no span invented")
  const began = appendEvent(memory, { kind: "observation", predecessor: origin, value: appendValue(memory, { utc: "2026-09-16T08:00:00.000Z" }) })
  assert.deepEqual(sessionSpan(read, began), { began: "2026-09-16T08:00:00.000Z", ended: "2026-09-16T08:00:00.000Z" })
  const spoke = appendEvent(memory, { kind: "input", predecessor: began, content: [{ kind: "text", text: "Hello" }], contentAddress: appendContent(memory, [{ kind: "text", text: "Hello" }]) })
  const odd = appendEvent(memory, { kind: "observation", predecessor: spoke, value: appendValue(memory, { utc: "not a time" }) })
  const ended = appendEvent(memory, { kind: "observation", predecessor: odd, value: appendValue(memory, { utc: "2026-09-16T08:02:15.000Z" }) })
  const head = appendEvent(memory, { kind: "return", predecessor: ended, value: appendContent(memory, [{ kind: "text", text: "Bye" }]) })
  assert.deepEqual(sessionSpan(read, head), { began: "2026-09-16T08:00:00.000Z", ended: "2026-09-16T08:02:15.000Z" }, "an unreadable clock is skipped")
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
