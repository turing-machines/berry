import { test } from "node:test"
import assert from "node:assert/strict"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"

const utf8 = new TextEncoder()
const chunk = (stream: "stdout" | "stderr", text: string) => ({ kind: stream, bytes: utf8.encode(text) }) as const

test("§11.6 complete lines become text frames; the tail waits in the buffer", () => {
  const bridge = new LineBridge()
  assert.deepEqual(bridge.accept(chunk("stdout", "hel")), [])
  assert.deepEqual(bridge.accept(chunk("stdout", "lo\nwo")), [{ stream: "stdout", part: { kind: "text", text: "hello" } }])
  assert.deepEqual(bridge.accept(chunk("stdout", "rld\n\n")), [{ stream: "stdout", part: { kind: "text", text: "world\n" } }])
})

test("§11.6 a line is a framing boundary, never an admission boundary — one event's text lines are one frame", () => {
  // The live record's witness: a 12-line interpreter crash arriving in
  // one write landed as twelve commits and twelve deliveries on the
  // launching Head.
  const bridge = new LineBridge()
  const crash = "ReferenceError: require is not defined\n    at file:///x:2:14\n    at ModuleJob.run\nNode.js v24.13.1\n"
  assert.deepEqual(bridge.accept(chunk("stderr", crash)), [
    { stream: "stderr", part: { kind: "text", text: crash.slice(0, -1) } },
  ])
})

test("§11.6 a non-text unit breaks the run — order untouched, per-unit identity kept", () => {
  const bridge = new LineBridge()
  const bytes = new Uint8Array([0x61, 0x0a, 0xff, 0xfe, 0x0a, 0x62, 0x0a])
  const frames = bridge.accept({ kind: "stdout", bytes })
  assert.deepEqual(frames, [
    { stream: "stdout", part: { kind: "text", text: "a" } },
    { stream: "stdout", part: { kind: "bytes", bytes: new Uint8Array([0xff, 0xfe]) } },
    { stream: "stdout", part: { kind: "text", text: "b" } },
  ])
})

test("§11.6 finish flushes the unfinished tail once", () => {
  const bridge = new LineBridge()
  bridge.accept(chunk("stderr", "tail without newline"))
  assert.deepEqual(bridge.finish(), [{ stream: "stderr", part: { kind: "text", text: "tail without newline" } }])
  assert.deepEqual(bridge.finish(), [])
})

test("§11.6 bytes that are not UTF-8 return as bytes, never dropped or thrown", () => {
  const bridge = new LineBridge()
  const line = new Uint8Array([0xff, 0xfe, 0x0a])
  const frames = bridge.accept({ kind: "stdout", bytes: line })
  assert.equal(frames.length, 1)
  const frame = frames[0]
  assert.ok(frame !== undefined && frame.part.kind === "bytes")
  assert.deepEqual(frame.part.bytes, new Uint8Array([0xff, 0xfe]))
})

test("§11.6 streams are never relabeled and buffer independently", () => {
  const bridge = new LineBridge()
  assert.deepEqual(bridge.accept(chunk("stdout", "out-half")), [])
  assert.deepEqual(bridge.accept(chunk("stderr", "err\n")), [{ stream: "stderr", part: { kind: "text", text: "err" } }])
  assert.deepEqual(bridge.accept(chunk("stdout", "-done\n")), [
    { stream: "stdout", part: { kind: "text", text: "out-half-done" } },
  ])
})
