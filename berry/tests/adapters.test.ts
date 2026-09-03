import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import OpenAI from "openai"
import { ChatModel, RETRY_DELAY_CAP_MS, TORN_STREAM_SIGNS, retryDelay, retryable } from "../adapters/chat-model.ts"
import { flavorSchema } from "../adapters/openrouter.ts"
import { INSTRUCTIONS } from "../processor/compile.ts"
import { carrierOf, foldStream, wireMessages, wireTools } from "../adapters/chat-wire.ts"
import { FileSystem } from "../adapters/file-system.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { HostComputer } from "../adapters/host-computer.ts"
import { WebFetch } from "../adapters/web-fetch.ts"
import { WebSearch } from "../adapters/serper.ts"
import { Address } from "../memory/address.ts"
import { CanonicalCodec, type Json } from "../memory/codec.ts"
import { Payload } from "../memory/payload.ts"
import type { Context } from "../processor/compile.ts"
import { ProcessorFault } from "../processor/fault.ts"
import { BashTool, SpawnTool } from "../world/computer-tools.ts"
import type { Content } from "../memory/block.ts"

/** A run receipt less its wall time, for a pin on the deterministic fields. */
const withoutMs = (part: Content[number] | undefined): unknown => part?.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value)
  ? { kind: "json", value: Object.fromEntries(Object.entries(part.value).filter(([key]) => key !== "ms")) }
  : part
import { ComputerSessions } from "../world/process.ts"

const systemAddress = Address.parse(`sha256:${"1".repeat(64)}`)
const userAddress = Address.parse(`sha256:${"2".repeat(64)}`)
const outputAddress = Address.parse(`sha256:${"3".repeat(64)}`)
const resultAddress = Address.parse(`sha256:${"4".repeat(64)}`)
const context: Context = {
  system: { address: systemAddress, text: "system" },
  messages: [
    { address: userAddress, role: "user", content: [{ type: "text", text: "hello" }] },
    { address: outputAddress, role: "assistant", content: [{ type: "tool_call", callId: "#333333333333:0", name: "echo", args: { value: 1 } }] },
    { address: resultAddress, role: "tool", content: [{ type: "tool_result", callId: "#333333333333:0", content: "ok" }] },
  ],
  tools: [{
    name: "echo",
    description: "echo",
    parameters: { type: "object", properties: { value: CanonicalCodec.valueSchema }, required: ["value"], additionalProperties: false },
  }],
  addresses: new Map([
    ["#111111111111", systemAddress],
    ["#222222222222", userAddress],
    ["#333333333333", outputAddress],
    ["#444444444444", resultAddress],
  ]),
  size: 1,
  page: 16_000,
}

const responseStream = (): Response => new Response([
  'data: {"choices":[{"delta":{"content":"done"}}]}',
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}',
  "data: [DONE]",
  "",
].join("\n\n"), { status: 200, headers: { "content-type": "text/event-stream" } })

const foldedResponse = async (content: string, finishReason: string, toolCalls?: Json, usage?: Json) => {
  async function* chunks() {
    yield {
      choices: [{ delta: { content, ...(toolCalls === undefined ? {} : { tool_calls: toolCalls }) }, finish_reason: finishReason }],
      ...(usage === undefined ? {} : { usage }),
    }
  }
  return (await foldStream(chunks())).response
}

test("chat wire preserves call/result adjacency and reads a response", async () => {
  const messages = wireMessages(context)
  assert.deepEqual(messages.map((message) => message["role"]), ["system", "user", "assistant", "tool"])
  assert.deepEqual(messages.map((message) => message["content"]), ["[#111111111111] system", "[#222222222222] hello", "[#333333333333]", "[#444444444444] ok"])
  assert.deepEqual(wireTools(context.tools), [{
    type: "function",
    function: {
      name: "echo",
      description: "echo",
      parameters: { type: "object", properties: { value: CanonicalCodec.valueSchema }, required: ["value"], additionalProperties: false },
    },
  }])
  assert.deepEqual(await foldedResponse("done", "tool_calls", [{ id: "provider-call-7", function: { name: "store", arguments: '{"blocks":[{"content":[{"kind":"text","text":"x"}]}]}' } }]), { status: "completed", output: [{ type: "text", text: "done" }, { type: "tool_call", name: "store", args: { blocks: [{ content: [{ kind: "text", text: "x" }] }] } }] })
})

test("chat wire normalizes terminal status and token usage without leaking finish-reason field names", async () => {
  assert.deepEqual(await foldedResponse("partial", "length", undefined, {
      prompt_tokens: 10,
      completion_tokens: 4,
      total_tokens: 14,
      prompt_tokens_details: { cached_tokens: 3 },
      completion_tokens_details: { reasoning_tokens: 2 },
  }), {
    status: "incomplete",
    reason: "max_output",
    output: [{ type: "text", text: "partial" }],
    usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, cachedInputTokens: 3, reasoningTokens: 2 },
  })
  assert.deepEqual(await foldedResponse("cannot answer", "content_filter"), { status: "refused", output: [{ type: "text", text: "cannot answer" }] })
})

test("an open bundle keeps its wire pairs: tool_calls stand and every unlanded slot is answered {pending:true}, so a word between launch and landing never re-reads the launch as an unexecuted plan; a result landing after the word arrives as delivered information", () => {
  const wordAddress = Address.parse(`sha256:${"5".repeat(64)}`)
  const lateAddress = Address.parse(`sha256:${"6".repeat(64)}`)
  const opened: Context = {
    ...context,
    messages: [
      {
        address: outputAddress,
        role: "assistant",
        content: [
          { type: "text", text: "launching" },
          { type: "tool_call", callId: "#333333333333:0", name: "call", args: { system: "#111111111111", base: "head", argument: "alpha" } },
          { type: "tool_call", callId: "#333333333333:1", name: "echo", args: { value: 1 } },
          { type: "tool_call", callId: "#333333333333:2", name: "call", args: { system: "#111111111111", base: "head", argument: "beta" } },
        ],
      },
      { address: resultAddress, role: "tool", content: [{ type: "tool_result", callId: "#333333333333:1", content: "ok" }] },
      { address: wordAddress, role: "user", content: [{ type: "text", text: "then save the report" }] },
      { address: lateAddress, role: "tool", content: [{ type: "tool_result", callId: "#333333333333:0", content: "alpha done" }] },
    ],
    addresses: new Map([...context.addresses, ["#555555555555", wordAddress], ["#666666666666", lateAddress]]),
  }
  const messages = wireMessages(opened)
  assert.deepEqual(messages.map((message) => message["role"]), ["system", "assistant", "tool", "tool", "tool", "user", "user"])
  const assistant = messages[1] as { tool_calls?: readonly { id: string }[] }
  assert.equal(assistant.tool_calls?.length, 3) // the launch stays spoken as the act it was
  const pendings = messages.slice(3, 5) as unknown as readonly { tool_call_id: string; content: string }[]
  assert.deepEqual(pendings.map((held) => held.tool_call_id).sort(), ["call_333333333333_0", "call_333333333333_2"]) // the wire's own id spelling
  for (const held of pendings) assert.deepEqual(JSON.parse(held.content), { pending: true })
  assert.match(String(messages[6]?.["content"]), /alpha done/) // the late landing: delivered information after the word, in time order
})

