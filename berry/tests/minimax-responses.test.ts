import assert from "node:assert/strict"
import test from "node:test"
import { MiniMaxResponsesDialect } from "../adapters/models/minimax/minimax-responses.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { responsesGeneration, responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Processor } from "../processor/processor.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeJson, type Json } from "../utils/json.ts"
import type { Context } from "../model.ts"
import { SEND_DEFINITION } from "../world/message-tool.ts"
import { ResponsesDialect } from "../adapters/models/responses/responses-dialect.ts"

const identity = { provider: "openrouter" as const, model: "minimax/minimax-m3", endpoint: "https://provider.invalid/v1" }
const dialect = new MiniMaxResponsesDialect()
const message = (...text: string[]) => ({ type: "message", role: "assistant", content: text.map(text => ({ type: "output_text", text })) })
const call = { type: "function_call", call_id: "native", name: "store", arguments: '{"value":1}' }
const reasoning = { type: "reasoning", format: "unknown", content: [{ type: "reasoning_text", text: "I need to" }] }
const generation = (output: Json[]) => responsesGeneration(identity, { status: "completed", output } as never, dialect)

test("MiniMax JSON values preserve types and native continuations without changing other dialects", () => {
  const scoped = dialect.bind([SEND_DEFINITION])
  const plain = new ResponsesDialect().bind([SEND_DEFINITION])
  assert.deepEqual(plain.parameters(SEND_DEFINITION), SEND_DEFINITION.parameters)
  assert.equal((scoped.parameters(SEND_DEFINITION).properties as Record<string, Record<string, Json>>).value?.type, "string")
  for (const value of [null, false, 0, "news", "null", "[1]", [1, null], { result: "News", sources: ["https://example.com"] }]) {
    const args = { to: "caller", value }
    const native = scoped.encode("send", args)
    const output = [{ type: "function_call", call_id: "reply", name: "send", arguments: JSON.stringify(native) }]
    const g = responsesGeneration(identity, { status: "completed", output } as never, scoped)
    assert.deepEqual(g.items, [{ kind: "call", tool: "send", arguments: args }])
    const c: Context = { request: "test", system: "test", addresses: [], tools: [SEND_DEFINITION], messages: [
      { role: "assistant", content: [], calls: [{ id: "machine:0", tool: "send", args }],
        continuation: { ...g.continuation!, address: "native" } },
      { role: "tool", call: "machine:0", address: "result", content: [{ kind: "text", text: "Delivered" }] },
    ] }
    assert.deepEqual(responsesInput(c, identity, "line", scoped).find(item => item.type === "function_call"), output[0])
    const { continuation: _, ...without } = c.messages[0] as Extract<Context["messages"][number], { role: "assistant" }>
    const replayed = responsesInput({ ...c, messages: [without, c.messages[1]!] }, identity, "line", scoped).find(item => item.type === "function_call")
    assert.equal(replayed?.arguments, JSON.stringify(native))
  }
  // What the router lost or garbled is not the call the model wrote: dropped, named, written again.
  for (const [arguments_, why] of [['{"to":"caller","value]<]minimax[":"[</value>"}', "the router's markup inside a key"]] as const) {
    const g = responsesGeneration(identity, { status: "completed", output: [{ type: "function_call", call_id: "lost", name: "send", arguments: arguments_ }] } as never, scoped)
    assert.deepEqual(g.items, [], why)
    assert.equal(g.finishReason, "limit", why)
    assert.match(g.limit ?? "", /did not arrive whole/, why)
  }
  // Arguments that arrived empty are a call like any other to this dialect: the Processor reads it against the tool's
  // schema at the one door and names the missing field.
  assert.deepEqual(responsesGeneration(identity, { status: "completed", output: [{ type: "function_call", call_id: "empty", name: "send", arguments: "{}" }] } as never, scoped).items, [{ kind: "call", tool: "send", arguments: {} }])
  assert.throws(() => scoped.decode("send", { to: "caller", value: [] }), /JSON text/)
  assert.deepEqual(scoped.decode("send", ["caller", "news"]), ["caller", "news"], "Processor refuses malformed parameter shapes")
})

