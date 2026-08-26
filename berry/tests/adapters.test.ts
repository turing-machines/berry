import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ChatModel } from "../adapters/chat-model.ts"
import { ChatWire } from "../adapters/chat-wire.ts"
import { HostComputer } from "../adapters/host-computer.ts"
import { WebFetch } from "../adapters/web-fetch.ts"
import { Address } from "../memory/address.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import type { Context } from "../processor/compile.ts"
import { ProcessorFault } from "../processor/processor.ts"
import { ComputerTool } from "../world/computer.ts"
import { ComputerSessions } from "../world/process.ts"

const systemAddress = Address.parse(`sha256:${"1".repeat(64)}`)
const userAddress = Address.parse(`sha256:${"2".repeat(64)}`)
const outputAddress = Address.parse(`sha256:${"3".repeat(64)}`)
const resultAddress = Address.parse(`sha256:${"4".repeat(64)}`)
const context: Context = {
  system: { address: systemAddress, text: "system" },
  messages: [
    { address: userAddress, role: "user", blocks: [{ type: "text", text: "hello" }] },
    { address: outputAddress, role: "assistant", blocks: [{ type: "tool_use", id: "#333333333333:0", name: "echo", input: { value: 1 } }] },
    { address: resultAddress, role: "tool", blocks: [{ type: "tool_result", tool_use_id: "#333333333333:0", content: "ok" }] },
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
}

const completionStream = (): Response => new Response([
  'data: {"choices":[{"delta":{"content":"done"}}]}',
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}',
  "data: [DONE]",
  "",
].join("\n\n"), { status: 200, headers: { "content-type": "text/event-stream" } })

test("ChatWire preserves call/result adjacency and reads a completion", () => {
  const messages = ChatWire.messages(context)
  assert.deepEqual(messages.map((message) => message["role"]), ["system", "user", "assistant", "tool"])
  assert.deepEqual(messages.map((message) => message["content"]), ["[#111111111111] system", "[#222222222222] hello", "[#333333333333]", "[#444444444444] ok"])
  assert.deepEqual(ChatWire.tools(context.tools), [{
    type: "function",
    function: {
      name: "echo",
      description: "echo",
      parameters: { type: "object", properties: { value: CanonicalCodec.valueSchema }, required: ["value"], additionalProperties: false },
    },
  }])
  assert.deepEqual(ChatWire.completion({
    choices: [{ message: { content: "done", tool_calls: [{ function: { name: "store", arguments: '{"blocks":[{"content":[{"kind":"text","text":"x"}]}]}' } }] }, finish_reason: "tool_calls" }],
  }), { stop: "halt", content: [{ kind: "text", text: "done" }], call: { tool: "store", args: { blocks: [{ content: [{ kind: "text", text: "x" }] }] } } })
})

test("ChatWire folds split text and split call arguments once", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { content: "[#123456789abc] hello " } }] }
    yield { choices: [{ delta: { content: "world", tool_calls: [{ index: 0, function: { name: "store", arguments: '{"blocks":[{"content":[{"kind":"te' } }] } }] }
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'xt","text":"x"}]}]}' } }] }, finish_reason: "tool_calls" }] }
  }
  const folded = await ChatWire.fold(chunks())
  assert.deepEqual(ChatWire.completion(folded.payload), { stop: "halt", content: [{ kind: "text", text: "hello world" }], call: { tool: "store", args: { blocks: [{ content: [{ kind: "text", text: "x" }] }] } } })
})

test("ChatWire removes a model's placeholder imitation of the address column", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { content: "[#" } }] }
    yield { choices: [{ delta: { content: "…] actual words" }, finish_reason: "stop" }] }
  }
  const folded = await ChatWire.fold(chunks())
  assert.deepEqual(ChatWire.completion(folded.payload), { stop: "halt", content: [{ kind: "text", text: "actual words" }] })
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
    return completionStream()
  }
  const model = new ChatModel({
    protocol: "openrouter",
    key: "test",
    wire: "test",
    fetch: fetcher as typeof globalThis.fetch,
    maxAttempts: 2,
    retryDelayMs: 1,
    listener: (event) => events.push(event.kind),
  })

  assert.deepEqual(await model.complete(context), { stop: "halt", content: [{ kind: "text", text: "done" }] })
  assert.equal(calls, 2)
  assert.equal(bodies[0], bodies[1])
  assert.deepEqual(events, ["start", "abort", "start", "delta", "done"])
  await model.complete(context, undefined, false)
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
    retryDelayMs: 1,
  })
  await assert.rejects(refusal.complete(context), /bad request/)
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
    retryDelayMs: 1,
  })
  await assert.rejects(overflow.complete(context), (error: unknown) => error instanceof ProcessorFault && error.code === "context_overflow")
  assert.equal(calls, 1)
})

