import assert from "node:assert/strict"
import test from "node:test"
import { WebFetch } from "../adapters/web-fetch.ts"
import { WebSearch } from "../adapters/web-search.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Tool, ToolInvocation } from "../processor/invocation.ts"
import { decodeJson, encodeJson, type Json } from "../processor/json.ts"
import type { Context } from "../processor/model.ts"
import type { Files, FileValue } from "../world/files.ts"

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value)
const text = (value: Uint8Array): string => new TextDecoder().decode(value)
const context: Context = Object.freeze({ request: "request", system: "", argument: "", messages: [], tools: [], addresses: [] })
const invocation = (memory: Memory, tool: Tool, argument: Address): ToolInvocation => Object.freeze({
  request: memory.append(bytes("request"), []),
  slot: 0,
  tool: memory.append(encodeJson(tool.definition), []),
  argument,
})

class MemoryFiles implements Files {
  readonly values = new Map<string, FileValue>()
  read(path: string): FileValue | undefined { return this.values.get(path) }
  write(path: string, value: FileValue): void { this.values.set(path, value) }
}

test("web_search lowers arguments and returns one normalized immutable value", async () => {
  const fetcher: typeof globalThis.fetch = async (_input, init) => {
    assert.equal(init?.method, "POST")
    assert.equal(init?.headers !== undefined && (init.headers as Record<string, string>)["x-api-key"], "key")
    return new Response(JSON.stringify({
      organic: [
        { title: "First", link: "https://example.test/1", snippet: "one" },
        { title: "Second", link: "https://example.test/2" },
      ],
      answerBox: { answer: "answer", link: "https://example.test/a" },
    }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const memory = volatileMemory()
  const tool = new WebSearch({ key: "key", fetch: fetcher, timeoutMs: 1_000, maxBytes: 10_000 })
  const argument = tool.encode(memory, context, { query: "berry", limit: 1 })
  assert.deepEqual(tool.project(memory.get(argument)!), { limit: 1, query: "berry" })
  const result = await tool.execute(memory, invocation(memory, tool, argument))
  assert.deepEqual(decodeJson(memory.get(result)!.data()), {
    answer: { text: "answer", url: "https://example.test/a" },
    results: [{ snippet: "one", title: "First", url: "https://example.test/1" }],
  })
})

test("web_fetch projects readable and binary responses without losing exact bytes", async () => {
  const fetcher: typeof globalThis.fetch = async () => new Response(bytes("body\0bytes"), { status: 200, headers: { "content-type": "application/octet-stream" } })
  const files = new MemoryFiles()
  const memory = volatileMemory()
  const tool = new WebFetch({ files, fetch: fetcher, timeoutMs: 1_000, maxBytes: 1_000 })

  const argument = tool.encode(memory, context, { url: "https://example.test/value" })
  const result = await tool.execute(memory, invocation(memory, tool, argument))
  const binary = memory.get(result)!
  assert.deepEqual(decodeJson(binary.data()), { mediaType: "application/octet-stream", size: 10, status: 200 })
  assert.equal(binary.edges.length, 1)
  assert.equal(text(memory.get(binary.edges[0]!)!.data()), "body\0bytes")

  const downloadArgument = tool.encode(memory, context, { url: "https://example.test/value", to: "download.bin" })
  const downloadedResult = await tool.execute(memory, invocation(memory, tool, downloadArgument))
  const downloaded = files.read("download.bin")
  assert.equal(downloaded?.kind === "file" ? text(downloaded.read()) : undefined, "body\0bytes")
  assert.deepEqual(decodeJson(memory.get(downloadedResult)!.data()), { mediaType: "application/octet-stream", path: "download.bin", size: 10, status: 200 })

  const html = new WebFetch({ files, fetch: async () => new Response(bytes("<html><nav>menu</nav><main><h1>Title</h1><p>Body</p></main><script>noise()</script></html>"), { status: 200, headers: { "content-type": "text/html" } }), timeoutMs: 1_000, maxBytes: 1_000 })
  const htmlArgument = html.encode(memory, context, { url: "https://example.test/page" })
  const htmlResult = await html.execute(memory, invocation(memory, html, htmlArgument))
  const representation = memory.get(htmlResult)!
  assert.match(text(representation.data()), /Title[\s\S]*Body/i)
  assert.doesNotMatch(text(representation.data()), /menu|noise/)
  assert.equal(representation.edges.length, 1)
  assert.match(text(memory.get(representation.edges[0]!)!.data()), /<html>/)
})

test("web_fetch bounds bodies and records unreachable doors as data", async () => {
  const files = new MemoryFiles()
  const memory = volatileMemory()
  const large = new WebFetch({ files, fetch: async () => new Response(bytes("large")), timeoutMs: 1_000, maxBytes: 2 })
  const largeArgument = large.encode(memory, context, { url: "https://example.test/large" })
  await assert.rejects(large.execute(memory, invocation(memory, large, largeArgument)), /exceeds 2 bytes/)

  const unreachable = new WebFetch({ files, fetch: async () => { throw new Error("offline") }, timeoutMs: 1_000, maxBytes: 100 })
  const unreachableArgument = unreachable.encode(memory, context, { url: "https://example.test/offline" })
  const result = await unreachable.execute(memory, invocation(memory, unreachable, unreachableArgument))
  const value = decodeJson(memory.get(result)!.data()) as Readonly<Record<string, Json>>
  assert.equal(value["outcome"], "unreachable")
  assert.equal(value["cause"], "offline")
})
