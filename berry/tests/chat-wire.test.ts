import { test } from "node:test"
import assert from "node:assert/strict"
import type { Json } from "../tape/hash.ts"
import type { Context } from "../processor/compile.ts"
import { carrierOf, foldStream, readCompletion, wireMessages, wireTools } from "../adapters/chat-wire.ts"
import { openTape } from "../tape/tape.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import { descriptorOf } from "../tape/blob-store.ts"
import { ChatModel } from "../adapters/chat-model.ts"

const context = (messages: Context["messages"], system = "sys"): Context => ({ system, tools: [], messages, addresses: new Map(), shown: new Set(), size: 0 })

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

test("payloads on the wire: the carrier reads a payload the window names off memory and renders the dialect's part — `image/*` as an image_url data URI when the model reads images — beside the user's words; a payload loaded by a bundle's result follows the bundle after its tool messages (adjacency unbroken) as a delivered user message; a model that reads text alone, or a kind without a carrier, sends the words only", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  const picture = tape.append(await descriptorOf(tape.leaves, [png], "image/png", "world"))
  const clip = tape.append(await descriptorOf(tape.leaves, [new Uint8Array([1, 2, 3])], "video/mp4", "world"))
  const memory = { read: tape.read, leaves: tape.leaves }
  const window = context([
    { role: "user", blocks: [{ type: "text", text: "[#aaaaaaaaaaaa] what is this" }, { type: "payload", descriptor: picture, mediaType: "image/png", size: 4 }, { type: "payload", descriptor: clip, mediaType: "video/mp4", size: 3 }] },
    { role: "assistant", blocks: [{ type: "text", text: "[#bbbbbbbbbbbb] loading two" }, { type: "tool_use", id: "#bbbbbbbbbbbb:0", name: "load", input: { address: "#111111111111" } }, { type: "tool_use", id: "#bbbbbbbbbbbb:1", name: "load", input: { address: "#222222222222" } }] },
    { role: "tool", blocks: [{ type: "tool_result", tool_use_id: "#bbbbbbbbbbbb:0", content: "[#cccccccccccc] [#111111111111 bytes image/png 4b] — a binary payload: a program or a reading model takes it" }, { type: "payload", descriptor: picture, mediaType: "image/png", size: 4 }] },
    { role: "tool", blocks: [{ type: "tool_result", tool_use_id: "#bbbbbbbbbbbb:1", content: "[#dddddddddddd] words" }] },
  ])
  const uri = `data:image/png;base64,${Buffer.from(png).toString("base64")}`
  const seeing = wireMessages(window, carrierOf(["text", "image"], memory))
  assert.deepEqual(seeing[1], { role: "user", content: [{ type: "text", text: "[#aaaaaaaaaaaa] what is this" }, { type: "image_url", image_url: { url: uri } }] }) // the picture carried, the clip not (no carrier for video)
  assert.equal((seeing[2] as { role: string }).role, "assistant")
  assert.deepEqual(seeing[3], { role: "tool", tool_call_id: "call_bbbbbbbbbbbb_0", content: "[#cccccccccccc] [#111111111111 bytes image/png 4b] — a binary payload: a program or a reading model takes it" })
  assert.deepEqual(seeing[4], { role: "tool", tool_call_id: "call_bbbbbbbbbbbb_1", content: "[#dddddddddddd] words" }) // the bundle's second answer first — adjacency
  assert.deepEqual(seeing[5], { role: "user", content: [{ type: "image_url", image_url: { url: uri } }] }) // then the payload, delivered
  assert.equal(seeing.length, 6)
  const blind = wireMessages(window, carrierOf(["text"], memory))
  assert.deepEqual(blind[1], { role: "user", content: "[#aaaaaaaaaaaa] what is this" }) // a text model: words alone
  assert.equal(blind.length, 5)
  assert.deepEqual(wireMessages(window)[1], { role: "user", content: "[#aaaaaaaaaaaa] what is this" }) // no carrier at all: the same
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

test("the stream fold assembles the one payload and strips a streamed address column before the first delta reaches the watch", async () => {
  const chunks = async function* (): AsyncIterable<Json> {
    yield { choices: [{ delta: { role: "assistant", content: "[#abc" } }] }
    yield { choices: [{ delta: { content: "defabcdef]" } }] }
    yield { choices: [{ delta: { content: "\nhello" } }] }
    yield { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "da", arguments: "{" } }] } }] }
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "te", arguments: "}" } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 1 } }
  }
  const heard: string[] = []
  const forming: Readonly<{ name: string; chars: number }>[] = []
  const { payload } = await foldStream(chunks(), (event) => {
    if (event.kind === "delta") heard.push(event.text)
    if (event.kind === "call") forming.push({ name: event.name, chars: event.chars })
  })
  assert.deepEqual(heard, ["hello"])
  assert.deepEqual(forming, [{ name: "da", chars: 1 }, { name: "date", chars: 2 }]) // the call as it forms: its name and the volume of its arguments, fragment by fragment
  assert.deepEqual(readCompletion(payload), { stop: "halt", content: [{ kind: "text", text: "hello" }], call: { tool: "date", args: {} } })
  assert.deepEqual(wireTools([{ name: "date", description: "d", parameters: { type: "object" } }]), [{ type: "function", function: { name: "date", description: "d", parameters: { type: "object" } } }])
})

