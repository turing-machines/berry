import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { decodeMessage } from "../../core/message.ts"
import { isFault } from "../../core/fault.ts"
import type { ModelEvent, ToolDeclaration, WindowMessage } from "../../ports/model.ts"
import { mediaAccepted } from "../../machine/media.ts"
import { renderResult } from "../../mmi/result-render.ts"
import { DeltaFold, providerFault, wireMessages, wireRequest } from "../../adapters/model/openai-wire.ts"
import type { WireChunk } from "../../adapters/model/openai-wire.ts"
import { OpenAiChat } from "../../adapters/model/openai/chat.ts"
import { openRouterLead, parseMiniMaxToolText, recoverMiniMaxToolText } from "../../adapters/model/openrouter/chat.ts"
import { loadCatalogDir } from "../../adapters/model/catalog.ts"
import { fileURLToPath } from "node:url"

/** §10.22: the witnesses pin the REAL sheets — the shipped
 * catalog/*.yaml is the knowledge under test, so data and witness
 * cannot drift apart. */
const CATALOG_DIR = fileURLToPath(new URL("../../catalog", import.meta.url))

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
  const callA = wm({ role: "tool_call", tool: "sys_load", input: { key: { ref: "a" } }, targets: {} })
  const callB = wm({ role: "tool_call", tool: "search", input: { q: "x" }, targets: {} })
  const resultA = wm({ role: "tool_result", call: callA.id, status: "ok" }, [callA.id])
  const resultB = wm({ role: "tool_result", call: callB.id, status: "fault", fault: { code: "nope" } }, [callB.id])
  const wire = wireMessages(context([user, assistant, callA, callB, resultA, resultB]))
  assert.deepEqual(wire.map((m) => m.role), ["system", "user", "assistant", "tool", "tool", "system"])
  const pass = wire[2]!
  assert.equal(pass.content, "doing both")
  assert.deepEqual(pass.tool_calls?.map((c) => c.id), [callA.id.slice(7), callB.id.slice(7)]) // §10.16: the digest hex, tag stays home
  assert.equal(wire[3]?.tool_call_id, resultA.message.role === "tool_result" ? resultA.message.call.slice(7) : "")
  assert.equal(wire[4]?.tool_call_id, callB.id.slice(7))
  assert.equal(wire[5]?.content, "the brief") // §10.14: the transient tail closes the window
})

test("§14.6 only tool and input render back — targets and faults never reach the wire as call data", () => {
  const inert = wm({ role: "tool_call", tool: "sys_load", input: { key: "garbled" }, targets: null, fault: { code: "key_invalid" } })
  const wire = wireMessages(context([inert]))
  const assistant = wire.find((m) => m.role === "assistant")
  assert.ok(assistant?.tool_calls !== undefined)
  assert.equal(assistant.tool_calls[0]?.function.arguments, JSON.stringify({ key: "garbled" }))
  assert.ok(!JSON.stringify(assistant).includes("targets"))
})

test("§10.15/§10.16 the carry returns flat on the pass's own assistant message — exactly what the provider streamed", () => {
  const assistant = wm({ role: "assistant", parts: [{ kind: "text", text: "planning" }] })
  const call = wm({ role: "tool_call", tool: "search", input: {}, targets: {} })
  const wire = wireMessages(context([assistant, call], { reasoning: "the plan" }))
  const pass = wire.find((m) => m.role === "assistant")
  // the fold minted { reasoning } once; a second wrapping
  // (reasoning: { reasoning }) was silently dropped by every provider
  assert.equal(pass?.reasoning, "the plan")
})

test("§10.5 mediaAccepted: exact and one-level wildcard patterns, case-blind, parameters stripped; no modalities means text-only", () => {
  assert.ok(mediaAccepted(["image/*"], "image/png"))
  assert.ok(mediaAccepted(["image/*"], "IMAGE/JPEG"))
  assert.ok(mediaAccepted(["application/pdf"], "application/pdf; name=a"))
  assert.ok(!mediaAccepted(["application/pdf"], "application/json"))
  assert.ok(!mediaAccepted(["image/*"], "video/mp4"))
  assert.ok(!mediaAccepted(undefined, "image/png"))
  assert.ok(!mediaAccepted([], "image/png"))
})