test("chat wire folds split text and split call arguments once", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { content: "[#123456789abc] hello " } }] }
    yield { choices: [{ delta: { content: "world", tool_calls: [{ index: 0, function: { name: "store", arguments: '{"blocks":[{"content":[{"kind":"te' } }] } }] }
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'xt","text":"x"}]}]}' } }] }, finish_reason: "tool_calls" }] }
  }
  const folded = await foldStream(chunks())
  assert.deepEqual(folded.response, { status: "completed", output: [{ type: "text", text: "hello world" }, { type: "tool_call", name: "store", args: { blocks: [{ content: [{ kind: "text", text: "x" }] }] } }] })
})

test("chat wire removes a model's placeholder imitation of the address column", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { content: "[#" } }] }
    yield { choices: [{ delta: { content: "…] actual words" }, finish_reason: "stop" }] }
  }
  const folded = await foldStream(chunks())
  assert.deepEqual(folded.response, { status: "completed", output: [{ type: "text", text: "actual words" }] })
})

test("the trailing call lifts from the words: a degraded wire's call-as-prose on its own line at the tail becomes the call it spells; an inline example, a fenced example, broken JSON, and a tail beside real tool_calls all stay words", async () => {
  const judge = 'All three reported. Next — the judge.\n**Judge: synthesis**\ncall {"argument":"You are the judge. Merge the three reports.","base":"head","system":"computer.md"}'
  assert.deepEqual(await foldedResponse(judge, "stop"), {
    status: "completed",
    output: [
      { type: "text", text: "All three reported. Next — the judge.\n**Judge: synthesis**" },
      { type: "tool_call", name: "call", args: { argument: "You are the judge. Merge the three reports.", base: "head", system: "computer.md" } },
    ],
  })
  const whole = await foldedResponse('store {"blocks":[{"content":[{"kind":"text","text":"x"}]}]}', "stop")
  assert.deepEqual(whole, { status: "completed", output: [{ type: "tool_call", name: "store", args: { blocks: [{ content: [{ kind: "text", text: "x" }] }] } }] })
  const inline = 'you could save it like this: store {"blocks":[]}'
  assert.deepEqual(await foldedResponse(inline, "stop"), { status: "completed", output: [{ type: "text", text: inline }] })
  const fenced = 'an example:\n```\nstore {"blocks":[]}\n```'
  assert.deepEqual(await foldedResponse(fenced, "stop"), { status: "completed", output: [{ type: "text", text: fenced }] })
  const broken = 'words\ncall {"argument": unclosed'
  assert.deepEqual(await foldedResponse(broken, "stop"), { status: "completed", output: [{ type: "text", text: broken }] })
  const beside = await foldedResponse('words\ncall {"argument":"x"}', "stop", [{ function: { name: "echo", arguments: '{"value":1}' } }])
  assert.deepEqual(beside, { status: "completed", output: [{ type: "text", text: 'words\ncall {"argument":"x"}' }, { type: "tool_call", name: "echo", args: { value: 1 } }] })
})

test("chat wire reassembles reasoning_details by slot and carries them on the response", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { reasoning: "th", reasoning_details: [{ index: 0, type: "reasoning.text", text: "think " }] } }] }
    yield { choices: [{ delta: { reasoning_details: [{ index: 0, text: "hard", signature: "sig1" }] } }] }
    yield { choices: [{ delta: { content: "done", tool_calls: [{ index: 0, function: { name: "echo", arguments: '{"value":1}' } }] } }] }
    yield { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
  }
  const folded = await foldStream(chunks())
  assert.deepEqual(folded.unconsumed, {})
  assert.deepEqual(folded.response, {
    status: "completed",
    output: [{ type: "text", text: "done" }, { type: "tool_call", name: "echo", args: { value: 1 } }],
    continuation: [{ index: 0, type: "reasoning.text", text: "think hard", signature: "sig1" }],
  })
})

test("chat wire replays reasoning on the window's last assistant message alone", () => {
  const reasoning = [{ type: "reasoning.text", text: "prior thinking", signature: "sig" }]
  const thinking: Context = {
    ...context,
    messages: [
      { address: userAddress, role: "user", content: [{ type: "text", text: "hello" }], continuation: [{ type: "reasoning.text", text: "not an assistant" }] },
      { address: outputAddress, role: "assistant", content: [{ type: "tool_call", callId: "#333333333333:0", name: "echo", args: { value: 1 } }], continuation: reasoning },
      { address: resultAddress, role: "tool", content: [{ type: "tool_result", callId: "#333333333333:0", content: "ok" }] },
    ],
  }
  const messages = wireMessages(thinking)
  assert.deepEqual(messages.map((message) => message["role"]), ["system", "user", "assistant", "tool"])
  assert.deepEqual(messages[2]?.["reasoning_details"], reasoning)
  assert.equal(messages[1]?.["reasoning_details"], undefined)
  assert.equal(wireMessages(context).some((message) => message["reasoning_details"] !== undefined), false)
})

test("ChatModel marks the router dialect's cache breakpoints on system and last message", async () => {
  const bodies: string[] = []
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init)
    bodies.push(await request.clone().text())
    return responseStream()
  }
  const model = new ChatModel({
    protocol: "openrouter",
    key: "test",
    wire: "test",
    fetch: fetcher as typeof globalThis.fetch,
    maxAttempts: 1,
    attemptTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
    retryDelayMs: 1,
  })
  await model.respond(context)
  const sent = JSON.parse(bodies[0] as string) as { messages: { role: string; content: unknown }[] }
  assert.deepEqual(sent.messages[0]?.content, [{ type: "text", text: "[#111111111111] system", cache_control: { type: "ephemeral" } }])
  assert.equal(typeof sent.messages[1]?.content, "string")
  assert.equal(typeof sent.messages[2]?.content, "string")
  assert.deepEqual(sent.messages[3]?.content, [{ type: "text", text: "[#444444444444] ok", cache_control: { type: "ephemeral" } }])
})

test("the carrier rides each media kind under its stated modality: image as image_url, video as video_url, nothing else", () => {
  const memory = volatileMemory()
  const image = Payload.fromBytes(memory, new Uint8Array([1, 2, 3]), "image/png", "world")
  const video = Payload.fromBytes(memory, new Uint8Array([4, 5, 6]), "video/mp4", "world")
  const seeing = carrierOf(["text", "image", "video"])
  const imagePart = seeing({ type: "payload", descriptor: image.descriptor, mediaType: "image/png", size: 3, bytes: new Uint8Array([1, 2, 3]) }) as { type: string; image_url: { url: string } }
  assert.equal(imagePart.type, "image_url")
  assert.match(imagePart.image_url.url, /^data:image\/png;base64,/)
  const videoPart = seeing({ type: "payload", descriptor: video.descriptor, mediaType: "video/mp4", size: 3, bytes: new Uint8Array([4, 5, 6]) }) as { type: string; video_url: { url: string } }
  assert.equal(videoPart.type, "video_url")
  assert.match(videoPart.video_url.url, /^data:video\/mp4;base64,/)
  // a model that does not read the kind carries nothing — its stated line in the words stands
  const blind = carrierOf(["text", "image"])
  assert.equal(blind({ type: "payload", descriptor: video.descriptor, mediaType: "video/mp4", size: 3, bytes: new Uint8Array([4, 5, 6]) }), undefined)
  assert.equal(seeing({ type: "payload", descriptor: video.descriptor, mediaType: "application/pdf", size: 3, bytes: new Uint8Array([4, 5, 6]) }), undefined)
})