test("the echo of the column dies at the payload's reader too: a mimicked `[#…]` column — one or several — at the start of the words is not the model's words, wherever a provider's wrapper put it", () => {
  const one = readCompletion({ choices: [{ message: { content: "[#4b73ec7e1ee1] enough — on to the next" }, finish_reason: "stop" }] })
  assert.deepEqual(one, { stop: "halt", content: [{ kind: "text", text: "enough — on to the next" }] })
  const three = readCompletion({ choices: [{ message: { content: "[#01ac6ed43d6c] [#ad1a96e08ba0]\n[#cd9e7f5e7c8b] strange" }, finish_reason: "stop" }] })
  assert.deepEqual(three, { stop: "halt", content: [{ kind: "text", text: "strange" }] })
  const cited = readCompletion({ choices: [{ message: { content: "see [#01ac6ed43d6c] for the report" }, finish_reason: "stop" }] }) // a citation inside the words stands
  assert.deepEqual(cited.content, [{ kind: "text", text: "see [#01ac6ed43d6c] for the report" }])
  const empty = readCompletion({ choices: [{ message: { content: "[#01ac6ed43d6c] " }, finish_reason: "stop" }] })
  assert.deepEqual(empty, { stop: "halt", content: [] }) // nothing but the echo: an empty turn (the processor traps it)
})

test("the stream fold keeps a leaked think wrapper out of the words: the wrapper and what it holds are reasoning (the volume reaches the watch), a dangling closing tag dies, a wrapper mid-sentence dies, and the mimicked column after a wrapper dies like the one at byte zero", async () => {
  const stream = (...pieces: string[]): AsyncIterable<Json> => (async function* () { for (const text of pieces) yield { choices: [{ delta: { content: text } }] } })()
  const heard: string[] = []
  let volume = 0
  const watch = (event: { kind: string; text?: string; chars?: number }): void => {
    if (event.kind === "delta") heard.push(event.text as string)
    if (event.kind === "reasoning") volume = event.chars as number
  }
  const wrapped = await foldStream(stream("<mm:think>let me see", " … more thought</mm:th", "ink>[#abcdefabcdef] hello", " world"), watch as never)
  assert.equal(heard.join(""), "hello world")
  assert.ok(volume > 20)
  assert.deepEqual(readCompletion(wrapped.payload), { stop: "halt", content: [{ kind: "text", text: "hello world" }] })
  heard.length = 0
  const dangling = await foldStream(stream("</mm:think>[#abcdefabcdef] ", "hi there"), watch as never)
  assert.equal(heard.join(""), "hi there")
  assert.deepEqual(readCompletion(dangling.payload).content, [{ kind: "text", text: "hi there" }])
  heard.length = 0
  const mid = await foldStream(stream("a thought: <think>hmm</think> b", "<c>"), watch as never)
  assert.equal(heard.join(""), "a thought:  b<c>") // a real tag stays; only the wrapper dies
  assert.deepEqual(readCompletion(mid.payload).content, [{ kind: "text", text: "a thought:  b<c>" }])
  heard.length = 0
  const open = await foldStream(stream("words <mm:think>and then only thinking to the end"), watch as never)
  assert.equal(heard.join(""), "words ")
  assert.deepEqual(readCompletion(open.payload).content, [{ kind: "text", text: "words " }])
})


