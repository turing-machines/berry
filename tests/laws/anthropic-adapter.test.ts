import { test } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { decodeMessage } from "../../core/message.ts"
import { isFault } from "../../core/fault.ts"
import type { ModelContext, ModelEvent, WindowMessage } from "../../ports/model.ts"
import { MODEL_MEDIA_UNSUPPORTED, MODEL_REJECTED } from "../../ports/model.ts"
import { renderResult } from "../../mmi/result-render.ts"
import type { AnthropicEvent } from "../../adapters/model/anthropic/chat.ts"
import { AnthropicChat, AnthropicFold, anthropicMessages, anthropicRequest } from "../../adapters/model/anthropic/chat.ts"
import { loadCatalogDir } from "../../adapters/model/catalog.ts"

/** THE ANTHROPIC DIALECT (§10.17): the Messages API render and fold —
 * the SDK is transport only, so every absorber (adjacency, role
 * merging, the leading user turn, required max_tokens, thinking as
 * carry) is witnessed against scripted events here. */

const provenance = { kind: "machine", data: null }
const wm = (payload: JsonValue, parents: readonly BlockId[] = []): WindowMessage => {
  const block = Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })
  const message = decodeMessage(block.payload)
  if (message.role === "tool_call") return { id: block.id, message }
  if (message.role === "tool_result") return { id: block.id, message, rendered: renderResult(() => undefined, message) }
  return { id: block.id, message, projected: message.parts }
}

const context = (window: readonly WindowMessage[], carry: JsonValue | null = null): ModelContext => ({
  system: [{ kind: "text", text: "identity" } as const],
  window,
  brief: "the brief",
  tools: [],
  carry,
})

const config = { model: { provider: "anthropic", model: "claude-sonnet-5" } }

test("§10.16 the render: one assistant turn per pass, results adjacent in ONE user turn, roles merged, the brief the transient tail", () => {
  const user = wm({ role: "user", parts: [{ kind: "text", text: "go" }] })
  const speak = wm({ role: "assistant", parts: [{ kind: "text", text: "working" }] })
  const callA = wm({ role: "tool_call", tool: "bash", input: { command: "ls" }, targets: {} })
  const callB = wm({ role: "tool_call", tool: "read", input: {}, targets: {} })
  const resultA = wm({ role: "tool_result", call: callA.id, status: "ok" }, [callA.id])
  const resultB = wm({ role: "tool_result", call: callB.id, status: "ok" }, [callB.id])
  const messages = anthropicMessages(context([user, speak, callA, callB, resultA, resultB]))
  assert.deepEqual(
    messages.map((m) => m.role),
    ["user", "assistant", "user"],
    "text + parallel batch is ONE assistant turn; both results and the brief merge into ONE following user turn",
  )
  const assistant = messages[1]
  assert.ok(assistant !== undefined)
  assert.deepEqual(
    assistant.content.map((b) => b["type"]),
    ["text", "tool_use", "tool_use"],
  )
  const tail = messages[2]
  assert.ok(tail !== undefined)
  assert.deepEqual(
    tail.content.map((b) => b["type"]),
    ["tool_result", "tool_result", "text"],
    "adjacency holds and the brief rides the same user turn — never a refused consecutive role",
  )
  // §10.16: correlation is the digest hex on both sides.
  const use = assistant.content[1] as { id?: string }
  const res = tail.content[0] as { tool_use_id?: string }
  assert.equal(res.tool_use_id, use.id)
  assert.ok(typeof use.id === "string" && use.id.length === 64 && /^[a-f0-9]+$/.test(use.id))
})

test("the leading turn is the user's — a window opening mid-run gains one machine-named line, never a vendor 400", () => {
  const speak = wm({ role: "assistant", parts: [{ kind: "text", text: "already talking" }] })
  const messages = anthropicMessages(context([speak]))
  assert.equal(messages[0]?.role, "user")
  assert.ok(JSON.stringify(messages[0]?.content).includes("window opens"))
})

test("§10.15 the carry returns at the HEAD of the pass's own assistant turn — thinking precedes text, exactly as streamed", () => {
  const speak = wm({ role: "assistant", parts: [{ kind: "text", text: "continuing" }] })
  const carry = { thinking_blocks: [{ type: "thinking", thinking: "held thought", signature: "sig==" }] }
  const messages = anthropicMessages(context([speak], carry))
  const assistant = messages.find((m) => m.role === "assistant")
  assert.ok(assistant !== undefined)
  assert.equal(assistant.content[0]?.["type"], "thinking")
  assert.equal((assistant.content[0] as { signature?: string }).signature, "sig==", "the signature rides verbatim — signed provider state is never re-derived")
})

test("§10.18 the params fence and the required max_tokens: machine-owned keys drop, the user's cap wins, the card's limit fills, a floor stands", () => {
  const base = context([wm({ role: "user", parts: [{ kind: "text", text: "go" }] })])
  const tuned = anthropicRequest(
    { ...config, params: { temperature: 0.3, max_tokens: 999, model: "attacker", messages: [], system: "injected", tools: [], stream: false } },
    base,
    64_000,
  )
  assert.equal(tuned["temperature"], 0.3)
  assert.equal(tuned["max_tokens"], 999, "the user's cap rides")
  assert.equal(tuned["model"], "claude-sonnet-5")
  assert.equal(tuned["system"], "identity")
  assert.equal(tuned["stream"], true)
  assert.ok(Array.isArray(tuned["messages"]) && (tuned["messages"] as unknown[]).length === 1)
  assert.equal(anthropicRequest(config, base, 64_000)["max_tokens"], 64_000, "the card's stated output limit fills in")
  assert.equal(anthropicRequest(config, base, undefined)["max_tokens"], 8192, "a cardless model keeps the floor — the dialect requires a number")
})

