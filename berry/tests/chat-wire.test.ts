import { test } from "node:test"
import assert from "node:assert/strict"
import type { Json } from "../tape/hash.ts"
import type { Context } from "../processor/compile.ts"
import { foldStream, readCompletion, wireMessages, wireTools } from "../adapters/chat-wire.ts"

const context = (messages: Context["messages"], system = "sys"): Context => ({ system, tools: [], messages, handles: new Map(), size: 0 })

test("the dialect pairs by adjacency: a call and its result ride as tool_calls/tool with the compile's id in the wire's alphabet; the system text leads", () => {
  const wire = wireMessages(
    context([
      { role: "user", blocks: [{ type: "text", text: "[#aaaaaaaaaaaa] hi" }] },
      { role: "assistant", blocks: [{ type: "text", text: "[#bbbbbbbbbbbb] looking" }, { type: "tool_use", id: "#bbbbbbbbbbbb:0", name: "date", input: {} }] },
      { role: "tool", blocks: [{ type: "tool_result", tool_use_id: "#bbbbbbbbbbbb:0", content: "[#cccccccccccc] {\"now\":\"x\"}" }] },
    ]),
  )
  assert.deepEqual(wire[0], { role: "system", content: "sys" })
  assert.deepEqual(wire[1], { role: "user", content: "[#aaaaaaaaaaaa] hi" })
  assert.deepEqual(wire[2], { role: "assistant", content: "[#bbbbbbbbbbbb] looking", tool_calls: [{ id: "call_bbbbbbbbbbbb_0", type: "function", function: { name: "date", arguments: "{}" } }] })
  assert.deepEqual(wire[3], { role: "tool", tool_call_id: "call_bbbbbbbbbbbb_0", content: "[#cccccccccccc] {\"now\":\"x\"}" })
})

test("an unanswered call writes itself as the assistant's words (a closed call's frame is the child's first record); a result whose call is outside the window arrives as a user message", () => {
  const frame = wireMessages(context([{ role: "assistant", blocks: [{ type: "text", text: "[#bbbbbbbbbbbb] delegating" }, { type: "tool_use", id: "#bbbbbbbbbbbb:0", name: "call", input: { system: "child" } }] }], "child"))
  assert.deepEqual(frame[1], { role: "assistant", content: '[#bbbbbbbbbbbb] delegating\ncall {"system":"child"}' })
  const midPair = wireMessages(context([{ role: "tool", blocks: [{ type: "tool_result", tool_use_id: "#bbbbbbbbbbbb:0", content: "[#cccccccccccc] late" }] }]))
  assert.deepEqual(midPair[1], { role: "user", content: "[#cccccccccccc] late" })
})

test("readCompletion: tool calls are a halted turn with its bundle; length is a trap leading with { fault: max_tokens }", () => {
  const calls = readCompletion({ choices: [{ message: { content: null, tool_calls: [{ id: "x", type: "function", function: { name: "tools/date", arguments: "{}" } }, { id: "y", type: "function", function: { name: "web-search", arguments: '{"query":"q"}' } }] }, finish_reason: "tool_calls" }] })
  assert.deepEqual(calls, { stop: "halt", content: [], calls: [{ tool: "date", args: {} }, { tool: "web-search", args: { query: "q" } }] })
  const one = readCompletion({ choices: [{ message: { content: "words", tool_calls: [{ type: "function", function: { name: "date", arguments: "not json" } }] }, finish_reason: "tool_calls" }] })
  assert.deepEqual(one, { stop: "halt", content: [{ kind: "text", text: "words" }], call: { tool: "date", args: "not json" } })
  const cut = readCompletion({ choices: [{ message: { content: "half" }, finish_reason: "length" }] })
  assert.deepEqual(cut, { stop: "trap", content: [{ kind: "json", value: { fault: "max_tokens" } }, { kind: "text", text: "half" }] })
  assert.deepEqual(readCompletion({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), { stop: "halt", content: [{ kind: "text", text: "ok" }] })
})

test("the stream fold assembles the one payload and strips a streamed handle column before the first delta reaches the watch", async () => {
  const chunks = async function* (): AsyncIterable<Json> {
    yield { choices: [{ delta: { role: "assistant", content: "[#abc" } }] }
    yield { choices: [{ delta: { content: "defabcdef]" } }] }
    yield { choices: [{ delta: { content: "\nhello" } }] }
    yield { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "da", arguments: "{" } }] } }] }
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "te", arguments: "}" } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 1 } }
  }
  const heard: string[] = []
  const { payload } = await foldStream(chunks(), (event) => void (event.kind === "delta" && heard.push(event.text)))
  assert.deepEqual(heard, ["hello"])
  assert.deepEqual(readCompletion(payload), { stop: "halt", content: [{ kind: "text", text: "hello" }], call: { tool: "date", args: {} } })
  assert.deepEqual(wireTools([{ name: "date", description: "d", parameters: { type: "object" } }]), [{ type: "function", function: { name: "date", description: "d", parameters: { type: "object" } } }])
})
