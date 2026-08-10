import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { decodeMessage } from "../../core/message.ts"
import type { WindowMessage } from "../../ports/model.ts"
import { renderResult } from "../../mmi/result-render.ts"
import { DeltaFold, wireMessages, wireRequest } from "../../adapters/model/openai-wire.ts"
import type { WireChunk } from "../../adapters/model/openai-wire.ts"
import { openRouterLead } from "../../adapters/model/openrouter/chat.ts"

const provenance = { kind: "machine", data: null }
const wm = (payload: JsonValue, parents: readonly BlockId[] = []): WindowMessage => {
  const block = Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })
  const message = decodeMessage(block.payload)
  if (message.role === "tool_call") return { id: block.id, message }
  if (message.role === "tool_result") return { id: block.id, message, rendered: renderResult(() => undefined, message) }
  return { id: block.id, message, projected: message.parts }
}

const context = (window: readonly WindowMessage[], carry: JsonValue | null = null) => ({
  system: [{ kind: "text", text: "identity" } as const],
  window,
  brief: "the brief",
  tools: [],
  carry,
})

test("§10.16 one pass reconstructs as one assistant message; results follow in call order under Berry ids", () => {
  const user = wm({ role: "user", parts: [{ kind: "text", text: "do two things" }] })
  const assistant = wm({ role: "assistant", parts: [{ kind: "text", text: "doing both" }] })
  const callA = wm({ role: "tool_call", tool: "sys_read", input: { address: { ref: "a" } }, targets: {} })
  const callB = wm({ role: "tool_call", tool: "search", input: { q: "x" }, targets: {} })
  const resultA = wm({ role: "tool_result", call: callA.id, status: "ok" }, [callA.id])
  const resultB = wm({ role: "tool_result", call: callB.id, status: "fault", fault: { code: "nope" } }, [callB.id])
  const wire = wireMessages(context([user, assistant, callA, callB, resultA, resultB]))
  assert.deepEqual(wire.map((m) => m.role), ["system", "user", "assistant", "tool", "tool", "system"])
  const pass = wire[2]!
  assert.equal(pass.content, "doing both")
  assert.deepEqual(pass.tool_calls?.map((c) => c.id), [callA.id, callB.id])
  assert.equal(wire[3]?.tool_call_id, resultA.message.role === "tool_result" ? resultA.message.call : "")
  assert.equal(wire[4]?.tool_call_id, callB.id)
  assert.equal(wire[5]?.content, "the brief") // §10.14: the transient tail closes the window
})

test("§14.6 only tool and input render back — targets and faults never reach the wire as call data", () => {
  const inert = wm({ role: "tool_call", tool: "sys_read", input: { address: "garbled" }, targets: null, fault: { code: "address_invalid" } })
  const wire = wireMessages(context([inert]))
  const assistant = wire.find((m) => m.role === "assistant")
  assert.ok(assistant?.tool_calls !== undefined)
  assert.equal(assistant.tool_calls[0]?.function.arguments, JSON.stringify({ address: "garbled" }))
  assert.ok(!JSON.stringify(assistant).includes("targets"))
})

test("§10.15/§10.16 the carry returns on the pass's own assistant message", () => {
  const assistant = wm({ role: "assistant", parts: [{ kind: "text", text: "planning" }] })
  const call = wm({ role: "tool_call", tool: "search", input: {}, targets: {} })
  const wire = wireMessages(context([assistant, call], { reasoning: "the plan" }))
  const pass = wire.find((m) => m.role === "assistant")
  assert.deepEqual(pass?.reasoning, { reasoning: "the plan" })
})

const contentChunk = (content: string): WireChunk => ({ choices: [{ delta: { content } }] })

test("§10.17 exactly two transforms: opening newlines drop and one stray reasoning marker scrubs", () => {
  const fold = new DeltaFold(openRouterLead)
  const first = fold.chunk(contentChunk("\n\n</think>\nHello"))
  assert.deepEqual(first, [{ kind: "text", delta: "Hello" }])
  const later = fold.chunk(contentChunk(" world </think> stays"))
  assert.deepEqual(later, [{ kind: "text", delta: " world </think> stays" }]) // nothing else is ever touched
})

