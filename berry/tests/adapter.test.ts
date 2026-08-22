import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Hash, Json } from "../tape/hash.ts"
import { canonicalText, addressOf } from "../tape/hash.ts"
import { draftOf, encodeDraft } from "../tape/block.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { readerOf } from "../tape/closure.ts"
import { switchboard } from "../adapters/switchboard.ts"
import { treeOf } from "../world/tree.ts"
import type { Context } from "../processor/compile.ts"
import { MemoryBlobStore, MemoryTape } from "../adapters/memory-storage.ts"
import { Processor } from "../processor/processor.ts"
import { writeRegister } from "../processor/registers.ts"
import { Port } from "../world/port.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { VISION_LIMIT_BYTES, foldStream, readCompletion, wireMessages, wireTools } from "../adapters/chat-wire.ts"
import { INSTRUCTION_TOOLS } from "../processor/instructions.ts"
import { ChatModel } from "../adapters/chat-model.ts"
import type { StreamEvent } from "../model/model.ts"
import { parseCatalog, readCatalog } from "../model/catalog.ts"
import { WEB_SEARCH_TOOL, serperSearch } from "../adapters/serper.ts"
import { webFetch } from "../adapters/web-fetch.ts"
import { readToolDefinitions } from "../world/tools.ts"
import { assembleModel } from "../adapters/assemble.ts"

/**
 * Adapter conformance (§4): vendor dialects die at the adapter — the
 * machine sees only the canonical vocabulary; the trap table projects
 * whole and narrows by the mask; pairing rides the machine's own topology.
 */

const CATALOG_PATH = join(import.meta.dirname, "..", "catalog", "models.yaml")

const vendorSays = (message: Json, finish: Json): Json => ({ choices: [{ message, finish_reason: finish }] })

/** The wire STREAMS — one road: a vendor answer as the chunks the model
 * folds back into it (the whole message as one delta, calls numbered by
 * slot, the finish reason on a closing chunk, [DONE] last). */
const streams = (payload: Json): Response => {
  const choice = ((payload as { choices?: { message?: { [key: string]: Json }; finish_reason?: Json }[] }).choices ?? [])[0]
  const message = choice?.message ?? {}
  const calls = message["tool_calls"]
  const delta = { ...message, ...(Array.isArray(calls) ? { tool_calls: calls.map((held, index) => ({ index, ...(held as { [key: string]: Json }) })) } : {}) }
  const chunks: Json[] = [
    { choices: [{ index: 0, delta, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: choice?.finish_reason ?? "stop" }] },
  ]
  return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
}

test("every vendor stop notation dies at the adapter — the four canonical stops come back", () => {
  assert.equal(readCompletion(vendorSays({ content: "done" }, "stop")).stop, "halt")
  assert.equal(readCompletion(vendorSays({ content: "cut " }, "length")).stop, "watchdog")
  assert.equal(readCompletion(vendorSays({ content: "" }, "content_filter")).stop, "policy")
  const trapped = readCompletion(
    vendorSays({ tool_calls: [{ id: "x", function: { name: "bind", arguments: '{"name":"a","value":null}' } }] }, "tool_calls"),
  )
  assert.equal(trapped.stop, "trap")
  assert.deepEqual(trapped.call, { tool: "bind", args: { name: "a", value: null } })
})

test("a provider's quirk dies in its own adapter — openrouter strips leaked reasoning wrappers, the shared reader stays clean", async () => {
  const answers = [
    "</mm:think>Done — the register moved.", // the live test: a dangling closer, its opening half stripped upstream
    "<think>secret plan</think>\n\nThe answer is 42.", // a matched block excises whole
    "Done.<mm:think>and now I will", // a dangling opener: reasoning runs to the end
    "<mm:think>only thoughts</mm:think>", // nothing but reasoning: no text part at all
    "\n\nHello there!", // the bare leading newlines an upstream strip leaves behind
  ]
  const fetcher: typeof globalThis.fetch = async () =>
    streams({
      id: "gen-1",
      created: 1,
      model: "m",
      object: "chat.completion",
      system_fingerprint: null,
      choices: [{ index: 0, message: { role: "assistant", content: answers.shift() ?? "" }, finish_reason: "stop" }],
    })
  const model = new ChatModel({ protocol: "openrouter", key: "k", wire: "minimax/minimax-m3", fetch: fetcher })
  const ask = () => model.complete({ system: [], messages: [] })
  assert.deepEqual((await ask()).content, [{ kind: "text", text: "Done — the register moved." }])
  assert.deepEqual((await ask()).content, [{ kind: "text", text: "The answer is 42." }])
  assert.deepEqual((await ask()).content, [{ kind: "text", text: "Done." }])
  assert.deepEqual((await ask()).content, [])
  assert.deepEqual((await ask()).content, [{ kind: "text", text: "Hello there!" }])
  // the shared reader keeps the words verbatim: quirks never live there
  const shared = readCompletion(vendorSays({ content: "</mm:think>kept" }, "stop"))
  assert.deepEqual(shared.content, [{ kind: "text", text: "</mm:think>kept" }])
})

test("arguments read tolerantly — unparseable args pass through raw, a prefixed tool name strips", () => {
  const completion = readCompletion(
    vendorSays({ tool_calls: [{ function: { name: "functions.load", arguments: "not json" } }] }, "tool_calls"),
  )
  assert.equal(completion.call?.tool, "load")
  assert.equal(completion.call?.args, "not json") // the service reads tolerantly and states on the fault
})

