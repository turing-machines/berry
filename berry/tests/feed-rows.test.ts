import assert from "node:assert/strict"
import test from "node:test"
import { callState, feedRows, type ToolCall, type ToolResult } from "../clients/app/src/feed-rows.ts"
import type { WireConversation } from "../server/wire.ts"

const call = (id: string, tool = "load"): ToolCall => ({ id, tool, args: {}, request: "a".repeat(64), target: "b".repeat(64), argument: "c".repeat(64) })
const result = (id: string, text = "done"): ToolResult & { id: string } => ({ role: "tool", id: `receipt-${id}`, call: id, address: "d".repeat(64), content: [{ kind: "text", text }] })

test("adjacent tool calls share a stable disclosure across receipts without crossing visible content", () => {
  const messages: WireConversation["messages"] = [
    { id: "user", role: "user", content: [{ kind: "text", text: "Inspect" }] },
    { id: "first", role: "assistant", content: [], calls: [call("1"), call("2", "browser")] },
    result("1"), result("2"),
    { id: "second", role: "assistant", content: [], calls: [call("3", "read_file")] },
    { id: "machine", role: "user", source: "machine", content: [{ kind: "text", text: "observation" }] },
    { id: "answer", role: "assistant", content: [{ kind: "text", text: "Found it" }], calls: [call("4")] },
    { id: "media", role: "assistant", content: [], media: [{ kind: "data", address: "e".repeat(64), mediaType: "image/png" }] },
  ]
  const rows = feedRows(messages)
  assert.deepEqual(rows.map(row => [row.kind, row.id]), [["message", "user"], ["calls", "1"], ["message", "answer"], ["calls", "4"], ["message", "media"]])
  assert.deepEqual(rows[1]?.kind === "calls" && rows[1].calls.map(call => call.id), ["1", "2", "3"])
  assert.equal(feedRows(messages.slice(0, 2))[1]?.id, rows[1]?.id)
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

test("a session chip remains a visible stable boundary between tool groups", () => {
  const messages: WireConversation["messages"] = [
    { id: "first", role: "assistant", content: [], calls: [call("1")] },
    { id: "launch", role: "user", source: "machine", content: [], session: { sessid: "a".repeat(64), head: "b".repeat(64), name: "conversation", status: "waiting", busy: false } },
    { id: "second", role: "assistant", content: [], calls: [call("2")] },
  ]
  assert.deepEqual(feedRows(messages).map(row => [row.kind, row.id]), [["calls", "1"], ["message", "launch"], ["calls", "2"]])
})
