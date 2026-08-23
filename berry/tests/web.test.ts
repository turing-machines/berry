import { test } from "node:test"
import assert from "node:assert/strict"
import type { Hash } from "../tape/hash.ts"
import type { HandlerOutcome } from "../processor/tools.ts"
import { MemoryBlobStore } from "../adapters/memory-storage.ts"
import { webFetch } from "../adapters/web-fetch.ts"

/** The fetch adapter's answers, witnessed: a page arrives as the fact,
 * its WORDS (an HTML page with its markup taken off — a text part, words
 * in the window, never a string inside the json) and the address of its
 * own bytes, always stored as a descriptor; a page whose words pass the
 * ceiling, or a binary one, gives `head` — its first characters — beside
 * the address; the wire's refusal is the one fault envelope. */

const fetcher =
  (body: Uint8Array | string, type: string, status = 200): typeof globalThis.fetch =>
  async (url) =>
    new Response(body, { status, headers: { "content-type": type }, ...(typeof url === "string" ? {} : {}) })

const run = (fetch: typeof globalThis.fetch, inlineLimit = 1000): Promise<HandlerOutcome> => {
  const handler = webFetch({ bytes: new MemoryBlobStore(), inlineLimit, fetcher: fetch })
  return Promise.resolve(handler({ read: () => undefined, registers: { head: "" as Hash, base: "" as Hash, tag: "" as Hash, frame: undefined }, addresses: new Map(), args: { url: "https://example.test/page" }, call: "sha256:0" as Hash }))
}

test("a textual page within the ceiling: the fact as json, the page's words as a text part (markup taken off), its own bytes as a descriptor named beside", async () => {
  const { content, appends } = await run(fetcher("<html><head><style>p{}</style><script>x()</script></head><body><h1>Title</h1><p>hello &amp; <b>welcome</b></p><!-- note --></body></html>", "text/html; charset=utf-8"))
  assert.equal(content.length, 3)
  assert.ok(content[0]?.kind === "json" && (content[0].value as { status: number }).status === 200)
  assert.deepEqual(content[1], { kind: "text", text: "Title\nhello & welcome" })
  assert.ok(content[2]?.kind === "block" && appends?.[0]?.body.kind === "bytes" && appends[0].body.mediaType === "text/html; charset=utf-8") // the bytes stand whole
  const plain = await run(fetcher("just words", "text/plain"))
  assert.deepEqual(plain.content[1], { kind: "text", text: "just words" })
})

test("a page whose words pass the ceiling, or a binary one: `head` — the readable first characters — beside the descriptor's address", async () => {
  const big = await run(fetcher("x".repeat(5000), "text/plain; charset=utf-8"), 1000)
  assert.equal(big.content.length, 2)
  assert.ok(big.content[0]?.kind === "json" && (big.content[0].value as { head: string }).head === "x".repeat(400))
  assert.ok(big.content[1]?.kind === "block" && big.appends?.[0]?.body.kind === "bytes" && big.appends[0].body.size === 5000)
  const png = await run(fetcher(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png"))
  assert.equal(png.content.length, 2)
  assert.ok(png.content[1]?.kind === "block" && png.appends?.[0]?.body.kind === "bytes" && png.appends[0].body.mediaType === "image/png")
})

test("a non-2xx status is a fact beside its body, never a fault; a refused wire is the one fault envelope", async () => {
  const missing = await run(fetcher("gone", "text/plain", 404))
  assert.ok(missing.content[0]?.kind === "json" && (missing.content[0].value as { status: number }).status === 404)
  const refused = await run(async () => {
    throw new Error("connection refused")
  })
  assert.ok(refused.content[0]?.kind === "json" && (refused.content[0].value as { fault: string }).fault === "fetch_failed")
})