test("the declared set projects whole and the wire never drifts from it — the table minus the fold's word (close), one test pins both", () => {
  assert.deepEqual(Object.keys(INSTRUCTION_TOOLS).sort(), Object.keys(TRAP_TABLE).filter((name) => name !== "close").sort())
  assert.equal(wireTools(undefined).length, Object.keys(INSTRUCTION_TOOLS).length)
  const narrowed = wireTools(["bind", "load"]) as readonly { [key: string]: Json }[]
  assert.equal(narrowed.length, 2)
})

test("the compiler projects the mask — a masked head's context names exactly its tools", async () => {
  const tape = new MemoryTape()
  const model = new ScriptedModel([
    trap("mask", { tools: ["bind", "mask", "load"] }),
    say("narrowed"),
    say("after mask"),
  ])
  const processor = new Processor(tape, model)
  const port = new Port(processor)
  port.deliver("begin")
  await processor.drain()
  port.deliver("again")
  await processor.drain()
  const last = model.contexts[model.contexts.length - 1]
  assert.deepEqual(last?.tools, ["bind", "mask", "load"])
  assert.equal(model.contexts[0]?.tools, undefined) // unmasked: the whole table projects
})

test("pairing rides the machine's own topology — the wire call id is the trap output's tape address", () => {
  const context: Context = {
    system: [[{ kind: "text", text: "standing" }]] as unknown as Json[],
    messages: [
      { role: "user", content: [{ kind: "text", text: "hello" }] },
      { role: "assistant", stop: "trap", content: [], call: { tool: "load", args: { name: "doc" } } },
      { role: "result", call: "sha256:" + "a".repeat(64), content: [{ kind: "json", value: { loaded: "x" } }] },
      { role: "assistant", stop: "halt", content: [{ kind: "text", text: "done" }] },
    ] as unknown as Json[],
  }
  const wire = wireMessages(context) as readonly { [key: string]: Json }[]
  assert.equal(wire[0]?.["role"], "system")
  const assistant = wire.find((held) => held["role"] === "assistant" && held["tool_calls"] !== undefined)
  assert.ok(assistant !== undefined)
  const calls = assistant["tool_calls"] as readonly { [key: string]: Json }[]
  const id = calls[0]?.["id"]
  assert.equal(id, "a".repeat(64)) // the bare digest: the address inside the dialect's 64-char id cap
  const toolMessage = wire.find((held) => held["role"] === "tool")
  assert.ok(toolMessage !== undefined)
  assert.equal(toolMessage["tool_call_id"], id) // both sides carry the same address
})

test("the wire carries the BUNDLE both ways — every issued call reads in, every slot pairs by its own id", () => {
  // in: several vendor tool_calls become `calls` in issue order (one
  // stays the lone `call` grammar — observed above)
  const issued = readCompletion(
    vendorSays(
      {
        tool_calls: [
          { id: "a", function: { name: "load", arguments: '{"name":"one"}' } },
          { id: "b", function: { name: "load", arguments: '{"name":"two"}' } },
        ],
      },
      "tool_calls",
    ),
  )
  assert.equal(issued.stop, "trap")
  assert.equal(issued.call, undefined)
  assert.deepEqual(issued.calls, [
    { tool: "load", args: { name: "one" } },
    { tool: "load", args: { name: "two" } },
  ])
  // out: the assistant message carries BOTH tool_calls, and each result
  // message pairs its own slot by `at`
  const address = "sha256:" + "c".repeat(64)
  const context: Context = {
    system: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "go" }] },
      {
        role: "assistant",
        stop: "trap",
        content: [],
        calls: [
          { tool: "load", args: { name: "one" } },
          { tool: "load", args: { name: "two" } },
        ],
      },
      { role: "result", call: address, content: [{ kind: "json", value: { loaded: "one" } }] },
      { role: "result", call: address, content: [{ kind: "json", value: { loaded: "two" } }], at: 1 },
    ] as unknown as Json[],
  }
  const wire = wireMessages(context) as readonly { [key: string]: Json }[]
  const assistant = wire.find((held) => held["role"] === "assistant" && held["tool_calls"] !== undefined)
  assert.ok(assistant !== undefined)
  const calls = assistant["tool_calls"] as readonly { [key: string]: Json }[]
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0]?.["id"], calls[1]?.["id"]) // one id per slot, unique inside the cap
  const tools = wire.filter((held) => held["role"] === "tool")
  assert.equal(tools.length, 2)
  assert.equal(tools[0]?.["tool_call_id"], calls[0]?.["id"])
  assert.equal(tools[1]?.["tool_call_id"], calls[1]?.["id"])
})

test("a result whose trap fell outside the window renders as delivered information, never a broken wire pair", () => {
  const context: Context = {
    system: [],
    messages: [
      { role: "result", call: "sha256:" + "b".repeat(64), content: [{ kind: "text", text: "orphan" }] },
      { role: "user", content: [{ kind: "text", text: "next" }] },
    ] as unknown as Json[],
  }
  const wire = wireMessages(context) as readonly { [key: string]: Json }[]
  assert.ok(wire.every((held) => held["role"] !== "tool")) // no tool message without its call
  assert.equal(wire[0]?.["role"], "user")
  assert.equal(wire[0]?.["content"], "orphan")
})