test("the retry delay doubles per attempt from the base and never passes the cap", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((attempt) => retryDelay(1_000, attempt)), [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000])
  assert.equal(retryDelay(50_000, 1), RETRY_DELAY_CAP_MS)
})

test("ChatModel withdraws a transient wire attempt and accepts one whole retry", async () => {
  let calls = 0
  const bodies: string[] = []
  const events: string[] = []
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls += 1
    const request = input instanceof Request ? input : new Request(input, init)
    bodies.push(await request.clone().text())
    if (calls === 1) throw new TypeError("socket reset")
    return responseStream()
  }
  const model = new ChatModel({
    protocol: "openrouter",
    key: "test",
    wire: "test",
    fetch: fetcher as typeof globalThis.fetch,
    maxAttempts: 2,
    attemptTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
    retryDelayMs: 1,
    reasoningEffort: "high",
    listener: (event) => events.push(event.kind),
  })

  assert.deepEqual(await model.respond(context), { status: "completed", output: [{ type: "text", text: "done" }], usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
  assert.equal(calls, 2)
  assert.equal(bodies[0], bodies[1])
  assert.deepEqual(JSON.parse(bodies[0] as string).reasoning, { effort: "high" })
  assert.deepEqual(events, ["start", "abort", "start", "delta", "done"])
  await model.respond(context, undefined, false)
  assert.deepEqual(events, ["start", "abort", "start", "delta", "done"])
})

test("ChatModel never retries a permanent refusal or context overflow", async () => {
  let calls = 0
  const refusal = new ChatModel({
    protocol: "openrouter",
    key: "test",
    wire: "test",
    fetch: (async () => {
      calls += 1
      return new Response('{"error":{"message":"bad request"}}', { status: 400, headers: { "content-type": "application/json" } })
    }) as typeof globalThis.fetch,
    maxAttempts: 3,
    attemptTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
    retryDelayMs: 1,
  })
  await assert.rejects(refusal.respond(context), /bad request/)
  assert.equal(calls, 1)

  calls = 0
  const overflow = new ChatModel({
    protocol: "openrouter",
    key: "test",
    wire: "test",
    fetch: (async () => {
      calls += 1
      return new Response('{"error":{"message":"maximum context length exceeded"}}', { status: 400, headers: { "content-type": "application/json" } })
    }) as typeof globalThis.fetch,
    maxAttempts: 3,
    attemptTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
    retryDelayMs: 1,
  })
  await assert.rejects(overflow.respond(context), (error: unknown) => error instanceof ProcessorFault && error.code === "context_overflow")
  assert.equal(calls, 1)
})

test("ChatModel bounds transient attempts and an interrupt cancels retry patience", async () => {
  let calls = 0
  const fetcher = (async () => {
    calls += 1
    throw new TypeError("socket reset")
  }) as typeof globalThis.fetch
  const exhausted = new ChatModel({ protocol: "openrouter", key: "test", wire: "test", fetch: fetcher, maxAttempts: 3, attemptTimeoutMs: 1_000, idleTimeoutMs: 1_000, retryDelayMs: 1 })
  await assert.rejects(exhausted.respond(context), /Connection error/)
  assert.equal(calls, 3)

  calls = 0
  const stop = new AbortController()
  const interrupted = new ChatModel({ protocol: "openrouter", key: "test", wire: "test", fetch: fetcher, maxAttempts: 3, attemptTimeoutMs: 1_000, idleTimeoutMs: 1_000, retryDelayMs: 10_000 })
  const pending = interrupted.respond(context, stop.signal)
  setTimeout(() => stop.abort(), 10)
  await assert.rejects(pending)
  assert.equal(calls, 1)
})

test("ChatModel retries a stream torn mid-body as a transient wire fault", async () => {
  let calls = 0
  const encoder = new TextEncoder()
  const fetcher = (async () => {
    calls += 1
    if (calls === 1) {
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'))
          controller.error(new TypeError("terminated"))
        },
      }), { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    return responseStream()
  }) as typeof globalThis.fetch
  const model = new ChatModel({ protocol: "openrouter", key: "test", wire: "test", fetch: fetcher, maxAttempts: 2, attemptTimeoutMs: 1_000, idleTimeoutMs: 1_000, retryDelayMs: 1 })

  assert.deepEqual(await model.respond(context), { status: "completed", output: [{ type: "text", text: "done" }], usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
  assert.equal(calls, 2)
})

test("ChatModel ends a stream that goes silent at the silence wall", async () => {
  let calls = 0
  const events: string[] = []
  const encoder = new TextEncoder()
  const fetcher = (async () => {
    calls += 1
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'))
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } })
  }) as typeof globalThis.fetch
  const model = new ChatModel({
    protocol: "openrouter",
    key: "test",
    wire: "test",
    fetch: fetcher,
    maxAttempts: 2,
    attemptTimeoutMs: 1_000,
    idleTimeoutMs: 20,
    retryDelayMs: 1,
    listener: (event) => events.push(event.kind),
  })

  await assert.rejects(model.respond(context), /model stream went idle/)
  assert.equal(calls, 2)
  assert.deepEqual(events, ["start", "delta", "abort", "start", "delta", "abort"])
})

test("ChatModel's silence wall ignores empty keep-alive chunks", async () => {
  let calls = 0
  const encoder = new TextEncoder()
  const fetcher = (async () => {
    calls += 1
    let drip: NodeJS.Timeout | undefined
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'))
        drip = setInterval(() => {
          try {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{}}]}\n\n'))
          } catch {
            clearInterval(drip)
          }
        }, 5)
        drip.unref?.()
      },
      cancel() {
        clearInterval(drip)
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } })
  }) as typeof globalThis.fetch
  const model = new ChatModel({ protocol: "openrouter", key: "test", wire: "test", fetch: fetcher, maxAttempts: 2, attemptTimeoutMs: 5_000, idleTimeoutMs: 30, retryDelayMs: 1 })

  const started = Date.now()
  await assert.rejects(model.respond(context), /model stream went idle/)
  assert.equal(calls, 2)
  assert.ok(Date.now() - started < 4_000, "a dripping dead stream must die at the silence wall, not the absolute wall")
})