test("§10.5 materialized media render as the dialect's content parts — image, audio and PDF, text riding beside", () => {
  const withMedia: WindowMessage = {
    ...(wm({ role: "user", parts: [{ kind: "text", text: "look" }] }) as Extract<WindowMessage, { projected: unknown }>),
    projected: [
      { kind: "text", text: "look" },
      { kind: "media", mediaType: "image/png", data: "aWJt", name: "shot.png" },
      { kind: "media", mediaType: "audio/mpeg", data: "c25k" },
      { kind: "media", mediaType: "application/pdf", data: "cGRm", name: "paper.pdf" },
    ],
  }
  const wire = wireMessages(context([withMedia]))
  const user = wire.find((m) => m.role === "user")
  assert.ok(user !== undefined && Array.isArray(user.content))
  assert.deepEqual(user.content[0], { type: "text", text: "look" })
  assert.deepEqual(user.content[1], { type: "image_url", image_url: { url: "data:image/png;base64,aWJt" } })
  assert.deepEqual(user.content[2], { type: "input_audio", input_audio: { data: "c25k", format: "mp3" } }) // audio/mpeg names the mp3 wire format
  assert.deepEqual(user.content[3], { type: "file", file: { filename: "paper.pdf", file_data: "data:application/pdf;base64,cGRm" } })
})

test("§10.5 a media type the wire has no shape for refuses before any request — a deterministic teaching, never a silent retry", () => {
  const withVideo: WindowMessage = {
    ...(wm({ role: "user", parts: [{ kind: "text", text: "watch" }] }) as Extract<WindowMessage, { projected: unknown }>),
    projected: [{ kind: "media", mediaType: "video/mp4", data: "dmlk" }],
  }
  assert.throws(
    () => wireMessages(context([withVideo])),
    (error: unknown) => isFault(error) && error.fault.code === "model_media_unsupported",
  )
})

test("§10.3/§10.5 a continued read's media ride behind the tool result as one machine-named user message", () => {
  const call = wm({ role: "tool_call", tool: "sys_load", input: { key: "x" }, targets: {} })
  const base = wm({ role: "tool_result", call: call.id, status: "ok", parts: [] }, [call.id])
  assert.ok("rendered" in base)
  const result: WindowMessage = { ...base, media: [{ kind: "media", mediaType: "image/png", data: "aWJt", name: "shot.png" }] }
  const wire = wireMessages(context([call, result]))
  const toolAt = wire.findIndex((m) => m.role === "tool")
  const follow = wire[toolAt + 1]
  assert.ok(follow !== undefined && follow.role === "user" && Array.isArray(follow.content))
  assert.deepEqual(follow.content[1], { type: "image_url", image_url: { url: "data:image/png;base64,aWJt" } })
  assert.ok(follow.content[0] !== undefined && "text" in (follow.content[0] as { text?: string }))
})

const contentChunk = (content: string): WireChunk => ({ choices: [{ delta: { content } }] })

const modelEvents = (...events: readonly ModelEvent[]): AsyncIterable<ModelEvent> =>
  (async function* () {
    yield* events
  })()

const collectEvents = async (events: AsyncIterable<ModelEvent>): Promise<readonly ModelEvent[]> => {
  const found: ModelEvent[] = []
  for await (const event of events) found.push(event)
  return found
}

const miniMaxTools: readonly ToolDeclaration[] = [
  {
    name: "read_file",
    description: "read",
    input: { type: "object", properties: { file: { type: "string" } }, required: ["file"], additionalProperties: false },
  },
  {
    name: "search",
    description: "search",
    input: {
      type: "object",
      properties: { queries: { type: "array" }, limit: { type: "integer" }, exact: { type: "boolean" } },
      required: ["queries"],
      additionalProperties: false,
    },
  },
]

