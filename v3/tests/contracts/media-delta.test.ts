import { test } from "node:test"
import assert from "node:assert/strict"
import { mediaFromDataUrl, mediaFromDelta } from "../../adapters/llm/media-delta.ts"

test("a base64 data URL parses into exact media bytes; anything else is not media", () => {
  const bytes = Buffer.from("png-bytes-here").toString("base64")
  const parsed = mediaFromDataUrl(`data:image/png;base64,${bytes}`)
  assert.ok(parsed !== undefined)
  assert.equal(parsed!.mediaType, "image/png")
  assert.equal(Buffer.from(parsed!.bytes).toString("utf8"), "png-bytes-here")
  assert.equal(mediaFromDataUrl("https://example.com/image.png"), undefined)
  assert.equal(mediaFromDataUrl("data:image/png;base64,%%%"), undefined)
})

test("generated images surface from both provider delta shapes", () => {
  const url = `data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}`
  const fromImages = mediaFromDelta({ images: [{ image_url: { url } }] })
  assert.equal(fromImages.length, 1)
  assert.equal(fromImages[0]!.mediaType, "image/jpeg")
  const fromContent = mediaFromDelta({ content: [{ type: "image_url", image_url: { url } }, { type: "text", text: "hi" }] })
  assert.equal(fromContent.length, 1)
  assert.equal(mediaFromDelta({ content: "plain text" }).length, 0)
})