test("the openai model rides the official library — request carries model, tools and max_completion_tokens", async () => {
  let seen: { url: string; body: { [key: string]: Json } } | undefined
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    seen = { url: String(input), body: JSON.parse(String(init?.body)) as { [key: string]: Json } }
    return streams(vendorSays({ role: "assistant", content: "wired" }, "stop"))
  }
  const model = new ChatModel({ protocol: "openai", key: "k", wire: "gpt-x", baseUrl: "https://example.test/v1", maxOutput: 512, temperature: 0, fetch: fetcher })
  const completion = await model.complete({
    system: [],
    messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }] as unknown as Json[],
  })
  assert.deepEqual(completion, { stop: "halt", content: [{ kind: "text", text: "wired" }] })
  assert.ok(seen !== undefined)
  assert.match(seen.url, /\/chat\/completions/)
  assert.equal(seen.body["model"], "gpt-x")
  assert.equal(seen.body["max_completion_tokens"], 512) // the dialect nuance lives in the vendor adapter
  assert.equal(seen.body["temperature"], 0)
  assert.equal((seen.body["tools"] as Json[]).length, Object.keys(INSTRUCTION_TOOLS).length)
})

test("the openrouter model speaks the REST wire — the endpoint's own notations, no client-library opinion between", async () => {
  let seen: { url: string; body: { [key: string]: Json } } | undefined
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init)
    seen = { url: request.url, body: JSON.parse(await request.text()) as { [key: string]: Json } }
    return streams({
      id: "gen-1",
      created: 1,
      model: "m",
      object: "chat.completion",
      system_fingerprint: null,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "load", arguments: '{"name":"notes"}' } }] },
          finish_reason: "tool_calls",
        },
      ],
    })
  }
  const model = new ChatModel({ protocol: "openrouter", key: "k", wire: "vendor/model", maxOutput: 256, fetch: fetcher })
  const completion = await model.complete({
    system: [],
    messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }] as unknown as Json[],
  })
  assert.equal(completion.stop, "trap") // the parsed camel result came back through the one reader
  assert.deepEqual(completion.call, { tool: "load", args: { name: "notes" } })
  assert.ok(seen !== undefined)
  assert.match(seen.url, /openrouter/)
  assert.equal(seen.body["model"], "vendor/model")
  assert.equal(seen.body["max_tokens"], 256) // this endpoint's own cap notation
  assert.equal((seen.body["tools"] as Json[]).length, Object.keys(INSTRUCTION_TOOLS).length)
})