test("§10.17 OpenRouter recovers the live MiniMax content-channel tool call into a structural event", async () => {
  const leaked = '<tool_call>\n]<]minimax[>[<invoke name="read_file">]<]minimax[>[<file>package.json</file>]<]minimax[>[</invoke>\n]<]minimax[>[</tool_call>'
  let recovered = 0
  const events = await collectEvents(
    recoverMiniMaxToolText(
      modelEvents(
        { kind: "text", delta: leaked.slice(0, 19) },
        { kind: "text", delta: leaked.slice(19) },
        { kind: "end", carry: null, usage: { input: 10, output: 2, reasoning: null } },
      ),
      miniMaxTools,
      (count) => (recovered = count),
    ),
  )
  assert.deepEqual(events, [
    { kind: "progress" },
    { kind: "progress" },
    { kind: "call", index: 0, tool: "read_file", inputDelta: '{"file":"package.json"}', tokens: 6 },
    { kind: "end", carry: null, usage: { input: 10, output: 2, reasoning: null } },
  ])
  assert.equal(recovered, 1)
})

test("§10.17 an object parameter arriving as NESTED XML recovers strictly — the live browser_click leak; questionable nests still refuse", () => {
  const relayTools: readonly ToolDeclaration[] = [
    {
      name: "mcp_client",
      description: "relay",
      input: {
        type: "object",
        properties: {
          socket: { type: "string" },
          tool: { type: "string" },
          args: { type: "object", additionalProperties: true },
        },
        required: ["socket"],
        additionalProperties: false,
      },
    },
  ]
  // The exact live shape: args came as XML children, not JSON — the
  // strict refusal landed the raw envelope in chat and the click died.
  const leaked =
    '<tool_call>\n]<]minimax[>[<invoke name="mcp_client">]<]minimax[>[<socket>.mcp/browser.sock]<]minimax[>[</socket>]<]minimax[>[<tool>browser_click]<]minimax[>[</tool>]<]minimax[>[<args>]<]minimax[>[<element>Second video]<]minimax[>[</element>]<]minimax[>[<ref>e354]<]minimax[>[</ref>]<]minimax[>[<target>link]<]minimax[>[</target>]<]minimax[>[</args>]<]minimax[>[</invoke>\n]<]minimax[>[</tool_call>'
  assert.deepEqual(parseMiniMaxToolText(leaked, relayTools), [
    { tool: "mcp_client", input: { socket: ".mcp/browser.sock", tool: "browser_click", args: { element: "Second video", ref: "e354", target: "link" } } },
  ])
  // a closed object refuses undeclared XML children — never a guess
  const closed: readonly ToolDeclaration[] = [
    { name: "mcp_client", description: "relay", input: { type: "object", properties: { args: { type: "object", additionalProperties: false } }, additionalProperties: false } },
  ]
  assert.equal(parseMiniMaxToolText('<tool_call><invoke name="mcp_client"><args><x>1</x></args></invoke></tool_call>', closed), undefined)
  // deeper markup inside an undeclared child is questionable — stays text
  assert.equal(parseMiniMaxToolText('<tool_call><invoke name="mcp_client"><socket>s</socket><args><a><b>1</b></a></args></invoke></tool_call>', relayTools), undefined)
})

test("§10.17 a refused envelope is stated, never silent — the forensics callback fires on tool-shaped text that fails the strict reading", async () => {
  const garbage = '<tool_call><invoke name="mcp_client"><args><a><b>1</b></a></args></invoke></tool_call>'
  let sample = ""
  const events = await collectEvents(
    recoverMiniMaxToolText(
      modelEvents({ kind: "text", delta: garbage }, { kind: "end", carry: null, usage: null }),
      miniMaxTools,
      undefined,
      (text) => (sample = text),
    ),
  )
  assert.ok(sample.includes("<tool_call"), "the leak shape reaches the log")
  assert.ok(events.some((event) => event.kind === "text"), "the text still lands honestly")
})

test("§10.17 the documented MiniMax envelope reads typed parameters and multiple invokes", () => {
  const source = `<minimax:tool_call>
    <invoke name="search">
      <parameter name="queries">["one", "two"]</parameter>
      <parameter name="limit">2</parameter>
      <parameter name="exact">true</parameter>
    </invoke>
    <invoke name="read_file"><parameter name="file">a&amp;b.txt</parameter></invoke>
  </minimax:tool_call>`
  assert.deepEqual(parseMiniMaxToolText(source, miniMaxTools), [
    { tool: "search", input: { queries: ["one", "two"], limit: 2, exact: true } },
    { tool: "read_file", input: { file: "a&b.txt" } },
  ])
})