test("ChatModel bounds transient attempts and an interrupt cancels retry patience", async () => {
  let calls = 0
  const fetcher = (async () => {
    calls += 1
    throw new TypeError("socket reset")
  }) as typeof globalThis.fetch
  const exhausted = new ChatModel({ protocol: "openrouter", key: "test", wire: "test", fetch: fetcher, maxAttempts: 3, retryDelayMs: 1 })
  await assert.rejects(exhausted.complete(context), /Connection error/)
  assert.equal(calls, 3)

  calls = 0
  const stop = new AbortController()
  const interrupted = new ChatModel({ protocol: "openrouter", key: "test", wire: "test", fetch: fetcher, maxAttempts: 3, retryDelayMs: 10_000 })
  const pending = interrupted.complete(context, stop.signal)
  setTimeout(() => stop.abort(), 10)
  await assert.rejects(pending)
  assert.equal(calls, 1)
})

test("Computer starts in its root, refuses a cwd escape, and bounds child lifetime", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-computer-"))
  t.after(() => rmSync(root, { recursive: true }))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 20 })
  const memory = Memory.volatile()
  const sessions = new ComputerSessions({ computer, memory, stopGraceMs: 20 })
  t.after(() => sessions.shutdown())
  const tool = new ComputerTool({ sessions, memory })
  const location = await sessions.run({ kind: "command", command: "pwd" }, {})
  assert.equal(new TextDecoder().decode(location.stdout).trim(), realpathSync(root))
  const content = await tool.invoke({ command: "read value; printf '%s' \"$value\"", input: "berry\n" })
  assert.equal(tool.definition.name, "computer")
  assert.deepEqual(content[0], { kind: "json", value: { ok: true, exitCode: 0, signal: null, stdoutBytes: 5, stderrBytes: 0 } })
  assert.deepEqual(content[1], { kind: "text", text: "stdout\nberry" })
  const large = await new ComputerTool({ sessions, memory, inlineBytes: 4 }).invoke({ command: "printf berry" })
  const reference = large.find((part) => part.kind === "block")
  assert.ok(reference?.kind === "block")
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
  const sessions = new ComputerSessions({ computer, memory: Memory.volatile() })
  t.after(() => sessions.shutdown())

  const result = await sessions.run({ kind: "command", command: `printf inside > kept; printf hardcoded > /tmp/hardcoded; printf configured > "$TMPDIR/configured"; printf outside > ../${outsideName}` }, {})

  assert.notEqual(result.exitCode, 0)
  assert.equal(existsSync(join(root, "kept")), true)
  assert.equal(readFileSync(join(root, ".tmp", "hardcoded"), "utf8"), "hardcoded")
  assert.equal(readFileSync(join(root, ".tmp", "configured"), "utf8"), "configured")
  assert.equal(existsSync(outside), false)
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
  const memory = Memory.volatile()
  const computer = new HostComputer({ root, programs: join(state, "programs"), hidden: [state], environment: { PATH: process.env["PATH"] } })
  const sessions = new ComputerSessions({ computer, memory })
  t.after(() => sessions.shutdown())
  const bytes = new TextEncoder().encode("#!/bin/sh\nprintf immutable")
  const program = Payload.fromBytes(memory, bytes, "application/octet-stream", "world").descriptor

  const result = await sessions.run({ kind: "program", program, bytes, args: [] }, {})

  assert.equal(result.exitCode, 0)
  assert.equal(new TextDecoder().decode(result.stdout), "immutable")
})

test("WebFetch returns semantic text, stores binary, and never admits an HTTP fault body", async () => {
  const memory = Memory.volatile()
  const fetcher = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input)
    return url.endsWith("text")
      ? new Response("hello", { status: 200, headers: { "content-type": "text/plain" } })
      : url.endsWith("html")
        ? new Response('<html><head><style>.noise { color: red }</style><script>steal()</script></head><body><nav>Menu</nav><main><h1>Finding</h1><p>Evidence &amp; result.</p><a href="/source">Source</a></main></body></html>', { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
      : url.endsWith("fault")
        ? new Response("challenge page must not enter memory", { status: 403, headers: { "content-type": "text/html", "content-length": "36" } })
      : new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "application/octet-stream" } })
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
  assert.deepEqual(fault, [{ kind: "json", value: { ok: false, status: 403, url: "https://example.test/fault", mediaType: "text/html", size: 36 } }])
})
