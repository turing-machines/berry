import { test } from "node:test"
import assert from "node:assert/strict"
import { TextBridge } from "../../adapters/computer/text-bridge.ts"
import { WholeBridge } from "../../adapters/computer/whole-bridge.ts"

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values)
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

test("complete lines frame as text; split chunks buffer until the newline", () => {
  const bridge = new TextBridge()
  const first = bridge.accept({ kind: "stdout", bytes: utf8("hel") })
  assert.equal(first.length, 0)
  const second = bridge.accept({ kind: "stdout", bytes: utf8("lo\nwor") })
  assert.equal(second.length, 1)
  assert.deepEqual(second[0]!.part, { kind: "text", text: "hello" })
  const finish = bridge.finish()
  assert.deepEqual(finish[0]!.part, { kind: "text", text: "wor" })
})

test("the bridge is total over bytes: an invalid UTF-8 line returns as bytes, never dropped or raised", () => {
  const bridge = new TextBridge()
  const frames = bridge.accept({ kind: "stdout", bytes: bytes(0xff, 0xfe, 0x0a) })
  assert.equal(frames.length, 1)
  assert.equal(frames[0]!.part.kind, "bytes")
})

test("streams never relabel: stderr frames stay stderr and buffer independently", () => {
  const bridge = new TextBridge()
  bridge.accept({ kind: "stdout", bytes: utf8("out-partial") })
  const err = bridge.accept({ kind: "stderr", bytes: utf8("error line\n") })
  assert.equal(err[0]!.stream, "stderr")
  const finish = bridge.finish()
  assert.deepEqual(
    finish.map((f) => [f.stream, f.part.kind === "text" ? f.part.text : ""]),
    [["stdout", "out-partial"]],
  )
})

test("whole framing: the entire stdout, newlines included, arrives as one bytes frame at finish", () => {
  const bridge = new WholeBridge()
  assert.equal(bridge.accept({ kind: "stdout", bytes: utf8("#!/bin/sh\necho hi\n") }).length, 0)
  assert.equal(bridge.accept({ kind: "stdout", bytes: bytes(0x00, 0xff, 0x0a) }).length, 0)
  const finish = bridge.finish()
  assert.equal(finish.length, 1)
  const part = finish[0]!.part
  assert.equal(finish[0]!.stream, "stdout")
  assert.equal(part.kind, "bytes")
  assert.deepEqual(
    part.kind === "bytes" ? [...part.bytes] : [],
    [...utf8("#!/bin/sh\necho hi\n"), 0x00, 0xff, 0x0a],
  )
})

test("whole framing keeps stderr as line diagnostics and emits nothing for an empty stdout", () => {
  const bridge = new WholeBridge()
  const err = bridge.accept({ kind: "stderr", bytes: utf8("oops\npart") })
  assert.deepEqual(err.map((f) => [f.stream, f.part.kind === "text" ? f.part.text : ""]), [["stderr", "oops"]])
  const finish = bridge.finish()
  assert.deepEqual(
    finish.map((f) => [f.stream, f.part.kind === "text" ? f.part.text : ""]),
    [["stderr", "part"]],
  )
})