test("the words begin at their first character: leading whitespace — the blank lines a cut wrapper leaves, an opening newline — is no word, and a mimicked column behind it dies; columns repeated through the stream die one after another; the payload's reader agrees", async () => {
  const stream = (...pieces: string[]): AsyncIterable<Json> => (async function* () { for (const text of pieces) yield { choices: [{ delta: { content: text } }] } })()
  const heard: string[] = []
  const watch = (event: { kind: string; text?: string }): void => void (event.kind === "delta" && heard.push(event.text as string))
  const cut = await foldStream(stream("<think>x</think>\n\n[#abcdefabcdef] hello"), watch as never)
  assert.equal(heard.join(""), "hello")
  assert.deepEqual(readCompletion(cut.payload).content, [{ kind: "text", text: "hello" }])
  heard.length = 0
  const opening = await foldStream(stream("\n", "\nplain words"), watch as never)
  assert.equal(heard.join(""), "plain words")
  assert.deepEqual(readCompletion(opening.payload).content, [{ kind: "text", text: "plain words" }])
  heard.length = 0
  const three = await foldStream(stream("[#01ac6ed43d6c] [#ad1a96e08b", "a0]\n[#cd9e7f5e7c8b] strange"), watch as never)
  assert.equal(heard.join(""), "strange")
  heard.length = 0
  const blank = await foldStream(stream("  ", "\n"), watch as never)
  assert.deepEqual(heard, [])
  assert.deepEqual(readCompletion(blank.payload).content, []) // nothing but whitespace: an empty turn (the processor traps it)
  assert.deepEqual(readCompletion({ choices: [{ message: { content: "\n\n[#01ac6ed43d6c] words" }, finish_reason: "stop" }] }).content, [{ kind: "text", text: "words" }])
  assert.deepEqual(readCompletion({ choices: [{ message: { content: "\n  hi" }, finish_reason: "stop" }] }).content, [{ kind: "text", text: "hi" }])
  assert.deepEqual(readCompletion({ choices: [{ message: { content: "mid [#01ac6ed43d6c] cite" }, finish_reason: "stop" }] }).content, [{ kind: "text", text: "mid [#01ac6ed43d6c] cite" }]) // a citation inside the words stands
})

test("a pinned upstream rides the router's wire as its routing word — the hosts in order, no fallback; an unpinned entry carries none, and an endpoint that is its own host never does", async () => {
  const seen: { [key: string]: Json }[] = []
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init)
    seen.push(JSON.parse(await request.text()) as { [key: string]: Json })
    const chunks = [{ choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]
    return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } })
  }
  const ctx = context([{ role: "user", blocks: [{ type: "text", text: "hi" }] }])
  const pinned = new ChatModel({ protocol: "openrouter", key: "k", wire: "vendor/model", upstream: ["Vendor", "Other"], fetch: fetcher })
  assert.deepEqual((await pinned.complete(ctx)).content, [{ kind: "text", text: "ok" }])
  assert.deepEqual(seen[0]?.["provider"], { order: ["Vendor", "Other"], allow_fallbacks: false })
  await new ChatModel({ protocol: "openrouter", key: "k", wire: "vendor/model", fetch: fetcher }).complete(ctx)
  assert.equal(seen[1]?.["provider"], undefined)
  await new ChatModel({ protocol: "openai", key: "k", wire: "m", baseUrl: "https://example.test/v1", upstream: ["Vendor"], fetch: fetcher }).complete(ctx)
  assert.equal(seen[2]?.["provider"], undefined) // the word does not exist on a wire that is its own host
})
