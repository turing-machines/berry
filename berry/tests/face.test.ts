import assert from "node:assert/strict"
import { test } from "node:test"
import type { WireBlock } from "../server/wire.ts"
import { FACE_GLYPHS, faceOf } from "../clients/app/src/entry.ts"

const roads = { payload: (block: string) => `blob:${block}`, bundle: (root: string) => `bundle:${root}` }
const a = (hex: string): string => `sha256:${hex.repeat(64 / hex.length)}`
const block = (id: string, body: WireBlock["body"], provenance: WireBlock["provenance"] = "model", parents: string[] = []): WireBlock => ({ id, parents, body, provenance })

test("the address face is the record's fold of what an address names: one glyph and name per kind, the spelling until the record is read", () => {
  const image = block(a("1"), { kind: "bytes", mediaType: "image/png", size: 2048, chunks: [] }, "world")
  const face = faceOf(image.id, image, "shot.png", roads)
  assert.equal(face.kind, "image")
  assert.equal(face.name, "shot.png")
  assert.equal(face.glyph, FACE_GLYPHS.image)
  assert.equal(face.entry?.uri, `blob:${image.id}`)

  const html = block(a("2"), { kind: "bytes", mediaType: "text/html", size: 10, chunks: [] }, "world")
  assert.equal(faceOf(html.id, html, undefined, roads).kind, "document")
  assert.equal(faceOf(html.id, html, undefined, roads).name, "text/html")

  const leaf = a("a")
  const tree = block(a("3"), { kind: "data", content: [{ kind: "json", value: { tree: ["index.html"] } }, { kind: "block", block: leaf }] }, "world", [leaf])
  const folder = faceOf(tree.id, tree, "site", roads)
  assert.equal(folder.kind, "tree")
  assert.equal(folder.entry?.children?.[0]?.name, "index.html")

  const sequence = block(a("4"), { kind: "data", content: [{ kind: "json", value: { sequence: true } }, { kind: "block", block: leaf }, { kind: "block", block: leaf }] }, "world", [leaf])
  assert.equal(faceOf(sequence.id, sequence, undefined, roads).kind, "sequence")
  assert.equal(faceOf(sequence.id, sequence, undefined, roads).meta, "2 items")

  const declaration = block(a("5"), { kind: "data", content: [{ kind: "json", value: { system: leaf, namespace: leaf, tools: leaf, model: "gpt-5" } }] }, "world")
  assert.equal(faceOf(declaration.id, declaration, undefined, roads).kind, "declaration")
  assert.match(faceOf(declaration.id, declaration, undefined, roads).name, /gpt-5/)

  const note = block(a("6"), { kind: "data", content: [{ kind: "text", text: "The plan for the week, in three steps, each with its own acceptance test." }] }, "processor")
  const noted = faceOf(note.id, note, undefined, roads)
  assert.equal(noted.kind, "note")
  assert.equal(noted.name.length <= 48, true)
  assert.match(noted.name, /^The plan for the week/)

  const word = block(a("7"), { kind: "input", content: [{ kind: "text", text: "ping" }] }, "world")
  assert.equal(faceOf(word.id, word, undefined, roads).kind, "word")
  assert.equal(faceOf(word.id, word, undefined, roads).name, "ping")

  const answer = block(a("8"), { kind: "output", status: "completed", items: [{ kind: "text", text: "pong" }] }, "model")
  assert.equal(faceOf(answer.id, answer, undefined, roads).kind, "answer")

  const frame = block(a("9"), { kind: "output", status: "completed", items: [{ kind: "json", value: { fork: 0 } }] }, "processor")
  assert.equal(faceOf(frame.id, frame, undefined, roads).kind, "frame")

  const terminal = block(a("b"), { kind: "output", status: "watchdog", items: [{ kind: "json", value: { error: "watchdog", exhausted: "tokens", spent: 1, budget: 1 } }] }, "processor")
  assert.equal(faceOf(terminal.id, terminal, undefined, roads).kind, "terminal")
  assert.equal(faceOf(terminal.id, terminal, undefined, roads).name, "watchdog")

  const result = block(a("c"), { kind: "result", content: [{ kind: "json", value: { ok: false, error: { code: "capacity", message: "no" } } }], call: a("8") }, "processor")
  assert.equal(faceOf(result.id, result, undefined, roads).kind, "result")
  assert.match(faceOf(result.id, result, undefined, roads).name, /capacity/)

  const returned = block(a("d"), { kind: "result", content: [{ kind: "block", block: a("8") }] }, "processor")
  assert.equal(faceOf(returned.id, returned, undefined, roads).kind, "return")

  const unread = faceOf(a("e"), undefined, undefined, roads)
  assert.equal(unread.kind, "address")
  assert.equal(unread.name, `#${"e".repeat(12)}`)
  assert.equal(faceOf(a("e"), undefined, "bound.txt", roads).name, "bound.txt")
})