test("the model streams — ONE road: the watch hears the deltas and the reasoning's volume in order, and the fold assembles the very completion the whole answer would have been, a bundle's call fragments joined by slot", async () => {
  const chunks: Json[] = [
    { choices: [{ index: 0, delta: { role: "assistant", content: "Hel" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: "lo", reasoning: "hmm" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c0", type: "function", function: { name: "lo", arguments: '{"na' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "c1", type: "function", function: { name: "bind", arguments: '{"name":"a","value":null}' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "ad", arguments: 'me":"x"}' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 3, completion_tokens: 5 } },
  ]
  const fetcher: typeof globalThis.fetch = async () =>
    new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } })
  const heard: StreamEvent[] = []
  const model = new ChatModel({ protocol: "openai", key: "k", wire: "m", baseUrl: "https://example.test/v1", fetch: fetcher, listener: (event) => heard.push(event) })
  const completion = await model.complete({ system: [], messages: [] })
  // the fold's payload reads as the whole answer would: text, then the bundle in slot order
  assert.deepEqual(
    completion,
    readCompletion(
      vendorSays(
        { content: "Hello", tool_calls: [{ id: "c0", function: { name: "load", arguments: '{"name":"x"}' } }, { id: "c1", function: { name: "bind", arguments: '{"name":"a","value":null}' } }] },
        "tool_calls",
      ),
    ),
  )
  // the transient, in arrival order: the start (the request left), words, the sign of life, the end — never a record of its own
  assert.deepEqual(heard, [{ kind: "start" }, { kind: "delta", text: "Hel" }, { kind: "delta", text: "lo" }, { kind: "reasoning", chars: 3 }, { kind: "done" }])
})

test("a split address-column echo reaches neither the transient nor the folded completion", async () => {
  const chunks: Json[] = [
    { choices: [{ index: 0, delta: { content: "[01aae" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: "2c46667]" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: "I have everything" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]
  const stream = async function* (): AsyncIterable<Json> {
    for (const chunk of chunks) yield chunk
  }
  const heard: StreamEvent[] = []
  const folded = await foldStream(stream(), (event) => heard.push(event))
  assert.deepEqual(heard, [{ kind: "delta", text: "I have everything" }])
  assert.deepEqual(readCompletion(folded.payload).content, [{ kind: "text", text: "I have everything" }])
})

test("a stream torn after its first event is the carrier's fault whole — the pass throws, the watch hears the cut, nothing is spliced", async () => {
  const encoder = new TextEncoder()
  let pulls = 0
  const fetcher: typeof globalThis.fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        // the first pull is the event, the second the tear
        pull(controller) {
          pulls += 1
          if (pulls === 1) controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"half"},"finish_reason":null}]}\n\n'))
          else controller.error(new Error("wire torn"))
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    )
  const heard: StreamEvent[] = []
  const model = new ChatModel({ protocol: "openai", key: "k", wire: "m", baseUrl: "https://example.test/v1", fetch: fetcher, listener: (event) => heard.push(event) })
  await assert.rejects(model.complete({ system: [], messages: [] }))
  assert.deepEqual(heard, [{ kind: "start" }, { kind: "delta", text: "half" }, { kind: "abort" }])
})

test("a wire refusal throws with the violated seam named — never an empty success", async () => {
  const fetcher: typeof globalThis.fetch = async () =>
    new Response('{"error":{"message":"bad key"}}', { status: 401, headers: { "content-type": "application/json" } })
  const model = new ChatModel({ protocol: "openai", key: "k", wire: "m", baseUrl: "https://example.test/v1", fetch: fetcher })
  await assert.rejects(model.complete({ system: [], messages: [] }), /openai m: .*401|key/i)
})

test("the catalog reads whole — every entry resolves its provider; diagnostics name the fix", () => {
  const catalog = readCatalog(CATALOG_PATH)
  assert.ok(catalog.models.size >= 4)
  for (const entry of catalog.models.values()) {
    assert.ok(catalog.providers.has(entry.provider.name))
    assert.ok(entry.provider.protocol === "openai" || entry.provider.protocol === "openrouter")
  }
  assert.throws(() => assembleModel(catalog, "no-such-model"), /not in the catalog — listed:/)
  assert.throws(() => assembleModel(catalog, "gpt-4o-mini", {}), /set OPENROUTER_API_KEY/)
  // the protocol picks the dialect row: the model wears the catalog's word
  assert.equal((assembleModel(catalog, "gpt-4o-mini", { OPENROUTER_API_KEY: "k" }) as ChatModel).protocol, "openrouter")
  assert.equal((assembleModel(catalog, "gpt-5", { OPENAI_API_KEY: "k" }) as ChatModel).protocol, "openai")
  // the catalog is the ONE source of models: a vendor/model notation does
  // NOT ride ad hoc — that road once configured a live machine blind, and the
  // silently degraded model read as a vision bug
  assert.throws(() => assembleModel(catalog, "some-vendor/some-model", { OPENROUTER_API_KEY: "k" }), /not in the catalog/)
})

test("a broken catalog refuses at the seam — unknown provider and unknown protocol state", () => {
  assert.throws(
    () => parseCatalog("providers: {}\nmodels:\n  x:\n    provider: ghost\n    wire: g\n"),
    /unknown provider ghost/,
  )
  assert.throws(
    () => parseCatalog("providers:\n  p:\n    protocol: soap\n    auth_env: E\nmodels: {}\n"),
    /unknown protocol soap — known: openai, openrouter/,
  )
})

test("the catalog carries modalities — reads and emits parse with a text floor, and junk refuses at the seam", () => {
  const catalog = readCatalog(CATALOG_PATH)
  assert.deepEqual(catalog.models.get("gpt-4o-mini")?.reads, ["text", "image"])
  assert.deepEqual(catalog.models.get("qwen3-coder")?.reads, ["text"]) // the floor, by default
  assert.deepEqual(catalog.models.get("qwen3-coder")?.emits, ["text"])
  assert.throws(
    () => parseCatalog("providers:\n  p:\n    protocol: openai\n    auth_env: E\nmodels:\n  x:\n    provider: p\n    wire: v\n    reads: []\n"),
    /non-empty list of modality words/,
  )
})

test("vision at the seam — a withVision model unfolds the image descriptor; text and the blind stay on the plain wire", async () => {
  const tape = new MemoryTape()
  const blobs = new MemoryBlobStore()
  const payload = new Uint8Array([1, 2, 3])
  const blob = blobs.write(payload)
  const descriptor = tape.append(encodeDraft(draftOf({ kind: "bytes", blob, mediaType: "image/png", size: 3 }, "world")))
  const tombstone = tape.append(encodeDraft(draftOf({ kind: "bytes", blob: addressOf(new Uint8Array([9])), mediaType: "image/png", size: 1 }, "world")))
  const bodies: { [key: string]: Json }[] = []
  const fetcher: typeof globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as { [key: string]: Json })
    return streams(vendorSays({ content: "seen" }, "stop"))
  }
  const context: Context = {
    system: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "plain words" }] },
      { role: "user", content: [{ kind: "text", text: "look" }, { kind: "block", block: descriptor as string }] },
      { role: "user", content: [{ kind: "block", block: tombstone as string }] },
    ] as unknown as Json[],
  }
  const withVision = new ChatModel({
    protocol: "openai",
    key: "k",
    wire: "m",
    baseUrl: "https://example.test/v1",
    fetch: fetcher,
    vision: { read: readerOf(tape), bytes: blobs, reads: ["text", "image"] },
  })
  await withVision.complete(context)
  const seen = bodies[0]?.["messages"] as { [key: string]: Json }[]
  assert.equal(seen[0]?.["content"], "plain words") // text-only stays the plain string: the cache prefix never moves
  assert.deepEqual(seen[1]?.["content"], [
    { type: "text", text: "look" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(payload).toString("base64")}` } },
  ])
  assert.equal(seen[2]?.["content"], tombstone as string) // a dead key writes its address: the skeleton outlives the flesh
  const blind = new ChatModel({ protocol: "openai", key: "k", wire: "m", baseUrl: "https://example.test/v1", fetch: fetcher })
  await blind.complete(context)
  const unseen = bodies[1]?.["messages"] as { [key: string]: Json }[]
  assert.equal(unseen[1]?.["content"], `look\n${descriptor}`) // no vision granted: the address writes as it always did
})

test("a withVision model SEES what it loaded — a result's picture rides one user message after the bundle's last pair, captioned by its address; the tool wire stays text; blind stays plain", async () => {
  const tape = new MemoryTape()
  const blobs = new MemoryBlobStore()
  const payload = new Uint8Array([4, 5, 6])
  const blob = blobs.write(payload)
  const descriptor = tape.append(encodeDraft(draftOf({ kind: "bytes", blob, mediaType: "image/png", size: 3 }, "world")))
  const bodies: { [key: string]: Json }[] = []
  const fetcher: typeof globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as { [key: string]: Json })
    return streams(vendorSays({ content: "seen" }, "stop"))
  }
  const call = `sha256:${"a".repeat(64)}`
  const loaded = { kind: "json", value: { loaded: descriptor as string, kind: "bytes", mediaType: "image/png", size: 3 } }
  const picture = { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(payload).toString("base64")}` } }
  // a two-slot bundle: the picture commits in slot 0, words in slot 1 — the
  // the media must wait for the LAST result, the dialect admits no other role
  // between an assistant's calls and its tool messages
  const context: Context = {
    system: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "show me" }] },
      { role: "assistant", stop: "trap", content: [], calls: [{ tool: "load", args: { name: "disk/workspace/a.png" } }, { tool: "load", args: { name: "disk/system.md" } }] },
      { role: "result", call, content: [loaded, { kind: "block", block: descriptor as string }] },
      { role: "result", call, at: 1, content: [{ kind: "text", text: "words" }] },
    ] as unknown as Json[],
  }
  const withVision = new ChatModel({
    protocol: "openai",
    key: "k",
    wire: "m",
    baseUrl: "https://example.test/v1",
    fetch: fetcher,
    vision: { read: readerOf(tape), bytes: blobs, reads: ["text", "image"] },
  })
  await withVision.complete(context)
  const seen = bodies[0]?.["messages"] as { [key: string]: Json }[]
  assert.deepEqual(
    seen.map((held) => held["role"]),
    ["user", "assistant", "tool", "tool", "user"],
  )
  assert.equal(seen[2]?.["content"], `${JSON.stringify(loaded.value)}\n${descriptor}`) // the tool wire stays text: the skeleton
  assert.deepEqual(seen[4]?.["content"], [{ type: "text", text: descriptor as string }, picture]) // the media, captioned by the address
  // the window that begins mid-pair: the delivered information carries its media too
  await withVision.complete({ system: [], messages: [{ role: "result", call, content: [loaded, { kind: "block", block: descriptor as string }] }] as unknown as Json[] })
  const cut = bodies[1]?.["messages"] as { [key: string]: Json }[]
  assert.deepEqual(cut[0]?.["content"], [{ type: "text", text: `${JSON.stringify(loaded.value)}\n${descriptor}` }, { type: "text", text: descriptor as string }, picture])
  const blind = new ChatModel({ protocol: "openai", key: "k", wire: "m", baseUrl: "https://example.test/v1", fetch: fetcher })
  await blind.complete(context)
  const unseen = bodies[2]?.["messages"] as { [key: string]: Json }[]
  assert.deepEqual(
    unseen.map((held) => held["role"]),
    ["user", "assistant", "tool", "tool"],
  ) // no vision granted: nothing rides, the wire never moves
})

