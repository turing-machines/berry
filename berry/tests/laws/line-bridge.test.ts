import { test } from "node:test"
import assert from "node:assert/strict"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"

const utf8 = new TextEncoder()
const chunk = (stream: "stdout" | "stderr", text: string) => ({ kind: stream, bytes: utf8.encode(text) }) as const

test("§11.6 complete lines become text frames; the tail waits in the buffer", () => {
  const bridge = new LineBridge()
  assert.deepEqual(bridge.accept(chunk("stdout", "hel")), [])
  assert.deepEqual(bridge.accept(chunk("stdout", "lo\nwo")), [{ stream: "stdout", part: { kind: "text", text: "hello" } }])
  assert.deepEqual(bridge.accept(chunk("stdout", "rld\n\n")), [
    { stream: "stdout", part: { kind: "text", text: "world" } },
    { stream: "stdout", part: { kind: "text", text: "" } },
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
