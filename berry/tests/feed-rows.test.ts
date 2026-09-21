import assert from "node:assert/strict"
import test from "node:test"
import { callState, callWords, doingWords, feedRows, sessionStanding, streamRows, workStatus, type ToolCall, type ToolResult } from "../clients/app/src/feed-rows.ts"
import { isReply, type WireConversation } from "../server/wire.ts"

const call = (id: string, tool = "load"): ToolCall => ({ id, tool, args: {}, request: "a".repeat(64), target: "b".repeat(64), argument: "c".repeat(64) })
const result = (id: string, text = "done"): ToolResult & { id: string } => ({ role: "tool", id: `receipt-${id}`, call: id, address: "d".repeat(64), content: [{ kind: "text", text }] })

test("an intermediate website answer stays a work note even when it has attachments and no calls", () => {
  const messages: WireConversation["messages"] = [
    { id: "step", role: "assistant", working: true, content: [{ kind: "text", text: "The website is ready" }, { kind: "data", address: "e".repeat(64), mediaType: "image/png" }] },
    { id: "return", role: "assistant", content: [{ kind: "text", text: "Your website is ready" }] },
  ]
  assert.deepEqual(feedRows(messages).map(row => row.id), ["return"])
  assert.deepEqual(streamRows(messages, false).map(row => row.kind), ["note", "message"])
  assert.deepEqual(streamRows(messages, false), streamRows(messages, true), "settlement does not change presentation")
})

test("delivered computation messages appear immediately in activity without duplicating the chat's reply", () => {
  const messages: WireConversation["messages"] = [{ id: "delivery", role: "user", source: "machine", origin: { via: "computation", from: "sender" }, content: [{ kind: "text", text: "Include quarterly charts." }] }]
  assert.deepEqual(streamRows(messages, true), [{ kind: "note", id: "delivery:note", text: "Update: Include quarterly charts." }])
  assert.deepEqual(streamRows(messages, false), streamRows(messages, true), "settling and reopening do not change the update")
  assert.deepEqual(feedRows(messages), [], "the chat model owns its reply")
})

test("the feed carries visible messages only: tool work and machine observations never enter it", () => {
  const messages: WireConversation["messages"] = [
    { id: "user", role: "user", content: [{ kind: "text", text: "Inspect" }] },
    { id: "first", role: "assistant", content: [], calls: [call("1"), call("2", "browser")] },
    result("1"), result("2"),
    { id: "second", role: "assistant", content: [], calls: [call("3", "read_file")] },
    { id: "machine", role: "user", source: "machine", content: [{ kind: "text", text: "observation" }] },
    { id: "note", role: "assistant", content: [{ kind: "text", text: "Found it, storing." }], calls: [call("4")] },
    { id: "media", role: "assistant", content: [], media: [{ kind: "data", address: "e".repeat(64), mediaType: "image/png" }] },
    { id: "answer", role: "assistant", content: [{ kind: "text", text: "Found it" }] },
  ]
  assert.deepEqual(feedRows(messages).map(row => [row.kind, row.id]), [["message", "user"], ["message", "media"], ["message", "answer"]])
})

test("what the person reads is decided by the record, never by the words: beside calls a note, alone a reply", () => {
  const messages: WireConversation["messages"] = [
    { id: "tail", role: "assistant", content: [{ kind: "text", text: "available." }], calls: [call("1", "exec")] },
    { id: "said", role: "assistant", content: [{ kind: "text", text: "Reddit blocks the fetch. Loading the browser to read it there." }], calls: [call("2", "browser")] },
    { id: "picture", role: "assistant", content: [{ kind: "data", address: "e".repeat(64), mediaType: "image/png" }], calls: [call("3", "store")] },
    { id: "reply", role: "assistant", content: [{ kind: "text", text: "the summary is short." }] },
  ]
  assert.deepEqual(feedRows(messages).map(row => row.id), ["picture", "reply"], "words beside calls stay out whatever their case; a picture beside calls and words alone come through")
  assert.equal(isReply(messages[1]!), false, "a full sentence beside a call is still the step's note")
  assert.equal(isReply(messages[3]!), true, "words without calls are a reply however they begin")
  assert.equal(isReply({ role: "tool", call: "1", address: "d".repeat(64), content: [] }), false)
})

test("the working status names the running activity in plain words and is silent while idle", () => {
  const messages: WireConversation["messages"] = [
    { id: "user", role: "user", content: [{ kind: "text", text: "Inspect" }] },
    { id: "first", role: "assistant", content: [], calls: [call("1", "store"), call("2", "web_search")] },
  ]
  assert.equal(workStatus(messages, false), undefined)
  assert.equal(workStatus([messages[0]!], true), "Thinking…")
  assert.equal(workStatus(messages, true), "Saving…")
  assert.equal(workStatus([...messages, result("1")], true), "Searching the web…")
  assert.equal(workStatus([...messages, result("1"), result("2")], true), "Thinking…")
  assert.equal(workStatus([...messages, result("1"), result("2"), { id: "next", role: "assistant", content: [], calls: [call("3", "exec")] }], true), "Working on the computer…")
  assert.equal(workStatus([...messages, result("1"), result("2"), { id: "odd", role: "assistant", content: [], calls: [call("4", "mystery")] }], true), "Working…")
})