test("§10.5 media: images and PDFs ride as blocks; audio refuses before any request with the carried set stated", () => {
  const seeing = wm({ role: "user", parts: [{ kind: "text", text: "look" }] })
  const withImage: WindowMessage = { ...seeing, projected: [{ kind: "text", text: "look" }, { kind: "media", mediaType: "image/png", data: "aGk=" }] } as WindowMessage
  const messages = anthropicMessages(context([withImage]))
  assert.equal(messages[0]?.content[1]?.["type"], "image")
  const withAudio: WindowMessage = { ...seeing, projected: [{ kind: "media", mediaType: "audio/mpeg", data: "aGk=" }] } as WindowMessage
  try {
    anthropicMessages(context([withAudio]))
    assert.fail("must refuse")
  } catch (thrown) {
    assert.ok(isFault(thrown) && thrown.fault.code === MODEL_MEDIA_UNSUPPORTED)
  }
})

test("the fold: block-indexed stream to the port's alphabet — text, calls (a no-argument call still assembles), thinking as tick + carry, usage whole", () => {
  const fold = new AnthropicFold()
  const events: ModelEvent[] = []
  const feed = (chunks: readonly Parameters<AnthropicFold["chunk"]>[0][]): void => {
    for (const chunk of chunks) events.push(...fold.chunk(chunk))
  }
  feed([
    { type: "message_start", message: { usage: { input_tokens: 40, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "let me think this over" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig==" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "running it" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_x", name: "bash" } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"command":' } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"ls"}' } },
    { type: "content_block_stop", index: 2 },
    { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_y", name: "rest" } },
    { type: "content_block_stop", index: 3 },
    { type: "message_delta", delta: { type: "message_delta", stop_reason: "tool_use" }, usage: { output_tokens: 77 } },
    { type: "message_stop" },
  ])
  events.push(...fold.end())
  assert.ok(events.some((e) => e.kind === "reasoning"), "thinking ticks, never crosses as content")
  assert.deepEqual(events.filter((e) => e.kind === "text").map((e) => (e as { delta: string }).delta), ["running it"])
  const calls = events.filter((e) => e.kind === "call") as readonly Readonly<{ index: number; tool: string; inputDelta: string }>[]
  assert.equal(calls[0]?.tool, "bash")
  assert.equal(calls[1]?.tool, "", "continuation fragments carry no name — decode correlates by index")
  assert.equal(calls.filter((c) => c.index === 2).map((c) => c.inputDelta).join(""), '{"command":"ls"}')
  assert.deepEqual(calls.find((c) => c.index === 3)?.inputDelta, "{}", "a silent tool_use block closes as the empty object")
  const end = events.at(-1)
  assert.ok(end !== undefined && end.kind === "end")
  assert.deepEqual(end.usage, { input: 40, output: 77, reasoning: null })
  const carry = end.carry as { thinking_blocks?: readonly { type: string; thinking?: string; signature?: string }[] }
  assert.equal(carry.thinking_blocks?.[0]?.thinking, "let me think this over")
  assert.equal(carry.thinking_blocks?.[0]?.signature, "sig==", "the carry holds EXACTLY what the provider streamed")
})

test("the whole road: an injected opener streams scripted events and generate yields the fold's; a refusal classifies through the ONE shared classifier", async () => {
  const sheet = (await loadCatalogDir(fileURLToPath(new URL("../../catalog", import.meta.url)))).get("anthropic")
  assert.ok(sheet !== undefined, "the shipped catalog carries an anthropic sheet")
  const scripted: readonly AnthropicEvent[] = [
    { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
    { type: "message_delta", delta: { type: "message_delta" }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ]
  let seenBody: Readonly<{ [key: string]: unknown }> = {}
  const adapter = new AnthropicChat({
    apiKey: "test",
    sheet,
    open: async (body) => {
      seenBody = body
      return (async function* () {
        yield* scripted
      })()
    },
  })
  const events: ModelEvent[] = []
  for await (const event of adapter.generate(config, context([wm({ role: "user", parts: [{ kind: "text", text: "hi" }] })]), new AbortController().signal)) {
    events.push(event)
  }
  assert.equal(seenBody["max_tokens"], 64_000, "the sheet's output limit rode the request")
  assert.deepEqual(events.filter((e) => e.kind === "text").map((e) => (e as { delta: string }).delta), ["hello"])
  const end = events.at(-1)
  assert.ok(end !== undefined && end.kind === "end" && end.usage?.output === 3)
  // §10.13: the SDK's thrown refusal (status-shaped) rides the ONE
  // classifier both chat dialects share — deterministic, never retried.
  const refused = new AnthropicChat({
    apiKey: "test",
    sheet,
    open: async () => {
      throw Object.assign(new Error("invalid request"), { status: 400 })
    },
  })
  await assert.rejects(
    (async () => {
      for await (const _ of refused.generate(config, context([wm({ role: "user", parts: [{ kind: "text", text: "hi" }] })]), new AbortController().signal)) void _
    })(),
    (error: unknown) => isFault(error) && error.fault.code === MODEL_REJECTED,
  )
  // §10.22: the sheet stands — the frontier family reasons on a budget dial with the 600s floor.
  assert.equal(sheet.card("claude-opus-5")?.reasoning?.dial?.kind, "budget")
  assert.equal(sheet.card("claude-sonnet-5")?.reasoning?.stallFloorMs, 600_000)
  assert.equal(sheet.card("claude-haiku-4.5")?.reasoning, undefined)
})