test("ChatModel lets an active stream outlive the silence wall until the absolute wall", async () => {
  const encoder = new TextEncoder()
  const timers: NodeJS.Timeout[] = []
  const fetcher = (async () => {
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        timers.push(setInterval(() => {
          try {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"w"}}]}\n\n'))
          } catch {
            // the sink is gone after abort; the interval is cleared below
          }
        }, 5))
      },
      cancel() {
        for (const timer of timers) clearInterval(timer)
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } })
  }) as typeof globalThis.fetch
  const model = new ChatModel({ protocol: "openrouter", key: "test", wire: "test", fetch: fetcher, maxAttempts: 1, attemptTimeoutMs: 150, idleTimeoutMs: 40, retryDelayMs: 1 })

  const started = Date.now()
  await assert.rejects(model.respond(context), /model attempt timed out/)
  assert.ok(Date.now() - started >= 100)
  for (const timer of timers) clearInterval(timer)
})

test("the stream as written: a process under the computer runs Python unbuffered, and the composition's word still wins", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-stream-"))
  t.after(() => rmSync(root, { recursive: true }))
  const lifetime = new AbortController()
  t.after(() => lifetime.abort())
  const said = async (computer: HostComputer): Promise<string> => {
    const child = await computer.spawn({ kind: "command", command: "printf '%s' \"$PYTHONUNBUFFERED\"" }, lifetime.signal)
    let out = ""
    for await (const event of child.events()) if (event.kind === "stdout") out += new TextDecoder().decode(event.bytes)
    return out
  }
  assert.equal(await said(new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false })), "1")
  assert.equal(await said(new HostComputer({ root, environment: { PATH: process.env["PATH"], PYTHONUNBUFFERED: "0" }, isolated: false })), "0")
})

test("the exec law before the launch: a workspace script without the execute bit is refused naming its interpreter; an executable, a PATH word and a shell form launch", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-exec-"))
  t.after(() => rmSync(root, { recursive: true }))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 20 })
  writeFileSync(join(root, "app.py"), "#!/usr/bin/env python3\nprint('hi')\n", { mode: 0o644 })
  writeFileSync(join(root, "plain.sh"), "echo hi\n", { mode: 0o644 })
  writeFileSync(join(root, "runs.sh"), "#!/bin/sh\necho hi\n", { mode: 0o755 })
  const lifetime = new AbortController()
  t.after(() => lifetime.abort())
  // the shebang names the road; the model's argv-shaped args are named as the wrong lead
  await assert.rejects(computer.spawn({ kind: "command", command: `${root}/app.py 'python3' '${root}/app.py'` }, lifetime.signal), /no execute bit; exit 126 awaits.*app\.py — a script runs under its interpreter: command "python3 .*app\.py"; args follow the command and never lead it/)
  // a relative spelling reads against the cwd; no shebang, no guessed interpreter
  await assert.rejects(computer.spawn({ kind: "command", command: "./plain.sh" }, lifetime.signal), /name its interpreter before the path/)
  // an executable script, a PATH word and a shell form are the shell's to read
  for (const command of [`${root}/runs.sh`, "true", "echo hi | cat"]) {
    const child = await computer.spawn({ kind: "command", command }, lifetime.signal)
    for await (const _event of child.events()) { /* drained to its exit */ }
  }
})

test("Computer starts in its root, refuses a cwd escape, and bounds child lifetime", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-computer-"))
  t.after(() => rmSync(root, { recursive: true }))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 20 })
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, stopGraceMs: 20 })
  t.after(() => sessions.shutdown())
  const tool = new BashTool({ sessions, memory }, new SpawnTool({ sessions, memory }))
  const location = await sessions.run({ kind: "command", command: "pwd" }, {})
  assert.equal(new TextDecoder().decode(location.stdout).trim(), realpathSync(root))
  const inputProgram = Payload.fromBytes(memory, new TextEncoder().encode("#!/bin/sh\nread value\nprintf '%s' \"$value\""), "application/octet-stream", "world").descriptor
  const inputWord = `#${inputProgram.digest.slice(0, 12)}`
  const content = await tool.invoke({ command: inputWord, input: "berry\n" }, undefined, {
    output: inputProgram,
    at: 0,
    tool: "bash",
    args: { command: inputWord, input: "berry\n" },
    references: new Map([[inputWord, inputProgram]]),
  })
  assert.equal(tool.definition.name, "bash")
  // ms is the wall time every later timeout choice is measured by
  assert.ok(content[0]?.kind === "json" && typeof (content[0].value as Record<string, unknown>)["ms"] === "number")
  assert.deepEqual(withoutMs(content[0]), { kind: "json", value: { ok: true, exitCode: 0, signal: null, stdoutBytes: 5, stderrBytes: 0 } })
  assert.deepEqual(content[1], { kind: "text", text: "stdout\nberry" })
  // one shell line, the market's one form: a literal runs as well as a program
  const literal = await tool.invoke({ command: "printf literal" })
  assert.deepEqual(literal[1], { kind: "text", text: "stdout\nliteral" })
  const executable = Payload.fromBytes(memory, new TextEncoder().encode("#!/bin/sh\nprintf addressed"), "application/octet-stream", "world").descriptor
  const executableWord = `#${executable.digest.slice(0, 12)}`
  const addressed = await tool.invoke({ command: executableWord }, undefined, {
    output: executable,
    at: 0,
    tool: "bash",
    args: { command: executableWord },
    references: new Map([[executableWord, executable]]),
  })
  assert.deepEqual(addressed[1], { kind: "text", text: "stdout\naddressed" })
  const largeProgram = Payload.fromBytes(memory, new TextEncoder().encode("#!/bin/sh\nprintf berry"), "application/octet-stream", "world").descriptor
  const largeWord = `#${largeProgram.digest.slice(0, 12)}`
  const large = await new BashTool({ sessions, memory, inlineBytes: 4 }, new SpawnTool({ sessions, memory, inlineBytes: 4 })).invoke({ command: largeWord }, undefined, {
    output: largeProgram,
    at: 0,
    tool: "bash",
    args: { command: largeWord },
    references: new Map([[largeWord, largeProgram]]),
  })
  // past the inline bound the output rests addressed and the result quotes it
  const reference = large.find((part) => part.kind === "quote")
  assert.ok(reference?.kind === "quote")
  assert.equal(new TextDecoder().decode(Payload.open(memory, reference.block).bytes()), "berry")
  await assert.rejects(sessions.run({ kind: "command", command: "pwd", cwd: "../" }, {}), /escapes/)
  symlinkSync(root, join(root, "inside-link"))
  assert.equal((await sessions.run({ kind: "command", command: "pwd", cwd: "inside-link" }, {})).exitCode, 0)
  const outside = mkdtempSync(join(tmpdir(), "berry-computer-outside-"))
  t.after(() => rmSync(outside, { recursive: true }))
  symlinkSync(outside, join(root, "outside-link"))
  await assert.rejects(sessions.run({ kind: "command", command: "pwd", cwd: "outside-link" }, {}), /escapes/)
  const stop = new AbortController()
  const sleeping = sessions.run({ kind: "command", command: "sleep 10" }, { signal: stop.signal })
  stop.abort()
  await assert.rejects(sleeping, /aborted/)
})

