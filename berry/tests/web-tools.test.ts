import assert from "node:assert/strict"
import test from "node:test"
import { WebFetch } from "../adapters/web/web-fetch.ts"
import { WebSearch } from "../world/search-tool.ts"
import { SerperSearch } from "../adapters/web/serper-search.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { materialize, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { decodeJson, encodeJson, type Json } from "../utils/json.ts"
import type { Context } from "../model.ts"
import type { Files, FileValue } from "../world/files.ts"

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value)
const text = (value: Uint8Array): string => new TextDecoder().decode(value)
const context: Context = Object.freeze({ request: "request", system: "", messages: [], tools: [], addresses: [] })
const argumentsFor = (memory: Memory, value: Json): Address => materialize(memory, context, value, "tool arguments")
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
  const tool = new WebSearch(new SerperSearch({ key: "key", fetch: fetcher, timeoutMs: 1_000, maxBytes: 10_000 }))
  const argument = argumentsFor(memory, { query: "berry", limit: 1 })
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

  const argument = argumentsFor(memory, { url: "https://example.test/value" })
  const result = await tool.execute(memory, invocation(memory, tool, argument))
  const binary = memory.get(result)!
  const exact = memory.append(bytes("body\0bytes"), [])
  assert.deepEqual(decodeJson(binary.data()), { exactBytes: reference(exact), mediaType: "application/octet-stream", size: 10, status: 200 }, "a binary receipt names its exact bytes")
  assert.deepEqual(binary.edges.map(String), [exact.toString()])
  assert.equal(text(memory.get(binary.edges[0]!)!.data()), "body\0bytes")

  const download = (args: Json) => tool.execute(memory, invocation(memory, tool, argumentsFor(memory, args)))
  const receipt = (address: Address): Json => decodeJson(memory.get(address)!.data())
  const downloadedResult = await download({ url: "https://example.test/value", to: "download.bin" })
  const downloaded = files.read("download.bin")
  assert.equal(downloaded?.kind === "file" ? text(await downloaded.read()) : undefined, "body\0bytes")
  assert.deepEqual(receipt(downloadedResult), { file: reference(exact), mediaType: "application/octet-stream", outcome: "created", path: "download.bin", size: 10, status: 200 })
  assert.equal((receipt(await download({ url: "https://example.test/value", to: "download.bin" })) as Record<string, Json>)["outcome"], "stood", "a replay finds its own bytes standing")
  files.write("download.bin", { kind: "file", size: 5, read: () => bytes("other") })
  const other = memory.append(bytes("other"), [])
  await assert.rejects(download({ url: "https://example.test/value", to: "download.bin" }), new RegExp(`web_fetch refused: download\\.bin already stands \\(5 bytes\\) and the fetched bytes differ; repeat this call with replace: "${reference(other)}", the reference of its standing content, or write to another path`), "to obeys write_file's law")
  assert.equal(text(await (files.read("download.bin") as Extract<FileValue, { kind: "file" }>).read()), "other", "a refused fetch leaves the file")
  const replaceArgument = materialize(memory, { ...context, addresses: [exact.toString()] }, { url: "https://example.test/value", to: "download.bin", replace: reference(exact) }, "tool arguments")
  await assert.rejects(tool.execute(memory, invocation(memory, tool, replaceArgument)), new RegExp(`web_fetch refused: replace does not name the standing content of download\\.bin; the standing content is "${reference(other)}" \\(5 bytes\\): repeat this call with replace: that reference, or read_file it first`))
  const replaced = materialize(memory, { ...context, addresses: [other.toString()] }, { url: "https://example.test/value", to: "download.bin", replace: reference(other) }, "tool arguments")
  assert.equal((receipt(await tool.execute(memory, invocation(memory, tool, replaced))) as Record<string, Json>)["outcome"], "replaced")
  assert.equal(text(await (files.read("download.bin") as Extract<FileValue, { kind: "file" }>).read()), "body\0bytes")
  const absent = materialize(memory, { ...context, addresses: [other.toString()] }, { url: "https://example.test/value", to: "absent.bin", replace: reference(other) }, "tool arguments")
  await assert.rejects(tool.execute(memory, invocation(memory, tool, absent)), /web_fetch\.replace names standing content, but nothing stands at absent\.bin; fetch without replace/)

  const html = new WebFetch({ files, fetch: async () => new Response(bytes("<html><nav>menu</nav><main><h1>Title</h1><p>Body</p></main><script>noise()</script></html>"), { status: 200, headers: { "content-type": "text/html" } }), timeoutMs: 1_000, maxBytes: 1_000 })
  const htmlArgument = argumentsFor(memory, { url: "https://example.test/page" })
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
  const largeArgument = argumentsFor(memory, { url: "https://example.test/large" })
  await assert.rejects(large.execute(memory, invocation(memory, large, largeArgument)), /^Error: web_fetch: https:\/\/example\.test\/large answers with more than 2 bytes; fetch it with exec \(curl -o file\) and read the part you need$/, "the bound refusal names the tool, the door and the road")
  const declared = new WebFetch({ files, fetch: async () => new Response(bytes("large"), { headers: { "content-length": "5" } }), timeoutMs: 1_000, maxBytes: 2 })
  await assert.rejects(declared.execute(memory, invocation(memory, declared, largeArgument)), /answers with more than 2 bytes \(5 declared\); fetch it with exec/)

  const unreachable = new WebFetch({ files, fetch: async () => { throw new Error("offline") }, timeoutMs: 1_000, maxBytes: 100 })
  const unreachableArgument = argumentsFor(memory, { url: "https://example.test/offline" })
  const result = await unreachable.execute(memory, invocation(memory, unreachable, unreachableArgument))
  const value = decodeJson(memory.get(result)!.data()) as Readonly<Record<string, Json>>
  assert.equal(value["outcome"], "unreachable")
  assert.equal(value["cause"], "offline")

  const silent = new WebFetch({ files, fetch: (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))), timeoutMs: 20, maxBytes: 100 })
  const timedOut = await silent.execute(memory, invocation(memory, silent, argumentsFor(memory, { url: "https://example.test/silent" })))
  assert.deepEqual(decodeJson(memory.get(timedOut)!.data()), { outcome: "timeout", timeoutMs: 20 }, "a door that does not answer names the bound it was given")

  const denied = new WebFetch({ files, fetch: async () => new Response(bytes('{"error":"missing"}'), { status: 404, headers: { "content-type": "application/json", "content-length": "19" } }), timeoutMs: 1_000, maxBytes: 100 })
  const refusal = decodeJson(memory.get(await denied.execute(memory, invocation(memory, denied, argumentsFor(memory, { url: "https://example.test/missing" }))))!.data())
  assert.deepEqual(refusal, { bodyHead: '{"error":"missing"}', declaredSize: 19, mediaType: "application/json", status: 404 }, "a non-success response carries the head of its body, the evidence")
  const head = decodeJson(memory.get(await denied.execute(memory, invocation(memory, denied, argumentsFor(memory, { url: "https://example.test/missing", method: "HEAD" }))))!.data())
  assert.deepEqual(head, { declaredSize: 19, mediaType: "application/json", status: 404 }, "HEAD reads no body")
  // A bot check before the page is an outcome, never a body to read; a missing page's HTML is its words, not its markup.
  const gate = '<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></head><body><h1>Checking your browser</h1></body></html>'
  const challenged = new WebFetch({ files, fetch: async () => new Response(bytes(gate), { status: 403, headers: { "content-type": "text/html; charset=utf-8" } }), timeoutMs: 1_000, maxBytes: 10_000 })
  const gated = decodeJson(memory.get(await challenged.execute(memory, invocation(memory, challenged, argumentsFor(memory, { url: "https://wiki.example.test/Player" }))))!.data())
  assert.deepEqual(gated, { challenge: "bot check", mediaType: "text/html", outcome: "challenged", status: 403 }, "a challenge is named, its markup withheld")
  const missing = new WebFetch({ files, fetch: async () => new Response(bytes("<html><head><title>Not found</title><style>p{}</style></head><body><nav>menu</nav><h1>Page not found</h1><p>No article by that name.</p></body></html>"), { status: 404, headers: { "content-type": "text/html" } }), timeoutMs: 1_000, maxBytes: 10_000 })
  const absent = decodeJson(memory.get(await missing.execute(memory, invocation(memory, missing, argumentsFor(memory, { url: "https://wiki.example.test/Nobody" }))))!.data()) as Record<string, unknown>
  assert.equal(absent["status"], 404)
  assert.match(String(absent["bodyHead"]), /page not found/i)
  assert.doesNotMatch(String(absent["bodyHead"]), /<h1>|menu|p\{\}/, "readable text, not markup")
})