test("§10.17 a marker split across deltas still scrubs once", () => {
  const fold = new DeltaFold(openRouterLead)
  assert.deepEqual(fold.chunk(contentChunk("</thi")), [])
  assert.deepEqual(fold.chunk(contentChunk("nk>Hey")), [{ kind: "text", delta: "Hey" }])
})

test("§10.17 a lead held at stream end flushes as text — a swallowed lead would report a real stream as empty", () => {
  const fold = new DeltaFold(openRouterLead)
  assert.deepEqual(fold.chunk(contentChunk("<tool_call")), []) // held: could still become a marker
  const tail = fold.end()
  assert.deepEqual(tail, [
    { kind: "text", delta: "<tool_call" },
    { kind: "end", carry: null },
  ])
  assert.equal(fold.shape().textChars, 10) // the shape names what the stream carried
})

test("§10.17 the marker is a class, not a listed pair: a vendor-namespaced think tag scrubs, other tags pass whole", () => {
  const fold = new DeltaFold(openRouterLead) // the live tape's exact residue: minimax closes its reasoning into content
  assert.deepEqual(fold.chunk(contentChunk("</mm:th")), [])
  assert.deepEqual(fold.chunk(contentChunk("ink>The answer")), [{ kind: "text", delta: "The answer" }])
  const thinking = new DeltaFold(openRouterLead)
  assert.deepEqual(thinking.chunk(contentChunk("<thinking>After a look")), [{ kind: "text", delta: "After a look" }])
  const notMarker = new DeltaFold(openRouterLead)
  assert.deepEqual(notMarker.chunk(contentChunk("<div")), []) // held while it could still be a marker
  assert.deepEqual(notMarker.chunk(contentChunk(">hello")), [{ kind: "text", delta: "<div>hello" }]) // flushed whole, nothing lost
})

test("§17.1 the absorbers are OpenRouter's alone: the plain dialect fold opens verbatim, newlines and tags included", () => {
  const fold = new DeltaFold()
  assert.deepEqual(fold.chunk(contentChunk("\n\n</think>\nHello")), [{ kind: "text", delta: "\n\n</think>\nHello" }])
  const held = new DeltaFold()
  assert.deepEqual(held.chunk(contentChunk("<div")), [{ kind: "text", delta: "<div" }]) // nothing is ever held on a clean stream
})

test("§10.9-events reasoning accumulates as volume and returns whole as the carry", () => {
  const fold = new DeltaFold()
  assert.deepEqual(fold.chunk({ choices: [{ delta: { reasoning: "step one, " } }] }), [{ kind: "reasoning", volume: 10 }])
  assert.deepEqual(fold.chunk({ choices: [{ delta: { reasoning: "step two" } }] }), [{ kind: "reasoning", volume: 18 }])
  assert.deepEqual(fold.end(), [{ kind: "end", carry: { reasoning: "step one, step two" } }])
})

test("tool_call deltas become call fragments correlated by index", () => {
  const fold = new DeltaFold()
  const events = fold.chunk({
    choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "sys_read", arguments: '{"address":' } }] } }],
  })
  assert.deepEqual(events, [{ kind: "call", index: 0, tool: "sys_read", inputDelta: '{"address":' }])
  const more = fold.chunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] })
  assert.deepEqual(more, [{ kind: "call", index: 0, tool: "", inputDelta: '"x"}' }])
})

test("§10.18 params tune, never re-aim: machine-owned wire keys drop from a model-authored config", () => {
  const context = {
    system: [{ kind: "text", text: "sys" }] as const,
    window: [] as const,
    brief: "brief",
    tools: [{ name: "echo", description: "d", input: { type: "object" } }] as const,
    carry: null,
    notices: [] as const,
  }
  const request = wireRequest(
    {
      model: { provider: "openrouter", model: "x/y" },
      params: {
        temperature: 0.2, // sampling tunes
        stream: false, // would break the fold — dropped
        messages: [{ role: "user", content: "injected" }], // would replace the composed context — dropped
        model: "attacker/expensive", // would redirect spend — dropped
        tools: [], // would hide the projected table — dropped
      },
    },
    context as never,
  )
  assert.equal(request.body["temperature"], 0.2)
  assert.equal(request.body["stream"], true)
  assert.equal(request.body["model"], "x/y")
  assert.equal(request.body["messages"], request.messages)
  assert.deepEqual(request.body["tools"], request.tools)
})