test("§10.17 ambiguous MiniMax-like prose stays text — unknown tools and malformed typed values never execute", async () => {
  for (const source of [
    '<tool_call><invoke name="unknown"><x>1</x></invoke></tool_call>',
    '<tool_call><invoke name="search"><limit>two</limit></invoke></tool_call>',
    'explain <tool_call><invoke name="read_file"><file>x</file></invoke></tool_call>',
  ]) {
    assert.equal(parseMiniMaxToolText(source, miniMaxTools), undefined)
    assert.deepEqual(await collectEvents(recoverMiniMaxToolText(modelEvents({ kind: "text", delta: source }, { kind: "end", carry: null, usage: null }), miniMaxTools)), [
      { kind: "progress" },
      { kind: "text", delta: source },
      { kind: "end", carry: null, usage: null },
    ])
  }
})

test("§10.17 ordinary MiniMax content stays private until classified, with neutral progress preserving liveness", async () => {
  assert.deepEqual(
    await collectEvents(
      recoverMiniMaxToolText(modelEvents({ kind: "text", delta: "Hello" }, { kind: "text", delta: "!" }, { kind: "end", carry: null, usage: null }), miniMaxTools),
    ),
    [{ kind: "progress" }, { kind: "progress" }, { kind: "text", delta: "Hello!" }, { kind: "end", carry: null, usage: null }],
  )
})

test("§10.17 MiniMax's unmarked reasoning prefix never reaches answer text even when its close marker is fragmented", async () => {
  const events = await collectEvents(
    recoverMiniMaxToolText(
      modelEvents(
        { kind: "text", delta: "Hmm, tool calls resolved with no visible tool result blocks. Let me try again.</mm:th" },
        { kind: "text", delta: "ink>The tools did not show a result." },
        { kind: "end", carry: null, usage: null },
      ),
      miniMaxTools,
    ),
  )
  assert.deepEqual(events, [
    { kind: "progress" },
    { kind: "progress" },
    { kind: "text", delta: "The tools did not show a result." },
    { kind: "end", carry: null, usage: null },
  ])
})

test("§10.17 exactly two transforms: opening newlines drop and one stray reasoning marker scrubs", () => {
  const fold = new DeltaFold(openRouterLead)
  const first = fold.chunk(contentChunk("\n\n</think>\nHello"))
  assert.deepEqual(first, [{ kind: "text", delta: "Hello" }])
  const later = fold.chunk(contentChunk(" world </think> stays"))
  assert.deepEqual(later, [{ kind: "text", delta: " world </think> stays" }]) // nothing else is ever touched
})

