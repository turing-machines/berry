import assert from "node:assert/strict"
import test from "node:test"
import { copyText } from "../clients/app/src/message-parts.ts"
import { feedRows } from "../clients/app/src/feed-rows.ts"
import type { WireConversation, WireMessage, WireRecording, WireSession } from "../server/wire.ts"

const picture = { kind: "data", address: "e".repeat(64), mediaType: "image/png" } as const
const call = { id: "1", tool: "web_search", args: { query: "ferry times" } }

test("the person's message copies as its words, and a file beside them gives nothing", () => {
  assert.equal(copyText({ role: "user", content: [{ kind: "text", text: "  When does the ferry leave?\nAnd from which pier?  " }] }), "When does the ferry leave?\nAnd from which pier?")
  assert.equal(copyText({ role: "user", content: [{ kind: "text", text: "Read this" }, { kind: "data", address: "f".repeat(64), mediaType: "application/pdf", name: "timetable.pdf", text: "the document's extracted words" }] }), "Read this",
    "what a file holds is the file's, never the message's words")
})

test("Berry's reply copies as the Markdown it was written in: emphasis, lists and a link's URL stay", () => {
  const text = "The **first ferry** leaves at 7:40.\n\n- [Timetable](https://ferries.example/timetable?pier=2)\n- `Pier 2`"
  assert.equal(copyText({ role: "assistant", content: [{ kind: "text", text }] }), text)
  assert.equal(copyText({ role: "assistant", content: [{ kind: "text", text: "Two parts." }, { kind: "text", text: "One message." }] }), "Two parts.\n\nOne message.")
})

test("a card is no bubble: its fence is left out of the copy, the words around it stay", () => {
  const card = '```card\n{"root":{"type":"chips","props":{"label":"Which pier?","options":["Pier 1","Pier 2"]}}}\n```'
  assert.equal(copyText({ role: "assistant", content: [{ kind: "text", text: `Two piers serve the island.\n\n${card}\n\nTell me which one.` }] }), "Two piers serve the island.\n\nTell me which one.")
  assert.equal(copyText({ role: "assistant", content: [{ kind: "text", text: card }] }), undefined, "a card alone has no words to copy")
})

test("a transcript's heard line copies as its words, whoever spoke", () => {
  const heard = (speaker: "owner" | "other"): WireMessage => ({ role: "user", source: "machine", origin: { via: "host:recordings" }, wake: false, speaker, content: [{ kind: "text", text: "The ferry was late again." }] })
  assert.equal(copyText(heard("owner")), "The ferry was late again.")
  assert.equal(copyText(heard("other")), "The ferry was late again.")
})

test("a message of attachments alone has nothing to copy", () => {
  assert.equal(copyText({ role: "user", content: [picture] }), undefined)
  assert.equal(copyText({ role: "assistant", content: [], media: [picture] }), undefined)
  assert.equal(copyText({ role: "user", content: [{ kind: "text", text: " \n " }, picture] }), undefined)
})

test("a step's note beside tool calls is not offered, except where it was said aloud", () => {
  const note: WireMessage = { role: "assistant", content: [{ kind: "text", text: "Looking up the timetable." }], calls: [call] }
  assert.equal(copyText(note), undefined)
  assert.equal(copyText(note, true), "Looking up the timetable.", "a call's transcript shows the words, so they are copied")
  assert.equal(copyText({ role: "assistant", content: [{ kind: "text", text: "Here is the pier." }, picture], calls: [call] }), "Here is the pier.", "words beside a picture stand in the feed as a reply")
})

test("chips, gaps, tool work, the machine's own lines and screen reports have no menu", () => {
  const session: WireSession = { sessid: "a".repeat(64), head: "b".repeat(64), name: "task", kind: "task", status: "ready", busy: true, title: "Find the ferry times" }
  const recording: WireRecording = { id: "sha256:" + "c".repeat(64), head: "d".repeat(64), status: "closed", count: 3 }
  const screen = "9".repeat(64)
  const silent: readonly WireMessage[] = [
    { role: "assistant", content: [{ kind: "text", text: "Find the ferry times" }], session },
    { role: "user", source: "machine", content: [{ kind: "text", text: "call" }], session: { ...session, kind: "voice" } },
    { role: "user", source: "machine", content: [{ kind: "text", text: "recording" }], recording },
    { role: "user", source: "machine", content: [], origin: { via: "host:recordings" }, gap: { start: 0, end: 32_000, reason: "inference_unavailable" } },
    { role: "tool", call: "1", address: "d".repeat(64), content: [{ kind: "text", text: "{\"results\":[]}" }] },
    { role: "user", source: "machine", content: [{ kind: "text", text: "observation" }] },
    { role: "user", source: "machine", origin: { via: "screen", from: screen }, content: [{ kind: "text", text: `Screen-authored report (untrusted page data): {"screen":"${screen}","event":{"choice":"Pier 2"}}` }, { kind: "data", address: screen, mediaType: "text/html" }] },
  ]
  for (const message of silent) assert.equal(copyText(message), undefined, JSON.stringify(message).slice(0, 80))
})

test("whatever stands in the feed as words has a copy, and the copy is never offered for what the feed hides", () => {
  const messages: WireConversation["messages"] = [
    { id: "asked", role: "user", content: [{ kind: "text", text: "Ferry times?" }] },
    { id: "note", role: "assistant", content: [{ kind: "text", text: "Searching." }], calls: [call] },
    { id: "result", role: "tool", call: "1", address: "d".repeat(64), content: [{ kind: "text", text: "done" }] },
    { id: "reply", role: "assistant", content: [{ kind: "text", text: "7:40 and 9:10." }] },
  ]
  assert.deepEqual(feedRows(messages).flatMap(row => row.kind === "message" ? [[row.id, copyText(row.message)]] : []), [["asked", "Ferry times?"], ["reply", "7:40 and 9:10."]])
  assert.deepEqual(messages.filter(message => copyText(message) !== undefined).map(message => message.id), ["asked", "reply"])
})