test("Bash is one bounded projection of ComputerSessions and returns shell status as data", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-bash-"))
  t.after(() => rmSync(root, { recursive: true }))
  const memory = volatileMemory()
  const sessions = new ComputerSessions({
    computer: new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false }),
    memory,
  })
  t.after(() => sessions.shutdown())
  const bash = new BashTool({ sessions, memory }, new SpawnTool({ sessions, memory }))

  const dialect = await bash.invoke({ command: "values=(alpha beta); [[ ${values[1]} == beta ]] && printf '%s' \"${values[0]}\"" })
  assert.equal(bash.definition.name, "bash")
  assert.deepEqual(withoutMs(dialect[0]), { kind: "json", value: { ok: true, exitCode: 0, signal: null, stdoutBytes: 5, stderrBytes: 0 } })
  assert.deepEqual(dialect[1], { kind: "text", text: "stdout\nalpha" })

  const refused = await bash.invoke({ command: "printf observed; printf diagnostic >&2; exit 7" })
  // the command ran: exit 7 is its word as data, never the refusal bit
  assert.deepEqual(withoutMs(refused[0]), { kind: "json", value: { ok: true, exitCode: 7, signal: null, stdoutBytes: 8, stderrBytes: 10 } })
  assert.deepEqual(refused.slice(1), [
    { kind: "text", text: "stdout\nobserved" },
    { kind: "text", text: "stderr\ndiagnostic" },
  ])

  const pipeline = await bash.invoke({ command: "{ printf failed; exit 7; } | tail -1" })
  assert.deepEqual(withoutMs(pipeline[0]), { kind: "json", value: { ok: true, exitCode: 7, signal: null, stdoutBytes: 6, stderrBytes: 0 } })
  assert.deepEqual(pipeline[1], { kind: "text", text: "stdout\nfailed" })

  const source = Payload.fromBytes(memory, new TextEncoder().encode("printf addressed-bash"), "text/plain", "world").descriptor
  const word = `#${source.digest.slice(0, 12)}`
  const addressed = await bash.invoke({ command: word }, undefined, {
    output: source,
    at: 0,
    tool: "bash",
    args: { command: word },
    references: new Map([[word, source]]),
  })
  assert.deepEqual(addressed[1], { kind: "text", text: "stdout\naddressed-bash" })
})

test("Computer contains a child stdin refusal within the write operation", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-computer-stdin-"))
  t.after(() => rmSync(root, { recursive: true }))
  const lifetime = new AbortController()
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false })
  const child = await computer.spawn({ kind: "command", command: "exec 0<&-; printf ready; sleep 1" }, lifetime.signal)
  t.after(async () => {
    lifetime.abort()
    await child.stop()
  })
  const events = child.events()[Symbol.asyncIterator]()
  const ready = await events.next()
  assert.equal(ready.value?.kind, "stdout")
  if (ready.value?.kind === "stdout") assert.equal(new TextDecoder().decode(ready.value.bytes), "ready")
  await assert.rejects(child.write(new TextEncoder().encode("berry")), /EPIPE|stdin is closed|write/)
})

test("isolated Computer writes its workspace but not the surrounding host", async (t) => {
  if (!HostComputer.isolationAvailable()) {
    t.skip("bubblewrap is unavailable")
    return
  }
  const directory = mkdtempSync(join(import.meta.dirname, "..", ".test-machine-directory-"))
  const root = join(directory, "workspace")
  const outsideName = "outside"
  const outside = join(directory, outsideName)
  t.after(() => {
    rmSync(directory, { recursive: true })
  })
  const computer = new HostComputer({
    root,
    temporary: join(root, ".tmp"),
    programs: join(directory, "programs"),
    hidden: [directory],
    environment: { PATH: process.env["PATH"], TMPDIR: join(root, ".tmp") },
  })
  const sessions = new ComputerSessions({ computer, memory: volatileMemory() })
  t.after(() => sessions.shutdown())

  const result = await sessions.run({ kind: "command", command: `test "$PWD" = /workspace; test "$HOME" = /workspace; mkdir -p /workspace/.mcp; printf stable > /workspace/.mcp/kept; printf inside > kept; printf hardcoded > /tmp/hardcoded; printf configured > "$TMPDIR/configured"; printf outside > ../${outsideName}` }, {})

  assert.notEqual(result.exitCode, 0)
  assert.equal(existsSync(join(root, "kept")), true)
  assert.equal(readFileSync(join(root, ".mcp", "kept"), "utf8"), "stable")
  assert.equal(readFileSync(join(root, ".tmp", "hardcoded"), "utf8"), "hardcoded")
  assert.equal(readFileSync(join(root, ".tmp", "configured"), "utf8"), "configured")
  assert.equal(existsSync(outside), false)
})

