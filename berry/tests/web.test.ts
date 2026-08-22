import { test } from "node:test"
import assert from "node:assert/strict"
import type { Hash } from "../tape/hash.ts"
import type { HandlerOutcome } from "../processor/tools.ts"
import { MemoryBlobStore } from "../adapters/memory-storage.ts"
import { webFetch } from "../adapters/web-fetch.ts"

/** The fetch adapter's answers, witnessed: a textual page within the
 * ceiling arrives as the fact and the page's words (a text part — words
 * in the window, never a string inside the json); a larger or binary page
 * rides the leaf store as a descriptor named by a block part, its first
 * characters as `head`; the wire's refusal is the one fault envelope. */

const fetcher =
  (body: Uint8Array | string, type: string, status = 200): typeof globalThis.fetch =>
  async (url) =>
    new Response(body, { status, headers: { "content-type": type }, ...(typeof url === "string" ? {} : {}) })

const run = (fetch: typeof globalThis.fetch, inlineLimit = 1000): Promise<HandlerOutcome> => {
  const handler = webFetch({ bytes: new MemoryBlobStore(), inlineLimit, fetcher: fetch })
  return Promise.resolve(handler({ read: () => undefined, registers: { head: "" as Hash, base: "" as Hash, tag: "" as Hash, frame: undefined }, handles: new Map(), args: { url: "https://example.test/page" }, call: "sha256:0" as Hash }))
}

test("a textual page within the ceiling: the fact as json, the page as a text part", async () => {
  const { content } = await run(fetcher("<html>hello</html>", "text/html; charset=utf-8"))
  assert.equal(content.length, 2)
  assert.ok(content[0]?.kind === "json" && (content[0].value as { status: number; size: number }).status === 200 && (content[0].value as { size: number }).size === 18)
  assert.deepEqual(content[1], { kind: "text", text: "<html>hello</html>" })
})

test("a page over the ceiling, or a binary one, rides the leaf store: a descriptor named by a block part, `head` the readable first characters", async () => {
  const big = await run(fetcher("x".repeat(5000), "text/plain; charset=utf-8"), 1000)
  assert.equal(big.content.length, 2)
  assert.ok(big.content[0]?.kind === "json" && (big.content[0].value as { head: string }).head === "x".repeat(400))
  assert.ok(big.content[1]?.kind === "block" && big.appends?.[0]?.body.kind === "bytes" && big.appends[0].body.size === 5000)
  const png = await run(fetcher(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png"))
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