test("MiniMax envelopes remain opaque across message, part and call boundaries", () => {
  const cases: Json[][] = [
    [reasoning, message("know how to run commands."), call, message("</think>")],
    [reasoning, message("task` tool to delegate this work."), call, message("</think>")],
    [reasoning, message("</think>"), call],
    [message("<think>Now let me execute the extraction script."), call, message("</think>")],
    [message("<mm:think>Inspecting the document."), call, message("</mm:think>")],
    [message("<thi", "nk>hidden"), call, message("</thi", "nk>")],
    [message("<think>unfinished"), call],
    [message("[sha256:ffffffffffff]\n<think>hidden</think>"), call],
  ]
  for (const output of cases) {
    const result = generation(output)
    assert.deepEqual(result.items, [{ kind: "call", tool: "store", arguments: { value: 1 } }])
    assert.deepEqual(decodeJson(result.continuation!.data), { ...identity, output })
    assert.equal(result.finishReason, "tool")
  }
  // A closing the router dropped leaves a bare tail beside the calls; it began mid-sentence and is never public speech.
  for (const tail of ["available.", "is.", "script.", " and then run it."]) assert.deepEqual(generation([reasoning, message(tail), call]).items, [{ kind: "call", tool: "store", arguments: { value: 1 } }], tail)
  assert.deepEqual(generation([reasoning, message("Let me read the file."), call]).items[0], { kind: "text", text: "Let me read the file." }, "a sentence said beside a call stays")
  assert.deepEqual(generation([message("available.")]).items, [{ kind: "text", text: "available." }], "without reasoning or calls there is no thinking to hide")
  // A return is words without a call: the router's split leaves it beginning in lower case (WebArena 2026-09-16: "have the
  // data I need."), and the tail rule, which needs a call beside the words, never touches it.
  assert.deepEqual(generation([reasoning, message("have the data I need. The customer is Jane Smith.")]).items, [{ kind: "text", text: "have the data I need. The customer is Jane Smith." }], "a lower-case return with reasoning and no call stays whole")
  // The router files the reply's first token under reasoning when the closing tag rides in it: a sentence end glued to a
  // capitalized fragment is the reply's head and comes back; a fragment after a space is the model's own boundary.
  const thought = (text: string) => ({ ...reasoning, content: [{ type: "reasoning_text", text }] })
  assert.deepEqual(generation([thought("This is a simple greeting that doesn't require any tool calls.Καλη"), message("μέρα! Πώς μπορώ να βοηθήσω;")]).items, [{ kind: "text", text: "Καλημέρα! Πώς μπορώ να βοηθήσω;" }], "the misfiled head of a reply comes back")
  assert.deepEqual(generation([thought("Let me search directly by URL.You"), message("Tube is loaded. Finding the video now."), call]).items[0], { kind: "text", text: "YouTube is loaded. Finding the video now." }, "and of a note beside a call")
  assert.deepEqual(generation([thought("This is a simple conversational exchange, no tools needed.Καλημέρα"), message("! Πώς μπορώ να βοηθήσω;")]).items, [{ kind: "text", text: "Καλημέρα! Πώς μπορώ να βοηθήσω;" }], "a whole first word comes back before the punctuation that followed it")
  assert.deepEqual(generation([thought("The user asked me to respond with the file content directly.58F"), message("0A7C6")]).items, [{ kind: "text", text: "58F0A7C6" }], "a code of capitals and digits split by the router comes back whole")
  assert.deepEqual(generation([thought("The rate is 0.15"), message("Sure, here it is.")]).items, [{ kind: "text", text: "Sure, here it is." }], "a decimal the reasoning ends with is not a head")
  assert.deepEqual(generation([thought('The page is saved.\n{"task'), message('_type":"MUTATE","status":"SUCCESS","retrieved_data":null,"error_details":null}')]).items, [{ kind: "text", text: '{"task_type":"MUTATE","status":"SUCCESS","retrieved_data":null,"error_details":null}' }], "the head of a JSON value misfiled into the reasoning comes back too")
  assert.deepEqual(generation([thought("I think this is good. Let me submit.[Star"), message("Craft commentary on Shawuga](recording:sha256:2f88bc27a7ea)\n\nYou didn't speak in this recording.")]).items, [{ kind: "text", text: "[StarCraft commentary on Shawuga](recording:sha256:2f88bc27a7ea)\n\nYou didn't speak in this recording." }], "the opening of a Markdown link misfiled into the reasoning comes back, and the link renders")
  assert.deepEqual(generation([thought("Let me load the skill first to understand what tools are"), message("available."), call]).items, [{ kind: "call", tool: "store", arguments: { value: 1 } }], "a fragment after a space is the model's own boundary: the tail stays hidden")
  assert.deepEqual(generation([thought("Let me check the current state.["), message("address=sha256:8b7b25ec13a3]\n\n"), call]).items, [{ kind: "call", tool: "store", arguments: { value: 1 } }], "a split label is not a word: the notation goes and the call stands alone")
  assert.deepEqual(generation([message("<think>private</think>\nVisible answer")]).items, [{ kind: "text", text: "\nVisible answer" }])
  assert.deepEqual(generation([message("</think>")]).items, [])
  assert.deepEqual(generation([message("<think>never finished")]).items, [])
})