test("isolated Computer bounds a session to its own pid namespace: a launcher's daemon ends with the command, and the end states it", async (t) => {
  if (!HostComputer.isolationAvailable()) {
    t.skip("bubblewrap is unavailable")
    return
  }
  const directory = mkdtempSync(join(import.meta.dirname, "..", ".test-machine-directory-"))
  const root = join(directory, "workspace")
  t.after(() => {
    rmSync(directory, { recursive: true })
  })
  const computer = new HostComputer({ root, temporary: join(root, ".tmp"), programs: join(directory, "programs"), environment: { PATH: process.env["PATH"] } })
  const sessions = new ComputerSessions({ computer, memory: volatileMemory() })
  t.after(() => sessions.shutdown())

  // the third-party launcher's daemon mode: the start script returns, its server stays
  const result = await sessions.run({ kind: "command", command: "nohup sleep 3113 >/dev/null 2>&1 & echo started" }, {})
  assert.equal(result.exitCode, 0)
  assert.match(new TextDecoder().decode(result.stdout), /started/)
  assert.match(new TextDecoder().decode(result.stderr), /\[1 process\(es\) this command started were still running and end with it: a program that must outlive its command belongs in spawn/)
  // nothing survives on the host
  await wait(200)
  assert.equal(spawnSync("pgrep", ["-x", "sleep", "-a"]).stdout.toString().includes("sleep 3113"), false)
  // a command that leaves nothing says nothing
  const clean = await sessions.run({ kind: "command", command: "echo clean" }, {})
  assert.equal(new TextDecoder().decode(clean.stderr), "")
})

test("THE ISOLATOR'S OWN ARGUMENTS ride a pipe: the sandbox's process list names no host path and quotes no epilogue", async (t) => {
  if (!HostComputer.isolationAvailable()) {
    t.skip("bubblewrap is unavailable")
    return
  }
  const directory = mkdtempSync(join(import.meta.dirname, "..", ".test-machine-directory-"))
  const root = join(directory, "workspace")
  t.after(() => {
    rmSync(directory, { recursive: true })
  })
  const computer = new HostComputer({ root, temporary: join(root, ".tmp"), programs: join(directory, "programs"), hidden: [directory], environment: { PATH: process.env["PATH"] } })
  const sessions = new ComputerSessions({ computer, memory: volatileMemory() })
  t.after(() => sessions.shutdown())

  const result = await sessions.run({ kind: "command", command: "tr '\\0' ' ' < /proc/1/cmdline; echo; ps -eo pid,args" }, {})
  assert.equal(result.exitCode, 0)
  const out = new TextDecoder().decode(result.stdout)
  assert.match(out, /^bwrap --args 3 -- \/bin\/sh \/\.programs\/[0-9a-f]{64} \/bin\/bash -o pipefail -lc /)
  // the composition's private paths never enter the sandbox's own view of itself
  assert.doesNotMatch(out, new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.doesNotMatch(out, /--ro-bind|--tmpfs|process\(es\) this command started/)
  // the epilogue is a program by its address, and the bound still holds
  assert.match(out, /\/bin\/sh \/\.programs\/[0-9a-f]{64}/)
  const bound = await sessions.run({ kind: "command", command: "nohup sleep 3114 >/dev/null 2>&1 & echo started" }, {})
  assert.match(new TextDecoder().decode(bound.stderr), /\[1 process\(es\) this command started were still running/)
})

test("isolated Computer reads the sandbox's own /workspace spelling as its cwd", async (t) => {
  if (!HostComputer.isolationAvailable()) {
    t.skip("bubblewrap is unavailable")
    return
  }
  const root = mkdtempSync(join(tmpdir(), "berry-cwd-workspace-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "inner"))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] } })
  const sessions = new ComputerSessions({ computer, memory: volatileMemory() })
  t.after(() => sessions.shutdown())

  // pwd taught /workspace; the door must read that spelling back
  const at = await sessions.run({ kind: "command", command: "pwd", cwd: "/workspace" }, {})
  assert.equal(at.exitCode, 0)
  assert.equal(new TextDecoder().decode(at.stdout).trim(), "/workspace")
  const inner = await sessions.run({ kind: "command", command: "pwd", cwd: "/workspace/inner" }, {})
  assert.equal(inner.exitCode, 0)
  assert.equal(new TextDecoder().decode(inner.stdout).trim(), "/workspace/inner")
})

test("isolated Computer binds /tmp under the workspace and teaches that spelling to every door", async (t) => {
  if (!HostComputer.isolationAvailable()) {
    t.skip("bubblewrap is unavailable")
    return
  }
  const root = mkdtempSync(join(tmpdir(), "berry-cwd-tmp-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const temporary = join(root, ".tmp")
  mkdirSync(temporary)
  const computer = new HostComputer({ root, temporary, environment: { PATH: process.env["PATH"] } })
  assert.deepEqual(computer.spellings(), { "/workspace": root, "/tmp": temporary })
  const sessions = new ComputerSessions({ computer, memory: volatileMemory() })
  t.after(() => sessions.shutdown())

  // a file made under the sandbox's /tmp stands under the workspace's .tmp; cwd reads that spelling and
  // pwd answers the same directory under the root's own name
  const made = await sessions.run({ kind: "command", command: "printf clone > /tmp/made && pwd", cwd: "/tmp" }, {})
  assert.equal(made.exitCode, 0)
  assert.equal(new TextDecoder().decode(made.stdout).trim(), "/workspace/.tmp")
  assert.equal(readFileSync(join(temporary, "made"), "utf8"), "clone")
  assert.equal(new FileSystem({ root, mediaType: () => "text/plain", spellings: computer.spellings() }).read("/tmp/made").kind, "file")
})

test("an isolated visible program executes immutable bytes from outside the workspace", async (t) => {
  if (!HostComputer.isolationAvailable()) {
    t.skip("bubblewrap is unavailable")
    return
  }
  const root = mkdtempSync(join(tmpdir(), "berry-program-workspace-"))
  const state = mkdtempSync(join(tmpdir(), "berry-program-state-"))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  })
  const memory = volatileMemory()
  const computer = new HostComputer({ root, programs: join(state, "programs"), hidden: [state], environment: { PATH: process.env["PATH"] } })
  const sessions = new ComputerSessions({ computer, memory })
  t.after(() => sessions.shutdown())
  const bytes = new TextEncoder().encode("#!/bin/sh\nprintf immutable")
  const program = Payload.fromBytes(memory, bytes, "application/octet-stream", "world").descriptor

  const result = await sessions.run({ kind: "command", command: `#${program.digest}`, programs: [{ address: program, bytes }] }, {})

  assert.equal(result.exitCode, 0)
  assert.equal(new TextDecoder().decode(result.stdout), "immutable")
})

test("WebFetch returns semantic text, stores binary, and never admits an HTTP fault body", async () => {
  const memory = volatileMemory()
  const fetcher = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input)
    return url.endsWith("text")
      ? new Response("hello", { status: 200, headers: { "content-type": "text/plain" } })
      : url.endsWith("html")
        ? new Response('<html><head><style>.noise { color: red }</style><script>steal()</script></head><body><nav>Menu</nav><main><h1>Finding</h1><p>Evidence &amp; result.</p><a href="/source">Source</a></main></body></html>', { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
      : url.endsWith("fault")
        ? new Response("challenge page must not enter memory", { status: 403, headers: { "content-type": "text/html", "content-length": "36" } })
      : new Response(new Uint8Array([0, 1, 2]), { status: 200, headers: { "content-type": "application/octet-stream" } })
  }
  const web = new WebFetch({ memory, fetch: fetcher as typeof fetch })
  assert.equal(web.definition.name, "web_fetch")
  const inline = await web.invoke({ url: "https://example.test/text" })
  assert.equal(inline[1]?.kind, "text")
  const html = await web.invoke({ url: "https://example.test/html" })
  assert.deepEqual(html[0], {
    kind: "json",
    value: {
      ok: true,
      status: 200,
      url: "https://example.test/html",
      mediaType: "text/plain",
      size: 45,
      sourceMediaType: "text/html",
      sourceSize: 200,
    },
  })
  assert.deepEqual(html[1], { kind: "text", text: "FINDING\n\nEvidence & result.\n\nSource [/source]" })
  const stored = await web.invoke({ url: "https://example.test/binary" })
  const reference = stored.find((part) => part.kind === "block")
  assert.ok(reference?.kind === "block" && memory.get(reference.block)?.body.kind === "bytes")
  const fault = await web.invoke({ url: "https://example.test/fault" })
  // the fetch happened: the server's 403 is its word as data, the body stays out
  assert.deepEqual(fault, [{ kind: "json", value: { ok: true, status: 403, url: "https://example.test/fault", mediaType: "text/html", size: 36 } }])
})

test("THE DOOR THAT DID NOT ANSWER IS DATA: web_fetch reports a timeout and an unreachable host as outcomes, never as tool faults", async () => {
  const memory = volatileMemory()
  const never = ((_url: URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")), { once: true })
  })) as unknown as typeof fetch
  const slow = new WebFetch({ memory, fetch: never, timeoutMs: 20 })
  const timedOut = await slow.invoke({ url: "https://example.test/slow" })
  assert.equal(timedOut.length, 1)
  const wall = timedOut[0]?.kind === "json" && CanonicalCodec.isRecord(timedOut[0].value) ? timedOut[0].value : {}
  assert.equal(wall["ok"], true)
  assert.equal(wall["outcome"], "timeout")
  assert.equal(wall["url"], "https://example.test/slow")
  assert.equal(typeof wall["ms"], "number")
  assert.equal("cause" in wall, false)
  const refused = (() => Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND example.invalid"), { code: "ENOTFOUND" }) }))) as unknown as typeof fetch
  const dead = new WebFetch({ memory, fetch: refused })
  const unreachable = await dead.invoke({ url: "https://example.invalid/" })
  const door = unreachable[0]?.kind === "json" && CanonicalCodec.isRecord(unreachable[0].value) ? unreachable[0].value : {}
  assert.equal(door["ok"], true)
  assert.equal(door["outcome"], "unreachable")
  assert.equal(door["cause"], "ENOTFOUND: getaddrinfo ENOTFOUND example.invalid")
})

test("structured remote refusals expose one bounded adapter-approved diagnostic and never raw fault markup", async () => {
  const refused = new WebSearch("secret", (async () => new Response(JSON.stringify({ message: "Not enough credits", statusCode: 400 }), {
    status: 400,
    headers: { "content-type": "application/json" },
  })) as typeof globalThis.fetch)
  await assert.rejects(refused.invoke({ query: "berry" }), /web_search failed with HTTP 400: Not enough credits/)

  const hostile = new WebSearch("secret", (async () => new Response("<html>secret upstream incident</html>", {
    status: 503,
    headers: { "content-type": "text/html" },
  })) as typeof globalThis.fetch)
  await assert.rejects(hostile.invoke({ query: "berry" }), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.message, "web_search failed with HTTP 503")
    return true
  })

  const torn = new WebSearch("secret", (async () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error("fault body tore")) },
  }), { status: 502, headers: { "content-type": "application/json" } })) as typeof globalThis.fetch)
  await assert.rejects(torn.invoke({ query: "berry" }), /web_search failed with HTTP 502$/)
})