test("§10.17 an all-newline first delta keeps holding: a marker arriving in the next chunk still scrubs, nothing leaks", () => {
  const fold = new DeltaFold(openRouterLead)
  assert.deepEqual(fold.chunk(contentChunk("\n\n")), []) // held — opening on "" would let the next chunk through verbatim
  assert.deepEqual(fold.chunk(contentChunk("</think>\nHello")), [{ kind: "text", delta: "Hello" }])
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
    { kind: "end", carry: null, usage: null },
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

test("§10.10 reasoning ticks in estimated tokens over the cumulative count and returns whole as the carry", () => {
  const fold = new DeltaFold()
  // 10 chars -> ceil(10/4) = 3; cumulative 18 chars -> ceil(18/4) = 5:
  // the estimate is computed on the running total, never summed per delta.
  assert.deepEqual(fold.chunk({ choices: [{ delta: { reasoning: "step one, " } }] }), [{ kind: "reasoning", tokens: 3 }])
  assert.deepEqual(fold.chunk({ choices: [{ delta: { reasoning: "step two" } }] }), [{ kind: "reasoning", tokens: 5 }])
  assert.deepEqual(fold.end(), [{ kind: "end", carry: { reasoning: "step one, step two" }, usage: null }])
})

test("§17 one reasoning channel, two provider spellings — reasoning_content reads AS reasoning, never dropped", () => {
  // The witness: a live pass burned ~80 output tokens invisible to
  // every gauge (reasoningChars 0 beside usage saying otherwise), then
  // settled wordless-with-a-plan and slept.
  const fold = new DeltaFold()
  assert.deepEqual(fold.chunk({ choices: [{ delta: { reasoning_content: "thinking..." } }] }), [{ kind: "reasoning", tokens: 3 }])
  assert.deepEqual(fold.end(), [{ kind: "end", carry: { reasoning: "thinking..." }, usage: null }])
  assert.equal(fold.shape().dropped, undefined) // consumed, not counted as lost
})

test("§10.15 reasoning_details is CONSUMED: the carry returns the provider's structured blocks exactly, and the tick never double-counts", () => {
  // The witness, convicted by the dropped-channel warn on its first
  // live outing: minimax streamed ~1000 chars per pass through
  // reasoning_details while the fold read only the string spellings —
  // the invisible tokens behind the wordless-plan stall.
  const onlyDetails = new DeltaFold()
  const blocks = [{ type: "reasoning.encrypted", data: "opaque-blob", text: "thinking hard" }]
  const events = onlyDetails.chunk({ choices: [{ delta: { reasoning_details: blocks } }] })
  assert.deepEqual(events, [{ kind: "reasoning", tokens: Math.ceil("thinking hard".length / 4) }]) // the heartbeat rides the details when nothing else does
  const tail = onlyDetails.end()
  assert.deepEqual(tail, [{ kind: "end", carry: { reasoning_details: blocks }, usage: null }])
  assert.equal(onlyDetails.shape().dropped, undefined) // consumed, never counted as lost

  // both channels: the tick follows the string, the carry prefers the
  // structured blocks — v3's proven continuation shape
  const both = new DeltaFold()
  both.chunk({ choices: [{ delta: { reasoning: "step", reasoning_details: blocks } }] })
  const end = both.end()
  assert.deepEqual(end, [{ kind: "end", carry: { reasoning_details: blocks }, usage: null }])
})

test("a channel the fold does not consume is COUNTED by name — a vanished delta is the same lie as a silent empty success", () => {
  const fold = new DeltaFold()
  fold.chunk({ choices: [{ delta: { content: "hi", refusal: "cannot", annotations: [{ note: "x" }] } as never }] })
  const shape = fold.shape()
  assert.deepEqual(shape.dropped, { refusal: 6, annotations: JSON.stringify([{ note: "x" }]).length })
  // the terminal finish reason tells a completed pass from a cut one
  fold.chunk({ choices: [{ delta: {}, finish_reason: "length" }] })
  assert.equal(fold.shape().finish, "length")
})

test("§10.10 the provider's usage is the terminal word: read from the usage chunk, carried on end", () => {
  const fold = new DeltaFold()
  assert.deepEqual(fold.chunk({ choices: [{ delta: { content: "ok" } }] }), [{ kind: "text", delta: "ok" }])
  // the usage-only final chunk carries no delta and yields no event
  assert.deepEqual(
    fold.chunk({ choices: [], usage: { prompt_tokens: 1200, completion_tokens: 89, completion_tokens_details: { reasoning_tokens: 40 } } }),
    [],
  )
  assert.deepEqual(fold.end(), [{ kind: "end", carry: null, usage: { input: 1200, output: 89, reasoning: 40 } }])
})

test("§10.10 usage without a reasoning detail states null, never zero — an unstated share is not a fact", () => {
  const fold = new DeltaFold()
  fold.chunk({ usage: { prompt_tokens: 10, completion_tokens: 2 } })
  assert.deepEqual(fold.end(), [{ kind: "end", carry: null, usage: { input: 10, output: 2, reasoning: null } }])
})

test("tool_call deltas become call fragments correlated by index, carrying the cumulative token estimate", () => {
  const fold = new DeltaFold()
  const events = fold.chunk({
    choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "sys_load", arguments: '{"key":' } }] } }],
  })
  // 7 chars of call input -> ceil(7/4) = 2
  assert.deepEqual(events, [{ kind: "call", index: 0, tool: "sys_load", inputDelta: '{"key":', tokens: 2 }])
  // cumulative 11 chars -> ceil(11/4) = 3
  const more = fold.chunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] })
  assert.deepEqual(more, [{ kind: "call", index: 0, tool: "", inputDelta: '"x"}', tokens: 3 }])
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
        stream_options: { include_usage: false }, // would blind the §10.10 accounting — dropped
        messages: [{ role: "user", content: "injected" }], // would replace the composed context — dropped
        model: "attacker/expensive", // would redirect spend — dropped
        tools: [], // would hide the projected table — dropped
      },
    },
    context as never,
  )
  assert.equal(request.body["temperature"], 0.2)
  assert.equal(request.body["stream"], true)
  assert.deepEqual(request.body["stream_options"], { include_usage: true }) // §10.10: usage is requested on every stream
  assert.equal(request.body["model"], "x/y")
  assert.equal(request.body["messages"], request.messages)
  assert.deepEqual(request.body["tools"], request.tools)
})