test("tool activity distinguishes completion, failure and a stopped invocation", () => {
  const invocation = call("1")
  assert.equal(callState(invocation, undefined, true), "running")
  assert.equal(callState(invocation, undefined, false), "incomplete")
  assert.equal(callState(invocation, result("1"), false), "returned")
  assert.equal(callState(invocation, result("1", '{"error":"invalid argument"}'), true), "failed")
  const receipt = result("1", '{"invocation":"1","status":"running"}')
  assert.equal(callState(invocation, receipt, true), "running")
  assert.equal(callState(invocation, receipt, false), "incomplete")
})

test("a session chip stays visible while the tool work around it does not", () => {
  const messages: WireConversation["messages"] = [
    { id: "first", role: "assistant", content: [], calls: [call("1")] },
    { id: "launch", role: "user", source: "machine", content: [], session: { sessid: "a".repeat(64), head: "b".repeat(64), name: "conversation", kind: "task", status: "waiting", busy: false } },
    { id: "second", role: "assistant", content: [], calls: [call("2")] },
  ]
  assert.deepEqual(feedRows(messages).map(row => [row.kind, row.id]), [["message", "launch"]])
})

test("every entry of the feed stands at its own time: a chip that begins a day is under that day's label, never before it", () => {
  const session = { sessid: "a".repeat(64), head: "b".repeat(64), name: "voice", kind: "voice" as const, status: "terminal" as const, busy: false, began: "2026-03-02T12:10:00.000Z", ended: "2026-03-02T12:12:00.000Z" }
  const messages: WireConversation["messages"] = [
    { id: "evening", role: "user", content: [{ kind: "text", text: "Good night" }], time: "2026-03-01T12:00:00.000Z" },
    // Midday times, so the days are the same in every time zone a test runs in.
    // The chip carries the clock of the last observation before it, which was the evening's; its own beginning is the next day.
    { id: "call", role: "user", source: "machine", content: [], session, time: "2026-03-01T12:00:05.000Z" },
    { id: "morning", role: "user", content: [{ kind: "text", text: "Good morning" }], time: "2026-03-02T13:00:00.000Z" },
  ]
  const rows = feedRows(messages, new Date("2026-03-02T14:00:00.000Z"))
  assert.deepEqual(rows.map(row => row.kind === "day" ? `day:${row.label}` : row.id), ["day:Yesterday", "evening", "day:Today", "call", "morning"])
  assert.equal(rows.find(row => row.kind === "message" && row.id === "call")?.kind === "message" && (rows.find(row => row.id === "call") as { time?: string }).time, session.began, "and its stamp is its own beginning")
})

