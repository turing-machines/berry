import { test } from "node:test"
import assert from "node:assert/strict"
import { extensionOf, languageOf, mediaKindOf, readingOf } from "../../clients/glass/src/reading.ts"

/** What a file reads as: the pure decision behind the document reader
 * — markdown renders, code highlights, text flows, binary stays an
 * object, and html is NEVER here (an html blob is a live page, §12.1). */

test("markdown by type or by worn name", () => {
  assert.equal(readingOf("notes.md", "text/plain"), "markdown")
  assert.equal(readingOf("readme", "text/markdown"), "markdown")
  assert.equal(readingOf("readme", "text/markdown; charset=utf-8"), "markdown")
})

test("a named language reads as code; unnamed text still reads as text", () => {
  assert.equal(readingOf("main.ts", "application/octet-stream"), "code")
  assert.equal(readingOf("config.yaml", "text/plain"), "code")
  assert.equal(readingOf("data.json", "application/json"), "code")
  assert.equal(readingOf("letter.txt", "text/plain"), "text")
  assert.equal(readingOf("payload", "application/json"), "text")
})

test("binary has no textual reading; html reads as CODE — §12.4: evidence opens in the reader, the live face is presentation's alone", () => {
  assert.equal(readingOf("photo.png", "image/png"), undefined)
  assert.equal(readingOf("archive.zip", "application/zip"), undefined)
  // a result's html once wore the live-page icon and executed on tap,
  // straight from history — the reader claims it as raw source now
  assert.equal(readingOf("page.html", "text/html"), "code")
  assert.equal(readingOf("page.html", "text/html; charset=utf-8"), "code")
})

test("names resolve charitably: paths strip, case folds, a bare name is its own extension", () => {
  assert.equal(extensionOf("src/app/Main.TS"), "ts")
  assert.equal(languageOf("src/app/Main.TS"), "typescript")
  assert.equal(extensionOf("Makefile"), "makefile")
  assert.equal(languageOf("Makefile"), "makefile")
  assert.equal(languageOf("mystery.xyz"), undefined)
})

test("§12.2's substrate-drawn list at the glass: pdf is a raster lane, never a faceless file", () => {
  // the live line: a 6.8 MB datasheet chip opened as a bare icon with
  // an Open button while the frame door already redirected its face to
  // byte egress — the glass's one media decider knew no pdf lane
  assert.equal(mediaKindOf("application/pdf"), "pdf")
  assert.equal(mediaKindOf("application/pdf; charset=binary"), "pdf")
  assert.equal(mediaKindOf("image/png"), "image")
  assert.equal(mediaKindOf("video/mp4"), "video")
  assert.equal(mediaKindOf("audio/mpeg"), "audio")
  assert.equal(mediaKindOf("application/zip"), "file")
  // a pdf has no textual reading — the raster draws it, not the reader
  assert.equal(readingOf("BES2710Y.pdf", "application/pdf"), undefined)
})
