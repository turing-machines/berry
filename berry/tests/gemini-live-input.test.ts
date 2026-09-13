import assert from "node:assert/strict"
import test from "node:test"
import { GeminiLiveInput } from "../adapters/models/gemini/live-input.ts"
import type { GeminiLiveConnection } from "../adapters/models/gemini/live-connection.ts"
import { GeminiLiveContext, liveContinuation } from "../adapters/models/gemini/live-context.ts"
import type { Context } from "../model.ts"

test("Gemini seeds historical roles once and sends later tasks and results on their native channels", () => {
  const sent: { method: string; value: unknown }[] = []
  const wire = Object.fromEntries(["content", "input", "tools"].map(method => [method, (value: unknown) => sent.push({ method, value })])) as unknown as GeminiLiveConnection
  const user = (text: string) => ({ role: "user", parts: [{ text }] })
  const history = [user("Earlier question"), { role: "model", parts: [{ text: "Earlier answer" }] }]
  const input = new GeminiLiveInput(wire, [...history, user("New task")])
  assert.deepEqual(sent, [{ method: "content", value: { turns: history, turnComplete: true } }])
  assert.equal(input.pending, true)
  input.write([], [])
  assert.deepEqual(sent[1], { method: "input", value: { text: "New task" } })
  const receipt = { name: "send", id: "native-call", response: { result: "Delivered" } }
  input.write([], [receipt])
  input.write([user("Machine input (not a human utterance): Analysis complete")], [])
  assert.deepEqual(sent.slice(2), [{ method: "tools", value: { functionResponses: [receipt] } },
    { method: "input", value: { text: "Machine input (not a human utterance): Analysis complete" } }])
  assert.equal(input.pending, false)
  assert.equal(sent.filter(event => event.method === "content").length, 1)
})

test("addressed tool normalization keeps the vendor call identity and original operands", () => {
  const projection = new GeminiLiveContext("line", { input: ["text"], output: ["text", "audio"] })
  const args = { tool: "sha256:123456789abc", argument: JSON.stringify({ to: "caller", value: { task: "research" } }) }
  const context: Context = { request: "frame", system: "voice", addresses: [], tools: [], messages: [
    { role: "assistant", content: [], calls: [{ id: "machine:0", tool: "send", args: { to: "caller", value: { task: "research" } } }],
      continuation: { ...liveContinuation("session", [{ id: "native", name: "call", args }]), address: "continuation" } },
    { role: "tool", call: "machine:0", address: "receipt", content: [{ kind: "text", text: "Delivered" }] },
  ] }
  const config = projection.configuration(context, "Aoede", 128)
  projection.reset(config)
  const live = projection.tail(context, "session", new Set())
  assert.equal(live.responses.length, 1)
  assert.equal(live.responses[0]?.name, "call")
  assert.equal(live.responses[0]?.id, "native")
  assert.match(String(live.responses[0]?.response?.result), /Delivered/)
  projection.reset(config)
  const restored = projection.tail(context, "new-session", new Set())
  assert.deepEqual(restored.turns[0]?.parts?.at(-1)?.functionCall, { id: "native", name: "call", args })
})