test("modality is granted per model — a video-reading model unfolds video_url, an image-only model writes the address", async () => {
  const bodies: { [key: string]: Json }[] = []
  const fetcher: typeof globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as { [key: string]: Json })
    return streams({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] })
  }
  const tape = new MemoryTape()
  const processor = new Processor(tape, new ScriptedModel([]))
  const port = new Port(processor)
  const blobs = new MemoryBlobStore()
  const clip = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]) // an mp4's lead bytes
  const blob = blobs.write(clip)
  const [held] = port.commit([draftOf({ kind: "bytes", blob, mediaType: "video/mp4", size: clip.length }, "world")])
  assert.ok(held !== undefined)
  const context = {
    system: [],
    messages: [{ role: "user", content: [{ kind: "text", text: "watch" }, { kind: "block", block: held.id as string }] }] as unknown as Json[],
  }
  const watcher = new ChatModel({
    protocol: "openai",
    key: "k",
    wire: "m",
    baseUrl: "https://example.test/v1",
    fetch: fetcher,
    vision: { read: readerOf(tape), bytes: blobs, reads: ["text", "image", "video"] },
  })
  await watcher.complete(context)
  const seen = bodies[0]?.["messages"] as { [key: string]: Json }[]
  assert.deepEqual(seen[0]?.["content"], [
    { type: "text", text: "watch" },
    { type: "video_url", video_url: { url: `data:video/mp4;base64,${Buffer.from(clip).toString("base64")}` } },
  ])
  const imageOnly = new ChatModel({
    protocol: "openai",
    key: "k",
    wire: "m",
    baseUrl: "https://example.test/v1",
    fetch: fetcher,
    vision: { read: readerOf(tape), bytes: blobs, reads: ["text", "image"] },
  })
  await imageOnly.complete(context)
  const unseen = bodies[1]?.["messages"] as { [key: string]: Json }[]
  // video is not granted: the skip STATES itself where the address stood —
  // the model's own modalities and the transform road, never a silent
  // descriptor the model cannot tell from one whose bytes rode beside it
  assert.equal(
    unseen[0]?.["content"],
    `watch\n${held.id} (video/mp4, 8 bytes — video is not a modality this model reads [text, image]; a program can transform it into one it reads, frames or pages as images)`,
  )
})