test("the default protocol and MiniMax prose do not reinterpret quoted delimiters", () => {
  for (const marker of ["```", "~~~"]) {
    const text = `card\n{"card":"form","fields":["topic"]}\n${marker}`
    const thought = { type: "reasoning", content: [{ type: "reasoning_text", text: `Let me create the form.${marker}` }] }
    assert.deepEqual(generation([thought, message(text)]).items, [{ kind: "text", text: marker + text }], "the router's split opening fence is restored without exposing reasoning")
  }
  for (const marker of ["```", "~~~"]) {
    const output = [reasoning, message(`${marker}xml\n`), call, message("</think>"), message(`\n${marker}`)]
    assert.equal(generation(output).items.filter(item => item.kind === "text").map(item => item.text).join(""), `${marker}xml\n</think>\n${marker}`)
  }
  for (const text of ['Use </think> here', '`<think>example</think>`', '```xml\n<think>example</think>\n```', 'A <think> marker in prose']) {
    assert.deepEqual(generation([reasoning, message(text), call]).items[0], { kind: "text", text })
  }
  const output = [message("<think>literal</think>"), call]
  assert.equal(responsesGeneration(identity, { status: "completed", output } as never).items[0]?.kind, "text", "vendor selection belongs to the factory, not the shared codec")
})

test("native thinking and call IDs survive graph replay without labels inside hidden messages", async () => {
  const memory = volatileMemory()
  const system = memory.append(Buffer.from("Store a value."), [])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [system])
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(root, appendValue(memory, {}))
  const output = [message("<think>private"), call, message("</think>"), message("Value saved.")]
  const requested = processor.step(processor.state(origin), generation(output))
  const pending = processor.state(requested).tools[0]!
  const head = processor.result(requested, pending.request, pending.slot, await pending.execute(memory, pending))
  const context = processor.compile(head)
  assert.doesNotMatch(JSON.stringify(context.messages.map(message => message.content)), /private|<think>/)
  const replay = responsesInput(context, identity, "line", new MiniMaxResponsesDialect())
  assert.deepEqual(replay.filter(item => item.type === "message" && item.role === "assistant").slice(0, 2), [output[0], output[2]])
  assert.deepEqual(replay.find(item => item.type === "function_call"), call)
  assert.equal(replay.find(item => item.type === "function_call_output")?.call_id, "native")
  assert.match(JSON.stringify(replay), /Value saved/)
})

test("factory dialect selection works through streaming and nonstreaming account routes", async () => {
  const catalog = ModelCatalog.fromText(`providers:
  account: {protocol: openrouter, auth_env: K, base_url: "https://account.invalid/api/inference"}
models:
  minimax: {provider: account, wire: minimax/minimax-m3, max_output: 128}
  plain: {provider: account, wire: other/model, max_output: 128}
`)
  const context: Context = { request: "fixture", system: "fixture", messages: [], tools: [], addresses: [] }
  for (const streaming of [false, true]) {
    const output = [message("<think>private"), call, message("</think>")]
    const factory = new ModelFactory({ catalog, authority: () => ({ environment: { K: "fixture" } }), maxAttempts: 1, timeoutMs: 1000, maxRequestBytes: 100_000,
      ...(streaming ? { streamIdleMs: 1000 } : {}),
      fetch: async () => {
        const response = { id: "fixture", status: "completed", output }
        return new Response(streaming ? `data: ${JSON.stringify({ type: "response.completed", response })}\n\n` : JSON.stringify(response),
          { headers: { "content-type": streaming ? "text/event-stream" : "application/json" } })
      } })
    assert.deepEqual((await factory.create("minimax").generate(context)).items, generation(output).items)
    assert.equal((await factory.create("plain").generate(context)).items.length, 3)
  }
})

test("the dialect keeps every byte of the provider's text and invents none: a misfiled head is the provider's own bytes, joined as the provider left them", () => {
  // Raw streams of 2026-09-20 (minimax/minimax-m3 via MiniMax on the router), reasoning tail and text as they came:
  // the router files the reply's first token under reasoning and trims the space that followed it, so its bytes hold
  // no boundary between "Let" and "me". The mend (2026-09-16, "Hel" + "lo!") puts the token back and cannot know
  // which case it met; it never drops, alters or adds a byte of the text, and a space is no byte of the provider's.
  for (const [thought, text, head] of [
    ["Let me update it to be a proper moving checklist since that's what was requested.Let", "me create a more useful, complete checklist for you.", "Let"],
    ["Let me make sure I do both.Here", "is the checklist I saved to your workspace.", "Here"],
    ["I don't need any tool calls.Hel", "lo! How can I help?", "Hel"],
    ["I'll just provide a direct answer.", "1. **Lake Ladoga** \u2013 Russia,  about 17,700 km\u00b2\n2. ", ""],
    ["Done. Saved.", " I saved a budget table as `porto-budget.md`. ", ""],
  ] as const) {
    const made = generation([{ type: "reasoning", format: "unknown", content: [{ type: "reasoning_text", text: thought }] }, message(text)])
    assert.deepEqual(made.items, [{ kind: "text", text: head + text }], thought.slice(-12))
  }
  // Several parts and deltas of whitespace alone: the join between parts is the provider's, no trim at either side.
  assert.deepEqual(generation([message("Now", " I'll", " link", " to it.\n")]).items.map(item => item.kind === "text" ? item.text : ""), ["Now", " I'll", " link", " to it.\n"])
})
