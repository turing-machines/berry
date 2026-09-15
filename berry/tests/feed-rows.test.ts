import assert from "node:assert/strict"
import test from "node:test"
import { activitySteps, callState, feedRows, isWorkingFragment, workStatus, type ToolCall, type ToolResult } from "../clients/app/src/feed-rows.ts"
import type { WireConversation } from "../server/wire.ts"

const call = (id: string, tool = "load"): ToolCall => ({ id, tool, args: {}, request: "a".repeat(64), target: "b".repeat(64), argument: "c".repeat(64) })
const result = (id: string, text = "done"): ToolResult & { id: string } => ({ role: "tool", id: `receipt-${id}`, call: id, address: "d".repeat(64), content: [{ kind: "text", text }] })

test("the feed carries visible messages only: tool work and machine observations never enter it", () => {
  const messages: WireConversation["messages"] = [
    { id: "user", role: "user", content: [{ kind: "text", text: "Inspect" }] },
    { id: "first", role: "assistant", content: [], calls: [call("1"), call("2", "browser")] },
    result("1"), result("2"),
    { id: "second", role: "assistant", content: [], calls: [call("3", "read_file")] },
    { id: "machine", role: "user", source: "machine", content: [{ kind: "text", text: "observation" }] },
    { id: "answer", role: "assistant", content: [{ kind: "text", text: "Found it" }], calls: [call("4")] },
    { id: "media", role: "assistant", content: [], media: [{ kind: "data", address: "e".repeat(64), mediaType: "image/png" }] },
  ]
  assert.deepEqual(feedRows(messages).map(row => [row.kind, row.id]), [["message", "user"], ["message", "answer"], ["message", "media"]])
})

test("words beside tool calls that begin mid-sentence are hidden working, never a reply in the feed", () => {
  const messages: WireConversation["messages"] = [
    { id: "tail", role: "assistant", content: [{ kind: "text", text: "available." }], calls: [call("1", "exec")] },
    { id: "said", role: "assistant", content: [{ kind: "text", text: "On it. Let me read the file." }], calls: [call("2", "read_file")] },
    { id: "reply", role: "assistant", content: [{ kind: "text", text: "the summary is short." }] },
  ]
  assert.deepEqual(feedRows(messages).map(row => row.id), ["said", "reply"], "a fragment beside calls is skipped; a sentence beside calls and a plain reply stay")
  assert.equal(isWorkingFragment(messages[0]!), true)
  assert.equal(isWorkingFragment(messages[2]!), false, "words without calls are a reply however they begin")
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
    { id: "launch", role: "user", source: "machine", content: [], session: { sessid: "a".repeat(64), head: "b".repeat(64), name: "conversation", status: "waiting", busy: false } },
    { id: "second", role: "assistant", content: [], calls: [call("2")] },
  ]
  assert.deepEqual(feedRows(messages).map(row => [row.kind, row.id]), [["message", "launch"]])
})

test("the activity log lists every step the feed hides: its calls in order, their outcome and a short receipt", () => {
  const messages: WireConversation["messages"] = [
    { id: "user", role: "user", content: [{ kind: "text", text: "Look at the clip" }] },
    { id: "first", role: "assistant", time: "2026-09-15T16:09:29.000Z", content: [{ kind: "text", text: "extracting frames" }], calls: [call("1", "exec"), call("2", "read_file")] },
    result("1", JSON.stringify({ exitCode: 0, stdout: "frame0.jpg" })),
    result("2", JSON.stringify({ invocation: "2", error: "filesystem value does not stand: frame_4s.jpg" })),
    { id: "second", role: "assistant", content: [], calls: [call("3", "exec")] },
    { id: "final", role: "assistant", content: [{ kind: "text", text: "A dog on a board." }] },
  ]
  const steps = activitySteps(messages, true)
  assert.deepEqual(steps.map(step => step.id), ["first", "second"], "a generation with calls is a step; words alone are the reply, not a step")
  assert.equal(steps[0]!.time, "2026-09-15T16:09:29.000Z")
  assert.equal(steps[0]!.words, "extracting frames")
  assert.deepEqual(steps[0]!.calls.map(item => [item.tool, item.state]), [["exec", "returned"], ["read_file", "failed"]])
  assert.match(steps[0]!.calls[0]!.result!, /frame0\.jpg/)
  assert.deepEqual(steps[1]!.calls.map(item => [item.tool, item.state]), [["exec", "running"]], "a call without a receipt runs while the machine is busy")
  assert.equal(activitySteps(messages, false)[1]!.calls[0]!.state, "incomplete")
})