// Phone 2026-09-20T00:22–00:25Z: four news pages carried 70 data: URIs, 29 732 of their 100 800 characters, and a task's
// input tripled in one step. A page's text holds words and addresses a reader could open, never a payload as an address.
test("web_fetch prints an image as its alt text and its address, and never a payload spelled as an address", async () => {
  const payload = `iVBORw0KGgo${"A".repeat(4_000)}`
  const data = `data:image/png;base64,${payload}`
  const page = `<html><body><main><h1>Harbor notes</h1>
    <p><img alt="Lighthouse at dusk" src="${data}"> first words</p>
    <p><img src="${data}"> second words</p>
    <p><img alt="Pier" src="https://example.test/pier.jpg?utm_source=feed&amp;pixel=${"7".repeat(300)}"> third words</p>
    <p><img alt="Spaced" src=" DATA:image/gif;base64,${payload}"> <img alt="Handle" src="blob:https://example.test/0b1c"> fourth words</p>
    <p><img alt="Ferry" src="https://example.test/ferry.jpg" srcset="${data} 1x, https://example.test/ferry-2x.jpg 2x"> fifth words</p>
    <picture><source srcset="${data}" type="image/png"><img alt="Gull" src="https://example.test/gull.jpg"></picture>
    <div style="background:url(${data})">sixth words</div>
    <p><a href="data:text/csv;base64,${payload}">the timetable</a>, <a href="javascript:void(open('${payload}'))">the menu</a>, <a href="${data}"></a><a href="https://example.test/tides">the tides</a>, <a href="mailto:office@example.test">the office</a></p>
    <svg width="10" height="10"><image href="${data}"/></svg><image href="${data}"></image>
    <table><tr><th>Boat</th><th>Berth</th></tr><tr><td><img alt="Skiff" src="${data}"></td><td>4</td></tr></table>
    <pre>tide   table</pre><p>last words</p>
  </main></body></html>`
  const memory = volatileMemory()
  const tool = new WebFetch({ files: new MemoryFiles(), fetch: async () => new Response(bytes(page), { status: 200, headers: { "content-type": "text/html" } }), timeoutMs: 1_000, maxBytes: 1_000_000 })
  const block = memory.get(await tool.execute(memory, invocation(memory, tool, argumentsFor(memory, { url: "https://example.test/harbor" }))))!
  const rendered = text(block.data())
  for (const line of rendered.split("\n")) assert.ok(!line.includes(";base64,") && !/(?:data|blob|javascript):/i.test(line), `a payload reached the text: ${line.slice(0, 80)}`)
  assert.ok(page.length > 40_000 && rendered.length < 1_000, `the text is the page's words: ${rendered.length} characters of ${page.length}`)
  assert.match(rendered, /Lighthouse at dusk first words/, "an image of a payload keeps its alt text alone")
  assert.match(rendered, /^second words$/m, "and nothing when it has none")
  assert.match(rendered, /Pier \[https:\/\/example\.test\/pier\.jpg\?utm_source=feed&pixel=7{300}\] third words/, "an address stays whole, a tracking pixel's query too")
  assert.match(rendered, /Spaced Handle fourth words/, "the scheme is read as a browser reads it")
  assert.match(rendered, /Ferry \[https:\/\/example\.test\/ferry\.jpg\] fifth words/)
  assert.match(rendered, /Gull \[https:\/\/example\.test\/gull\.jpg\]\n/)
  assert.match(rendered, /^sixth words$/m)
  assert.match(rendered, /the timetable, the menu, the tides \[https:\/\/example\.test\/tides\], the office \[office@example\.test\]/, "a link of a payload keeps its words")
  assert.match(rendered, /Skiff/)
  assert.match(rendered, /tide {3}table[\s\S]*last words/, "code keeps its spacing, and the words after the payloads are reached")
  assert.match(text(memory.get(block.edges[0]!)!.data()), /;base64,/, "the exact bytes stand behind the edge")

  // The head of a refused page is bounded after the rendering, and a payload the byte bound cuts through is no text.
  const refusedPage = (body: string): WebFetch => new WebFetch({ files: new MemoryFiles(), fetch: async () => new Response(bytes(body), { status: 404, headers: { "content-type": "text/html" } }), timeoutMs: 1_000, maxBytes: 1_000_000 })
  const headOf = async (body: string): Promise<string> => {
    const refused = refusedPage(body)
    return String((decodeJson(memory.get(await refused.execute(memory, invocation(memory, refused, argumentsFor(memory, { url: "https://example.test/gone" }))))!.data()) as Record<string, Json>)["bodyHead"])
  }
  assert.equal(await headOf(`<html><body><p><img alt="Logo" src="data:image/png;base64,${"A".repeat(1_500)}"> No page by that name.</p></body></html>`), "Logo No page by that name.")
  assert.equal(await headOf(`<html><body><p>No page by that name.</p><img alt="Logo" src="${data}"><p>never read</p></body></html>`), "No page by that name.")
})