test("THE SEARCH RECEIPT: results ride as title, url, snippet and date in rank with an answer box, and nothing else", async () => {
  const engine = {
    searchParameters: { q: "berry machine", type: "search" },
    knowledgeGraph: { title: "Berry", type: "Software", description: "A language machine.", website: "https://berry.example" },
    answerBox: { snippet: "Berry is a language machine.", title: "What is Berry", link: "https://berry.example/what" },
    organic: [
      { title: "Berry — home", link: "https://berry.example/", snippet: "The record wakes.", position: 1, sitelinks: [{ title: "Docs", link: "https://berry.example/docs" }] },
      { title: "Berry on the market", link: "https://news.example/berry", snippet: "A survey.", date: "Sep 1, 2026", position: 2 },
      { link: "https://untitled.example/" },
      { title: "no link rides no result" },
    ],
    peopleAlsoAsk: [{ question: "Is Berry a harness?", snippet: "…" }],
    relatedSearches: [{ query: "berry harness" }],
  }
  const search = new WebSearch("secret", (async () => new Response(JSON.stringify(engine), { status: 200, headers: { "content-type": "application/json" } })) as typeof globalThis.fetch)
  const content = await search.invoke({ query: "berry machine", limit: 3 })
  assert.deepEqual(content[0], { kind: "json", value: {
    ok: true,
    query: "berry machine",
    count: 3,
    results: [
      { title: "Berry — home", url: "https://berry.example/", snippet: "The record wakes." },
      { title: "Berry on the market", url: "https://news.example/berry", snippet: "A survey.", date: "Sep 1, 2026" },
      { title: "https://untitled.example/", url: "https://untitled.example/" },
    ],
    answer: { text: "Berry is a language machine.", title: "What is Berry", url: "https://berry.example/what" },
    knowledge: { title: "Berry", type: "Software", description: "A language machine." },
  } })
  // the projection is the observation: no raw answer rides as a payload stub
  assert.equal(content.length, 1)
  const bare = await new WebSearch("secret", (async () => new Response(JSON.stringify({ organic: [] }), { status: 200 })) as typeof globalThis.fetch).invoke({ query: "nothing" })
  assert.deepEqual(bare, [{ kind: "json", value: { ok: true, query: "nothing", count: 0, results: [] } }])
})

test("the torn-stream signs cover every observed platform spelling", () => {
  const observed = [
    "TypeError: terminated",
    "Error: Network connection lost.",
    "Error: read ECONNRESET",
    "Error: Premature close",
    "TypeError: fetch failed",
    "Error: socket hang up",
    "Error: other side closed",
  ]
  const refused = ["SyntaxError: Unexpected token", "RangeError: invalid length"]
  for (const written of observed) assert.equal(TORN_STREAM_SIGNS.test(written), true, written)
  for (const written of refused) assert.equal(TORN_STREAM_SIGNS.test(written), false, written)
})

test("web_fetch admits a page through the registry's concealment: an echoed live endpoint reads as the marker inline and in the stored payload", async () => {
  const memory = volatileMemory()
  const page = `<html><body><p>key ${"k".repeat(20)}</p></body></html>`
  const large = "x".repeat(300).concat(` key ${"k".repeat(20)} `).repeat(20)
  const fetcher = async (input: string | URL | Request): Promise<Response> => String(input).endsWith("large")
    ? new Response(large, { status: 200, headers: { "content-type": "text/plain" } })
    : new Response(page, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
  const conceal = (text: string): string => text.split("k".repeat(20)).join("[live route address]")
  const web = new WebFetch({ memory, fetch: fetcher as typeof fetch, conceal, inlineBytes: 200 })
  const inline = await web.invoke({ url: "https://example.test/page" })
  assert.deepEqual(inline[1], { kind: "text", text: "key [live route address]" })
  const stored = await web.invoke({ url: "https://example.test/large" })
  const reference = stored.find((part) => part.kind === "quote")
  assert.ok(reference?.kind === "quote")
  const text = Payload.open(memory, reference.block).text()
  assert.doesNotMatch(text, /kkkkkkkkkk/)
  assert.match(text, /\[live route address\]/)
})

test("web_fetch with to writes the fetched bytes to one workspace file", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-fetch-to-"))
  t.after(() => rmSync(root, { recursive: true }))
  const bytes = Uint8Array.from([0, 1, 2, 250, 251])
  const web = new WebFetch({
    memory: volatileMemory(),
    files: new FileSystem({ root, mediaType: () => "application/octet-stream", create: true }),
    fetch: (async () => new Response(bytes, { status: 200, headers: { "content-type": "application/octet-stream" } })) as typeof globalThis.fetch,
  })
  const content = await web.invoke({ url: "https://example.com/blob.bin", to: "blob.bin" })
  assert.deepEqual(content, [{
    kind: "json",
    value: { ok: true, status: 200, url: "https://example.com/blob.bin", mediaType: "application/octet-stream", size: 5, path: "blob.bin" },
  }])
  assert.deepEqual(readFileSync(join(root, "blob.bin")), Buffer.from(bytes))
  await assert.rejects(new WebFetch({ memory: volatileMemory() }).invoke({ url: "https://example.com/x", to: "x" }), /needs an attached workspace/)
})

