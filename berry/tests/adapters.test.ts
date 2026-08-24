import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ChatWire } from "../adapters/chat-wire.ts"
import { Computer } from "../adapters/computer.ts"
import { Shell } from "../adapters/shell.ts"
import { WebFetch } from "../adapters/web-fetch.ts"
import { Address } from "../memory/address.ts"
import { Memory } from "../memory/memory.ts"
import type { Context } from "../processor/compile.ts"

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
  tools: [{ name: "echo", description: "echo", parameters: { type: "object" } }],
  addresses: new Map([
    ["#111111111111", systemAddress],
    ["#222222222222", userAddress],
    ["#333333333333", outputAddress],
    ["#444444444444", resultAddress],
  ]),
  size: 1,
}

test("ChatWire preserves call/result adjacency and reads a completion", () => {
  const messages = ChatWire.messages(context)
  assert.deepEqual(messages.map((message) => message["role"]), ["system", "user", "assistant", "tool"])
  assert.deepEqual(messages.map((message) => message["content"]), ["[#111111111111] system", "[#222222222222] hello", "[#333333333333]", "[#444444444444] ok"])
  assert.equal(ChatWire.tools(context.tools).length, 1)
  assert.deepEqual(ChatWire.completion({
    choices: [{ message: { content: "done", tool_calls: [{ function: { name: "store", arguments: '{"text":"x"}' } }] }, finish_reason: "tool_calls" }],
  }), { stop: "halt", content: [{ kind: "text", text: "done" }], call: { tool: "store", args: { text: "x" } } })
})

test("ChatWire folds split text and split call arguments once", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { content: "[#123456789abc] hello " } }] }
    yield { choices: [{ delta: { content: "world", tool_calls: [{ index: 0, function: { name: "store", arguments: '{"te' } }] } }] }
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'xt":"x"}' } }] }, finish_reason: "tool_calls" }] }
  }
  const folded = await ChatWire.fold(chunks())
  assert.deepEqual(ChatWire.completion(folded.payload), { stop: "halt", content: [{ kind: "text", text: "hello world" }], call: { tool: "store", args: { text: "x" } } })
})

test("ChatWire removes a model's placeholder imitation of the address column", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { content: "[#" } }] }
    yield { choices: [{ delta: { content: "…] actual words" }, finish_reason: "stop" }] }
  }
  const folded = await ChatWire.fold(chunks())
  assert.deepEqual(ChatWire.completion(folded.payload), { stop: "halt", content: [{ kind: "text", text: "actual words" }] })
})

test("Computer starts in its root, refuses a cwd escape, and bounds child lifetime", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "berry-computer-"))
  t.after(() => rmSync(root, { recursive: true }))
  const computer = new Computer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 20 })
  const content = await new Shell(computer).invoke({ command: "printf berry" })
  assert.equal(content.find((part) => part.kind === "text")?.kind, "text")
  assert.equal(content.find((part) => part.kind === "text" && part.text === "berry")?.kind, "text")
  await assert.rejects(computer.run({ command: "pwd", cwd: "../" }), /escapes/)
  const stop = new AbortController()
  const sleeping = computer.run({ command: "sleep 10" }, stop.signal)
  stop.abort()
  await assert.rejects(sleeping, /aborted/)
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
  assert.ok(reference?.kind === "block" && memory.read(reference.block)?.body.kind === "bytes")
  const fault = await web.invoke({ url: "https://example.test/fault" })
  assert.deepEqual(fault, [{ kind: "json", value: { ok: false, status: 403, url: "https://example.test/fault", mediaType: "text/html", size: 36 } }])
})