test("web_search without a key reads the keyless engine's page: titles, unwrapped addresses and snippets, in order", async () => {
  const page = `<html><body><div id="links">
    <div class="result results_links results_links_deep web-result">
      <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.test%2Fone&amp;rut=abc">First <b>hit</b></a></h2>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.test%2Fone">The first   snippet</a>
    </div>
    <div class="result"><h2><a class="result__a" href="https://example.test/two">Second</a></h2><div class="result__snippet">Second snippet</div></div>
    <div class="result"><h2><a class="result__a" href="https://example.test/two">Second again</a></h2></div>
    <div class="result"><h2><a class="result__a" href="javascript:alert(1)">Bad</a></h2></div>
    <div class="result"><h2><a class="result__a" href="https://example.test/three">Third</a></h2></div>
  </div></body></html>`
  const { DuckDuckGoSearch } = await import("../adapters/web/duckduckgo-search.ts")
  let asked = ""
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    asked = String(input)
    assert.equal(init?.method, "GET")
    return new Response(page, { status: 200, headers: { "content-type": "text/html" } })
  }
  const memory = volatileMemory()
  const tool = new WebSearch(new DuckDuckGoSearch({ fetch: fetcher, timeoutMs: 1_000, maxBytes: 100_000 }))
  const result = await tool.execute(memory, invocation(memory, tool, argumentsFor(memory, { query: "berry machine", limit: 2 })))
  assert.match(asked, /html\.duckduckgo\.com\/html\/\?q=berry%20machine/)
  assert.deepEqual(decodeJson(memory.get(result)!.data()), { results: [
    { snippet: "The first snippet", title: "First hit", url: "https://example.test/one" },
    { snippet: "Second snippet", title: "Second", url: "https://example.test/two" },
  ] })
  const refused = new DuckDuckGoSearch({ fetch: async () => new Response("no", { status: 403 }), timeoutMs: 1_000, maxBytes: 100 })
  await assert.rejects(refused.search({ query: "x", limit: 1 }, "op"), /search_provider_http_403/)
})