test("bash with background starts one session under the spawn contract", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-bash-bg-"))
  t.after(() => rmSync(root, { recursive: true }))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 20 })
  const memory = volatileMemory()
  const sessions = new ComputerSessions({ computer, memory, stopGraceMs: 20 })
  sessions.connect(() => undefined)
  t.after(() => sessions.shutdown())
  const spawn = new SpawnTool({ sessions, memory })
  const bash = new BashTool({ sessions, memory }, spawn)
  const invocation = {
    output: systemAddress,
    at: 0,
    tool: "bash",
    args: { command: "printf started", background: true },
    references: new Map(),
  }
  const content = await bash.invoke({ command: "printf started", background: true, waitFor: "exit", timeoutMs: 5_000 }, undefined, invocation)
  const state = content.find((part) => part.kind === "json")
  assert.ok(state?.kind === "json")
  const value = state.value as Readonly<{ ok?: unknown; process?: unknown }>
  assert.equal(typeof value.process, "string")
  bash.committed?.(invocation)
  await assert.rejects(bash.invoke({ command: "true", waitFor: "exit" }), /waitFor requires background/)
  await assert.rejects(bash.invoke({ command: "true", background: "yes" }), /background must be boolean/)
})

test("a statusless APIError with a torn-wire message retries by the signs", () => {
  const statusless = Object.setPrototypeOf(
    Object.assign(new Error("Network connection lost."), { status: undefined, headers: undefined }),
    (OpenAI as unknown as { APIError: { prototype: object } }).APIError.prototype,
  )
  assert.equal(retryable(statusless), true)
  const refused = Object.setPrototypeOf(
    Object.assign(new Error("bad request"), { status: 400, headers: undefined }),
    (OpenAI as unknown as { APIError: { prototype: object } }).APIError.prototype,
  )
  assert.equal(retryable(refused), false)
  const wrapped = new Error("request failed", { cause: new Error("read ECONNRESET") })
  assert.equal(retryable(wrapped), true)
})

test("the filesystem reader accepts an absolute path under its root and refuses an escape with the mending act", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "berry-fs-abs-")))
  t.after(() => rmSync(root, { recursive: true }))
  const files = new FileSystem({ root, mediaType: () => "text/plain", create: true })
  files.write("inside.txt", { kind: "file", mediaType: "text/plain", size: 2, chunks: () => [new TextEncoder().encode("ok")][Symbol.iterator]() })
  const node = files.read(join(root, "inside.txt"))
  assert.equal(node.kind, "file")
  assert.throws(() => files.read("/definitely/elsewhere/x.txt"), /escapes its root.*workspace root/s)

  // every spelling the sandbox teaches lands under the root: /workspace is the root, /tmp is its .tmp
  mkdirSync(join(root, ".tmp", "clone"), { recursive: true })
  writeFileSync(join(root, ".tmp", "clone", "SKILL.md"), "# skill")
  const taught = new FileSystem({ root, mediaType: () => "text/plain", spellings: { "/workspace": root, "/tmp": join(root, ".tmp") } })
  assert.equal(taught.read("/workspace/inside.txt").kind, "file")
  assert.equal(taught.read("/tmp/clone/SKILL.md").kind, "file")
  assert.equal(taught.read(".tmp/clone/SKILL.md").kind, "file")
  assert.throws(() => taught.read("/tmpX/clone/SKILL.md"), /escapes its root/)
})

test("the router dialect's schema flavor states a type on every node the wire carries and leaves the published schema untouched", async () => {
  const typed = (schema: Json): boolean => {
    if (!CanonicalCodec.isRecord(schema)) return true
    if (schema["type"] === undefined) return false
    const children = [
      ...(CanonicalCodec.isRecord(schema["properties"]) ? Object.values(schema["properties"]) : []),
      ...(Array.isArray(schema["items"]) ? schema["items"] : schema["items"] === undefined ? [] : [schema["items"]]),
      ...["anyOf", "oneOf", "allOf"].flatMap((key) => (Array.isArray(schema[key]) ? (schema[key] as Json[]) : [])),
    ]
    return children.every(typed)
  }
  const call = INSTRUCTIONS.find((tool) => tool.name === "call")
  const store = INSTRUCTIONS.find((tool) => tool.name === "store")
  const load = INSTRUCTIONS.find((tool) => tool.name === "load")
  assert.ok(call !== undefined && store !== undefined && load !== undefined)
  for (const tool of INSTRUCTIONS) assert.equal(typed(flavorSchema(tool.parameters)), true, tool.name)
  const flavoredCall = flavorSchema(call.parameters) as { properties: { base: { type: unknown; anyOf: unknown[] } } }
  assert.equal(flavoredCall.properties.base.type, "string")
  assert.equal(flavoredCall.properties.base.anyOf.length, 2)
  const flavoredLoad = flavorSchema(load.parameters) as { properties: { from: { type: unknown } } }
  assert.equal(flavoredLoad.properties.from.type, "string")
  const flavoredStore = flavorSchema(store.parameters) as { properties: { tree: { type: unknown; additionalProperties: { type: unknown } }; sequence: { type: unknown; items: { type: unknown } }; json: { type: unknown } } }
  assert.equal(flavoredStore.properties.tree.type, "object")
  assert.equal(flavoredStore.properties.tree.additionalProperties.type, "string")
  assert.equal(flavoredStore.properties.sequence.type, "array")
  assert.equal(flavoredStore.properties.sequence.items.type, "string")
  // the published schema is not the wire's: the record keeps the type-less anyOf
  assert.equal((call.parameters as { properties: { base: { type?: unknown } } }).properties.base.type, undefined)
  assert.deepEqual(flavorSchema(CanonicalCodec.valueSchema as unknown as Json), CanonicalCodec.valueSchema)

  // the router request carries the flavor; the openai request carries the schema as published
  const bodies: string[] = []
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init)
    bodies.push(await request.clone().text())
    return responseStream()
  }
  const flavored: Context = { ...context, tools: [{ name: "call", description: call.description, parameters: call.parameters }] }
  for (const protocol of ["openrouter", "openai"] as const) {
    const model = new ChatModel({ protocol, key: "test", wire: "test", fetch: fetcher as typeof globalThis.fetch, maxAttempts: 1, attemptTimeoutMs: 1_000, idleTimeoutMs: 1_000, retryDelayMs: 1 })
    await model.respond(flavored)
  }
  const sent = bodies.map((body) => JSON.parse(body) as { tools: { function: { parameters: { properties: { base: { type?: unknown } } } } }[] })
  assert.equal(sent[0]?.tools[0]?.function.parameters.properties.base.type, "string")
  assert.equal(sent[1]?.tools[0]?.function.parameters.properties.base.type, undefined)
})