test("§10.16 wire correlation is the digest hex — provider-safe, one id on both sides from the same block", () => {
  const user = wm({ role: "user", parts: [{ kind: "text", text: "go" }] })
  const call = wm({ role: "tool_call", tool: "bash", input: {}, targets: {} })
  const result = wm({ role: "tool_result", call: call.id, status: "ok" }, [call.id])
  const wire = wireMessages(context([user, call, result]))
  const assistant = wire.find((m) => m.tool_calls !== undefined)
  const tool = wire.find((m) => m.role === "tool")
  assert.ok(assistant?.tool_calls?.[0] !== undefined && tool !== undefined)
  const id = assistant.tool_calls[0].id
  assert.equal(tool.tool_call_id, id) // pairing: both sides derive from the same block
  // a provider caps the call-id field at 64 and constrains its charset —
  // a live machine's 71-char sha256:-tagged id drew a 400 on every pass
  assert.ok(id.length <= 64 && /^[a-f0-9]+$/.test(id))
})

test("§10.13 the provider-error classifier: a 4xx refusal is model_rejected with the provider's message; throttle, 5xx and network stay the wire's", () => {
  const classified = (error: unknown): string => {
    try {
      providerFault(error)
    } catch (thrown) {
      return isFault(thrown) ? thrown.fault.code : "raw"
    }
    return "returned"
  }
  assert.equal(classified(Object.assign(new Error("Invalid 'input[2].call_id': string too long"), { status: 400 })), "model_rejected")
  assert.equal(classified(Object.assign(new Error("unauthorized"), { status: 401 })), "model_rejected")
  assert.equal(classified(Object.assign(new Error("rate limited"), { status: 429 })), "model_transport")
  assert.equal(classified(Object.assign(new Error("request timeout"), { status: 408 })), "model_transport")
  assert.equal(classified(Object.assign(new Error("bad gateway"), { status: 502 })), "model_transport")
  assert.equal(classified(new Error("socket hang up")), "model_transport")
  // A refusal may arrive MID-STREAM with only a payload code — a live
  // context-length 400 wore no `status`, classified as the wire's, and
  // one deterministic refusal retried for twenty-four minutes.
  assert.equal(classified(Object.assign(new Error("This model's maximum context length is 666752 tokens."), { code: 400 })), "model_rejected")
  assert.equal(
    classified(Object.assign(new Error("maximum context length exceeded"), { error: { code: 400, message: "maximum context length exceeded" } })),
    "model_rejected",
  )
  assert.equal(classified(Object.assign(new Error("overloaded"), { error: { code: 503 } })), "model_transport")
  // a payload code that is no http shape stays the wire's — never a guess
  assert.equal(classified(Object.assign(new Error("weird"), { code: "ERR_STREAM" })), "model_transport")
  try {
    providerFault(Object.assign(new Error("Invalid 'input[2].call_id': string too long"), { status: 400 }))
    assert.fail("must throw")
  } catch (thrown) {
    // the detail names the cause — a live spinner hid the 400 behind a bare code
    assert.ok(isFault(thrown) && String((thrown.fault.detail as { message?: string }).message).includes("call_id"))
  }
})