test("a session's work reads as plain words, one line per call under the day it happened, never a field of JSON", () => {
  const messages: WireConversation["messages"] = [
    { id: "user", role: "user", content: [{ kind: "text", text: "Look at the clip" }] },
    { id: "first", role: "assistant", time: "2026-09-15T16:09:29.000Z", content: [{ kind: "text", text: "extracting frames" }],
      calls: [{ ...call("1", "exec"), args: { command: "ffmpeg -i video.mp4 -frames:v 1 frame0.jpg" } }, { ...call("2", "read_file"), args: { path: "frame_4s.jpg" } }] },
    result("1", JSON.stringify({ exitCode: 0, stdout: "frame0.jpg\n", stderr: "" })),
    result("2", JSON.stringify({ invocation: "2", error: "filesystem value does not stand: frame_4s.jpg" })),
    { id: "second", role: "assistant", time: "2026-09-15T16:10:00.000Z", content: [], calls: [{ ...call("3", "web_search"), args: { query: "AI agents news" } }, { ...call("4", "timer"), args: { op: "set", at: "2026-09-17T09:00:00+03:00", action: { kind: "input", value: "x" } } }] },
    { id: "final", role: "assistant", content: [{ kind: "text", text: "A dog on a board." }] },
  ]
  const lines = streamRows(messages, true, new Date("2026-09-15T16:30:00.000Z")).filter(row => row.kind !== "message")
  assert.deepEqual(lines.map(line => line.kind === "day" ? `day:${line.label}` : line.kind === "note" ? `note:${line.text}` : line.kind === "call" ? `${line.state}:${line.text}` : ""),
    ["day:Today", "note:extracting frames", "returned:Ran a command: ffmpeg -i video.mp4 -frames:v 1 frame0.jpg", "failed:Read frame_4s.jpg", "running:Searched the web for “AI agents news”", `running:Set a reminder for ${new Date("2026-09-17T09:00:00+03:00").toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`],
    "one day separator, the step's own note, then a line per call in order; words alone are the reply, not activity")
  const calls = lines.filter((line): line is Extract<typeof line, { kind: "call" }> => line.kind === "call")
  assert.equal(calls[0]!.detail, "Done: frame0.jpg")
  assert.match(calls[1]!.detail!, /^Failed: filesystem value does not stand/)
  assert.equal(calls[2]!.detail, "Working…")
  assert.ok(calls.every(line => !/[{}\[\]"]/.test(line.text)), "no field of JSON reaches the person")
  assert.equal(streamRows(messages, false).flatMap(line => line.kind === "call" ? [line] : []).at(-1)!.state, "incomplete")
  assert.equal(callWords("web_fetch", { url: "https://example.com/news/today" }), "Read a page at example.com/news/today")
  assert.equal(callWords("some_new_tool", {}), "Used some new tool")
})

test("a session's own pane reads as its work: what it said stands as the feed shows it, and between those a line per thing it did with the step's note", () => {
  const messages: WireConversation["messages"] = [
    { id: "asked", role: "user", content: [{ kind: "text", text: "Find flights to Lisbon" }] },
    { id: "step", role: "assistant", content: [{ kind: "text", text: "Looking at two airlines." }], calls: [{ ...call("1", "web_search"), args: { query: "flights to Lisbon" } }, call("2", "web_fetch")] },
    result("1", JSON.stringify({ results: [1, 2, 3] })), result("2", JSON.stringify({ error: "the page refused the request" })),
    { id: "machine", role: "user", source: "machine", content: [{ kind: "text", text: "observation" }] },
    { id: "answer", role: "assistant", content: [{ kind: "text", text: "Two morning flights." }] },
  ]
  const rows = streamRows(messages, false)
  assert.deepEqual(rows.map(row => [row.kind, row.id]), [["message", "asked"], ["note", "step:note"], ["call", "1"], ["call", "2"], ["message", "answer"]])
  const lines = rows.flatMap(row => row.kind === "call" ? [row] : [])
  assert.equal(lines[0]!.text, "Searched the web for “flights to Lisbon”")
  assert.equal(lines[0]!.detail, "3 results")
  assert.equal(lines[1]!.state, "failed", "a failure says so at once")
  assert.deepEqual(feedRows(messages).map(row => row.id), ["asked", "answer"], "the chat's feed still hides the work")
  assert.equal(callWords("interrupt", {}), "Stopped a task")
})

test("a session says what it is at in a person's words, and how it ended once it has", () => {
  assert.equal(doingWords({ busy: true, doing: "calling web_search" }), "Searching the web…")
  assert.equal(doingWords({ busy: true, doing: "calling browser_click, browser_type" }), "Looking at a web page…")
  assert.equal(doingWords({ busy: true, doing: "Comparing the two fares" }), "Working…")
  assert.equal(doingWords({ busy: false }), "Waiting for you")
  assert.equal(doingWords({ busy: false, doing: "calling web_search" }), "Waiting for you", "a historical operation is not running")
  assert.equal(sessionStanding({ status: "ready", busy: false, doing: "calling compact-summary" }), "Paused")
  assert.equal(sessionStanding({ status: "ready", busy: true, doing: "finishing" }), "Finishing up…")
  assert.equal(sessionStanding({ status: "ready", busy: true, doing: "calling web_fetch" }), "Working…")
  assert.equal(sessionStanding({ status: "terminal", busy: false }, "2:10"), "Ended · 2:10")
  assert.equal(sessionStanding({ status: "terminal", busy: false }), "Ended", "the card and a session's pane read the same words with no span")
  assert.equal(sessionStanding({ status: "terminal", busy: false, cancelled: true }, "0:40"), "Stopped", "an interrupted session never reads as one that ended with a result")
  // Phone tape 2026-09-20T00:22-00:25Z: a task whose generation had failed stood as "Ended · 2:59", as a success does.
  assert.equal(sessionStanding({ status: "terminal", busy: false, failed: true }, "2:59"), "Failed · 2:59", "a failed session never reads as one that ended with a result")
  assert.equal(sessionStanding({ status: "terminal", busy: false, failed: true }), "Failed")
  assert.equal(sessionStanding({ status: "ready", busy: true, failed: true }), "Working…", "an open session says what it is at, whatever the flags")
})

test("a call's transcript shows every word Berry said, beside a tool call too, where a chat keeps such words out as the step's note", () => {
  const messages: WireConversation["messages"] = [
    { id: "asked", role: "user", content: [{ kind: "text", text: "Find the news about agents." }] },
    { id: "spoken", role: "assistant", content: [{ kind: "text", text: "Looking for the news." }], calls: [call("1", "task")] },
    result("1", JSON.stringify({ sessid: "sha256:aa" })),
    { id: "silent", role: "assistant", content: [] },
    { id: "answer", role: "assistant", content: [{ kind: "text", text: "Here is what came back." }] },
  ]
  assert.deepEqual(feedRows(messages).map(row => row.id), ["asked", "answer"], "a chat's feed keeps words beside a call out")
  assert.deepEqual(feedRows(messages, new Date(), true).map(row => row.id), ["asked", "spoken", "answer"], "a call's transcript shows what was said aloud, and never an empty turn or a receipt")
})
