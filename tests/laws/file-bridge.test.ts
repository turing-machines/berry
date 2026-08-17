import { test } from "node:test"
import assert from "node:assert/strict"
import { FileBridge } from "../../adapters/computer/file-bridge.ts"

const utf8 = new TextEncoder()
const out = (text: string) => ({ kind: "stdout" as const, bytes: utf8.encode(text) })

test("§11.6/§11.7 one JSON line is one file unit naming its own path and type", () => {
  const bridge = new FileBridge()
  const frames = bridge.accept(out('{"path":"a.txt","text":"alpha"}\n{"path":"b.bin","mediaType":"image/png","base64":"AAEC"}\n'))
  assert.equal(frames.length, 2)
  const [a, b] = frames
  assert.ok(a !== undefined && a.part.kind === "file")
  assert.equal(a.part.path, "a.txt")
  assert.equal(a.part.mediaType, "application/octet-stream")
  assert.deepEqual(a.part.bytes, utf8.encode("alpha"))
  assert.ok(b !== undefined && b.part.kind === "file")
  assert.equal(b.part.mediaType, "image/png")
  assert.deepEqual(b.part.bytes, new Uint8Array([0, 1, 2]))
})

test("§11.6 the bridge is total: a line that is not an envelope stays an ordinary line", () => {
  const bridge = new FileBridge()
  const frames = bridge.accept(out('plain words\n{"path":"x","unknown":1}\n{not json\n'))
  // §11.6: ordinary text lines of one event coalesce into one frame
  assert.deepEqual(frames, [
    { stream: "stdout", part: { kind: "text", text: 'plain words\n{"path":"x","unknown":1}\n{not json' } },
  ])
})

test("§11.6 an envelope split across deltas still frames once — one splitter, inherited", () => {
  const bridge = new FileBridge()
  assert.deepEqual(bridge.accept(out('{"path":"a.txt","te')), [])
  const frames = bridge.accept(out('xt":"whole"}\n'))
  assert.equal(frames.length, 1)
  assert.ok(frames[0] !== undefined && frames[0].part.kind === "file")
  assert.deepEqual(frames[0].part.bytes, utf8.encode("whole"))
})

test("§11.6 the file bridge's own override keeps the bytes passthrough — non-UTF-8 returns as bytes, never dropped or thrown", () => {
  const bridge = new FileBridge()
  const frames = bridge.accept({ kind: "stdout", bytes: new Uint8Array([0xff, 0xfe, 0x0a]) })
  assert.equal(frames.length, 1)
  assert.equal(frames[0]?.part.kind, "bytes")
})