test("§10.22 the OpenAI sheet answers ONE card per family — window, output cap, sampling and dial in one record; an unmatched model has no card", async () => {
  const sheet = (await loadCatalogDir(CATALOG_DIR)).get("openai")
  assert.ok(sheet !== undefined, "the shipped catalog carries an openai sheet")
  const adapter = new OpenAiChat({ apiKey: "test", sheet })
  const gpt5 = await adapter.card({ provider: "openai", model: "gpt-5" })
  assert.equal(gpt5?.contextWindow, 400_000)
  assert.equal(gpt5?.temperature, false, "the reasoning family rejects temperature — the card states the fact as data (no dialect consumes it yet)")
  assert.equal(gpt5?.reasoning?.dial?.kind, "effort")
  assert.ok((gpt5?.reasoning?.stallFloorMs ?? 0) >= 120_000, "a reasoning family raises the carrier's mid-stream floor")
  assert.equal((await adapter.card({ provider: "openai", model: "gpt-4.1-mini" }))?.contextWindow, 1_047_576)
  const oSeries = await adapter.card({ provider: "openai", model: "o3-pro" })
  assert.equal(oSeries?.contextWindow, 200_000)
  assert.equal(oSeries?.reasoning?.mandatory, true, "o-series reasoning cannot be disabled")
  assert.equal((await adapter.card({ provider: "openai", model: "gpt-4o" }))?.contextWindow, 128_000)
  assert.equal(await adapter.card({ provider: "openai", model: "some-future-model" }), undefined)
})

test("§10.22 the temperature fact is CONSUMED: a params value the card refutes refuses before any wire — the vendor's deterministic 400 never burns a pass", async () => {
  const sheet = (await loadCatalogDir(CATALOG_DIR)).get("openai")
  assert.ok(sheet !== undefined)
  const adapter = new OpenAiChat({ apiKey: "offline-test", sheet })
  await assert.rejects(
    (async () => {
      for await (const _ of adapter.generate(
        { model: { provider: "openai", model: "gpt-5" }, params: { temperature: 0.7 } },
        context([]),
        new AbortController().signal,
      ))
        void _
    })(),
    (error: unknown) => isFault(error) && error.fault.code === "model_rejected",
  )
})

test("§10.22 the curated catalog answers from the same one sheet — a listed ref and its per-ref card can never disagree", async () => {
  const sheet = (await loadCatalogDir(CATALOG_DIR)).get("openai")
  assert.ok(sheet !== undefined)
  const adapter = new OpenAiChat({ apiKey: "test", sheet })
  const listed = await adapter.list()
  assert.ok(listed.length >= 4, "a picker has models to offer")
  for (const entry of listed) {
    assert.equal(entry.ref.provider, "openai")
    assert.deepEqual(entry.card, await adapter.card(entry.ref), "one table answers both roads")
  }
})

test("§10.22 one catalog fetch serves every concurrent asker — the boot's warm and a glass's first /models share the in-flight round trip, and a warmed catalog answers at once", async () => {
  const { createServer } = await import("node:http")
  const { setTimeout: delay } = await import("node:timers/promises")
  const { OpenRouterChat } = await import("../../adapters/model/openrouter/chat.ts")
  let hits = 0
  const server = createServer((req, res) => {
    hits += 1
    void delay(40).then(() => {
      if (req.url?.endsWith("/models") === true) {
        res.setHeader("content-type", "application/json")
        res.end(
          JSON.stringify({
            data: [{ id: "minimax/minimax-m3", context_length: 1000, architecture: { input_modalities: ["image"] }, supported_parameters: ["temperature"] }],
          }),
        )
      } else {
        res.statusCode = 404
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as { port: number }).port
  try {
    const sheet = (await loadCatalogDir(CATALOG_DIR)).get("openrouter")
    assert.ok(sheet !== undefined)
    const adapter = new OpenRouterChat({ apiKey: "test", baseURL: `http://127.0.0.1:${port}`, sheet })
    // The warm and two concurrent askers — one round trip for all three.
    const [warmed, listed, card] = await Promise.all([adapter.list(), adapter.list(), adapter.card({ provider: "openrouter", model: "minimax/minimax-m3" })])
    assert.equal(hits, 1, "concurrent askers share the one in-flight fetch — the warm pays the trip, the glass rides it")
    assert.deepEqual(
      listed.map((entry) => entry.ref.model),
      ["minimax/minimax-m3"],
      "the live catalog is the authority: curated ids it no longer lists are not offered",
    )
    assert.equal(card?.contextWindow, 1000)
    assert.equal(card?.temperature, true)
    assert.deepEqual(warmed, listed)
    // A later ask answers from the warmed catalog — no second trip.
    await adapter.list()
    assert.equal(hits, 1, "a warmed catalog answers at once for the adapter's lifetime")
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