test("vision is the LIVE region's — bytes unfold only behind the last assistant message; an answered input and a settled result write their addresses, a fresh load looks again, and a unit past the ceiling states its skip", async () => {
  const tape = new MemoryTape()
  const blobs = new MemoryBlobStore()
  const payload = new Uint8Array([7, 8, 9])
  const blob = blobs.write(payload)
  const descriptor = tape.append(encodeDraft(draftOf({ kind: "bytes", blob, mediaType: "image/png", size: 3 }, "world")))
  const picture = { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(payload).toString("base64")}` } }
  // a descriptor whose stated size is past the ceiling: the bytes stand
  // on the blob store (the size is the record's word), the unfold refuses
  const huge = tape.append(encodeDraft(draftOf({ kind: "bytes", blob, mediaType: "image/png", size: VISION_LIMIT_BYTES + 1 }, "world")))
  const bodies: { [key: string]: Json }[] = []
  const fetcher: typeof globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as { [key: string]: Json })
    return streams(vendorSays({ content: "seen" }, "stop"))
  }
  const withVision = new ChatModel({
    protocol: "openai",
    key: "k",
    wire: "m",
    baseUrl: "https://example.test/v1",
    fetch: fetcher,
    vision: { read: readerOf(tape), bytes: blobs, reads: ["text", "image"] },
  })
  const call = `sha256:${"b".repeat(64)}`
  const image = { kind: "block", block: descriptor as string }
  const loaded = { kind: "json", value: { loaded: descriptor as string, kind: "bytes", mediaType: "image/png", size: 3 } }
  // the input that showed the picture was answered (an assistant stands
  // behind it) and the load that looked at it settled (another assistant
  // behind that): both are history — addresses, no bytes; only the
  // pending input and the fresh load behind the LAST assistant unfold
  await withVision.complete({
    system: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "look" }, image] },
      { role: "assistant", stop: "trap", content: [], call: { tool: "load", args: { name: descriptor as string } } },
      { role: "result", call, content: [loaded, image] },
      { role: "assistant", stop: "halt", content: [{ kind: "text", text: "a cat" }] },
      { role: "user", content: [{ kind: "text", text: "and this one?" }, { kind: "block", block: huge as string }] },
    ] as unknown as Json[],
  })
  const history = bodies[0]?.["messages"] as { [key: string]: Json }[]
  assert.deepEqual(
    history.map((held) => held["role"]),
    ["user", "assistant", "tool", "assistant", "user"],
  ) // no media message after the settled load: history carries nothing
  assert.equal(history[0]?.["content"], `look\n${descriptor}`) // the answered input: its address, not its bytes
  assert.equal(history[2]?.["content"], `${JSON.stringify(loaded.value)}\n${descriptor}`)
  assert.equal(
    history[4]?.["content"],
    `and this one?\n${huge} (image/png, ${VISION_LIMIT_BYTES + 1} bytes — past the ${VISION_LIMIT_BYTES}-byte vision limit; a program can cut, scale or transcode it)`,
  ) // live, granted, too big: the skip states itself
  // the same picture loaded again behind the last assistant: the model
  // looks again — the bundle's media ride after its result
  await withVision.complete({
    system: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "look" }, image] },
      { role: "assistant", stop: "halt", content: [{ kind: "text", text: "a cat" }] },
      { role: "user", content: [{ kind: "text", text: "which corner?" }] },
      { role: "assistant", stop: "trap", content: [], call: { tool: "load", args: { name: descriptor as string } } },
      { role: "result", call, content: [loaded, image] },
    ] as unknown as Json[],
  })
  const again = bodies[1]?.["messages"] as { [key: string]: Json }[]
  assert.deepEqual(
    again.map((held) => held["role"]),
    ["user", "assistant", "user", "assistant", "tool", "user"],
  )
  assert.equal(again[0]?.["content"], `look\n${descriptor}`) // still history
  assert.deepEqual(again[5]?.["content"], [{ type: "text", text: descriptor as string }, picture]) // the fresh look
})

test("a user tool projects beside the machine instructions and narrows under the same mask", () => {
  const extra = [{ name: "web-search", description: "search the web", parameters: { type: "object" } }]
  const whole = wireTools(undefined, extra) as readonly { [key: string]: Json }[]
  assert.equal(whole.length, Object.keys(INSTRUCTION_TOOLS).length + 1)
  const narrowed = wireTools(["bind", "web-search"], extra)
  assert.equal(narrowed.length, 2)
  assert.equal(wireTools(["bind"], extra).length, 1) // the mask hides the tool like any instruction
})

test("the partition declares user tools and junk states; a resident wire never comes from the disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-tools-"))
  try {
    writeFileSync(join(dir, "mine.json"), JSON.stringify({ name: "my-tool", description: "a user tool" }), "utf8")
    assert.deepEqual(
      readToolDefinitions(dir).map((held) => held.name),
      ["my-tool"],
    ) // a lawful declaration reads whole
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ name: "tools/web", description: "x" }), "utf8")
    assert.throws(() => readToolDefinitions(dir), /name must match/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // control rides the code: the tool's wire stands beside its handler
  assert.equal(WEB_SEARCH_TOOL.name, "web-search")
  assert.ok(WEB_SEARCH_TOOL.description.length > 0)
})

test("the serper model searches through the privileged layer — tolerant args, diagnostic faults, mapped results", async () => {
  let seen: { url: string; body: { [key: string]: Json }; key: string | undefined } | undefined
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    const headers = (init?.headers ?? {}) as { [key: string]: string }
    seen = { url: String(input), body: JSON.parse(String(init?.body)) as { [key: string]: Json }, key: headers["x-api-key"] }
    return new Response(
      JSON.stringify({ organic: [{ title: "Berry", link: "https://b", snippet: "a machine" }, { title: "x", link: "y", snippet: "z" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }
  const service = serperSearch({ key: "k", fetcher })
  const ctx = { read: () => undefined, registers: undefined, args: "berry machine" }
  const outcome = await service(ctx as never)
  assert.ok(seen !== undefined && seen.key === "k" && seen.body["q"] === "berry machine") // a bare string IS the query
  const part = outcome.content[0]
  assert.ok(part !== undefined && part.kind === "json")
  const results = (part.value as { results: readonly { title: Json }[] }).results
  assert.equal(results.length, 2)
  assert.equal(results[0]?.title, "Berry")
  // missing query states the shape
  const empty = await serperSearch({ key: "k", fetcher })({ args: {} } as never)
  assert.match(JSON.stringify(empty.content), /search_query_missing/)
  // a refused wire is a fault, never an empty success
  const down: typeof globalThis.fetch = async () => new Response("busy", { status: 429 })
  const refused = await serperSearch({ key: "k", fetcher: down })({ args: { query: "x" } } as never)
  assert.match(JSON.stringify(refused.content), /search_failed/)
})

test("the switchboard routes by the model register — the named model runs, unset or unknown falls back, a model assembles once", async () => {
  const tape = new MemoryTape()
  const read = readerOf(tape)
  const cheapPin = tape.append(encodeDraft(draftOf({ kind: "data", content: [{ kind: "text", text: "cheap" }] }, "world")))
  const ghostPin = tape.append(encodeDraft(draftOf({ kind: "data", content: [{ kind: "text", text: "ghost" }] }, "world")))
  let pin: Hash | undefined
  const fallback = new ScriptedModel([say("A1"), say("A2")])
  const cheap = new ScriptedModel([say("B1"), say("B2")])
  let backendCalls = 0
  const board = switchboard({
    register: () => pin,
    read,
    fallback,
    backend: (name) => {
      backendCalls += 1
      return name === "cheap" ? cheap : undefined
    },
  })
  const empty = { system: [], messages: [] }
  assert.deepEqual((await board.complete(empty)).content, [{ kind: "text", text: "A1" }]) // unset: the default model
  pin = cheapPin
  assert.deepEqual((await board.complete(empty)).content, [{ kind: "text", text: "B1" }]) // the pin names the model
  assert.deepEqual((await board.complete(empty)).content, [{ kind: "text", text: "B2" }])
  assert.equal(backendCalls, 1) // configured once, then held
  pin = ghostPin
  assert.deepEqual((await board.complete(empty)).content, [{ kind: "text", text: "A2" }]) // unconfigurable: the machine still runs
})

test("bind model moves the compute organ next cycle — the expensive model plans, the cheap one executes, null returns the default", async () => {
  const tape = new MemoryTape()
  const expensive = new ScriptedModel([trap("bind", { name: "model", value: "models/cheap" }), say("expensive concludes")])
  const cheap = new ScriptedModel([say("cheap executes"), trap("bind", { name: "model", value: null })])
  let processor: Processor
  const board = switchboard({
    register: () => processor.state().registers.model,
    read: readerOf(tape),
    fallback: expensive,
    backend: (name) => (name === "cheap" ? cheap : undefined),
  })
  processor = new Processor(tape, board)
  const port = new Port(processor)
  // the catalog's projection: a one-level tree of model names, bound `models`
  const catalogTree = treeOf({ cheap: "cheap" })
  port.commit(catalogTree.drafts)
  writeRegister(processor.state().registers, { name: "models", block: catalogTree.root })
  port.deliver("plan")
  await processor.drain()
  // the expensive model bound the cheap one; the very NEXT cycle ran on it
  assert.ok(processor.state().registers.model !== undefined)
  assert.equal(expensive.contexts.length, 1)
  assert.equal(cheap.contexts.length, 1)
  const tip1 = processor.read(processor.state().chain.tip as Hash)
  assert.ok(tip1 !== undefined && tip1.body.kind === "output")
  assert.match(canonicalText(tip1.body.kind === "output" ? (tip1.body.completion.content as unknown as Json) : null), /cheap executes/)
  // the cheap model hands the organ back: null unbinds, the default returns
  port.deliver("wrap up")
  await processor.drain()
  assert.equal(processor.state().registers.model, undefined)
  assert.equal(expensive.contexts.length, 2)
  assert.equal(cheap.contexts.length, 2)
  const tip2 = processor.read(processor.state().chain.tip as Hash)
  assert.ok(tip2 !== undefined && tip2.body.kind === "output")
  assert.match(canonicalText(tip2.body.kind === "output" ? (tip2.body.completion.content as unknown as Json) : null), /expensive concludes/)
})

test("an async user tool runs the whole trap cycle — the privileged layer awaits and the result commits", async () => {
  const fetcher: typeof globalThis.fetch = async () =>
    new Response(JSON.stringify({ organic: [{ title: "T", link: "L", snippet: "S" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  const tape = new MemoryTape()
  const model = new ScriptedModel([trap("web-search", { query: "berry" }), say("found it")])
  const processor = new Processor(tape, model, { ...TRAP_TABLE, "web-search": serperSearch({ key: "k", fetcher }) })
  const port = new Port(processor)
  port.deliver("search please")
  await processor.drain()
  const state = processor.state()
  const tip = processor.read(state.chain.tip as never)
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "halt")
  const kinds = []
  for (const hash of tape.scan()) kinds.push(processor.read(hash)?.body.kind)
  assert.deepEqual(kinds, ["input", "output", "result", "output"]) // trap → awaited service → pair → continuation
})

test("web-fetch: a textual page within the ceiling is context material; the status is a fact, never a fault", async () => {
  const fetcher: typeof globalThis.fetch = async () =>
    new Response("hello page", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } })
  const handler = webFetch({ bytes: new MemoryBlobStore(), inlineLimit: 1024, fetcher })
  const outcome = await handler({ read: () => undefined, scan: () => [], registers: { bindings: new Map() }, args: "https://example.test/x", call: "sha256:0" as never })
  const part = outcome.content[0]
  assert.ok(part !== undefined && part.kind === "json" && part.value !== null && typeof part.value === "object")
  const fact = part.value as { [key: string]: unknown }
  assert.equal(fact["text"], "hello page")
  assert.equal(fact["status"], 404) // the model judges; the wire only reports
  assert.equal(fact["fault"], undefined)
})

test("web-fetch: large or binary bodies ride the blob store wearing the server's DECLARED type", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00])
  const fetcher: typeof globalThis.fetch = async () =>
    new Response(png, { status: 200, headers: { "content-type": "image/png" } })
  const blobs = new MemoryBlobStore()
  const handler = webFetch({ bytes: blobs, inlineLimit: 1024, fetcher })
  const outcome = await handler({ read: () => undefined, scan: () => [], registers: { bindings: new Map() }, args: { url: "https://example.test/i.png" }, call: "sha256:0" as never })
  const descriptor = (outcome.appends ?? [])[0]
  assert.ok(descriptor !== undefined && descriptor.body.kind === "bytes")
  assert.equal(descriptor.body.mediaType, "image/png") // declared, never sniffed
  assert.deepEqual([...blobs.read(descriptor.body.blob)], [...png])
  const fact = (outcome.content[0] as { value: { [key: string]: unknown } }).value
  assert.equal(typeof fact["record"], "string")
  assert.equal(fact["text"], undefined)
})

test("web-fetch: refusals state — a scheme outside http(s), a torn wire", async () => {
  const failing: typeof globalThis.fetch = async () => {
    throw new Error("getaddrinfo ENOTFOUND nowhere.test")
  }
  const handler = webFetch({ bytes: new MemoryBlobStore(), inlineLimit: 1024, fetcher: failing })
  const ctx = (args: unknown) => ({ read: () => undefined, scan: () => [], registers: { bindings: new Map() }, args: args as never, call: "sha256:0" as never })
  const scheme = await handler(ctx({ url: "ftp://example.test/x" }))
  assert.match(JSON.stringify(scheme.content), /url_unsupported/)
  const torn = await handler(ctx("https://nowhere.test/"))
  assert.match(JSON.stringify(torn.content), /fetch_failed/)
  assert.match(JSON.stringify(torn.content), /ENOTFOUND/)
})

test("the address column rides the wire — one leading [id] line per stamped message, and a mimicked one dies at the reader", () => {
  const context = {
    system: [],
    messages: [
      { id: "aabbccddeeff", role: "user", content: [{ kind: "text", text: "hello" }] },
      { id: "112233445566", role: "assistant", stop: "halt", content: [{ kind: "text", text: "hi" }] },
    ],
  }
  const wire = wireMessages(context as never)
  assert.equal(wire[0]?.["content"], "[aabbccddeeff]\nhello")
  assert.equal(wire[1]?.["content"], "[112233445566]\nhi")
  // an unstamped message (an old tape, a foreign compile) rides bare
  const bare = wireMessages({ system: [], messages: [{ role: "user", content: [{ kind: "text", text: "plain" }] }] } as never)
  assert.equal(bare[0]?.["content"], "plain")
  // the machine stamps ids and only the machine: a model-written leading
  // id-line is mimicry, stripped by the reader before it reaches the tape
  const echoed = readCompletion(vendorSays({ content: "[aabbccddeeff]\nmy answer" }, "stop"))
  assert.deepEqual(echoed.content, [{ kind: "text", text: "my answer" }])
  const joined = readCompletion(vendorSays({ content: "[aabbccddeeff]my answer" }, "stop"))
  assert.deepEqual(joined.content, [{ kind: "text", text: "my answer" }])
  // A bracketed address inside text is not a mimicked address-column line;
  // the matching typed block reference does not duplicate on the wire.
  const target = `sha256:aabbccddeeff${"1".repeat(52)}`
  const referenced = wireMessages({
    system: [],
    messages: [{ role: "assistant", content: [{ kind: "text", text: "[aabbccddeeff] supports this" }, { kind: "block", block: target }] }],
  } as never)
  assert.equal(referenced[0]?.["content"], "[aabbccddeeff] supports this")
  const leading = readCompletion(vendorSays({ content: "[aabbccddeeff] supports this" }, "stop"))
  assert.deepEqual(leading.content, [{ kind: "text", text: "supports this" }])
  const full = `sha256:aabbccddeeff${"1".repeat(52)}`
  const explicit = readCompletion(vendorSays({ content: `[${full}] supports this` }, "stop"))
  assert.deepEqual(explicit.content, [{ kind: "text", text: `[${full}] supports this` }])
})
