import { test } from "node:test"
import assert from "node:assert/strict"
import { FilesBridge } from "../../adapters/computer/files-bridge.ts"
import type { ProcessFrame } from "../../ports/process-bridge.ts"

/**
 * The files framing (§7): stdout is a stream of NAMED files — a header
 * line, exactly the promised bytes, a newline. The bridge is total: junk
 * lines stay the text they are, an incomplete file returns as bytes, and
 * a size prefix protects binary content from the newline scan.
 */
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

const drive = (chunks: readonly Uint8Array[]): ProcessFrame[] => {
  const bridge = new FilesBridge()
  const frames: ProcessFrame[] = []
  for (const chunk of chunks) frames.push(...bridge.accept({ kind: "stdout", bytes: chunk }))
  frames.push(...bridge.finish())
  return frames
}

test("named files arrive whole, whatever the chunk boundaries", () => {
  const body = "hello\nworld\n"
  const wire = `file ${body.length} text/plain docs/a.txt\n${body}\nfile 3 text/css b css\ncat\n`
  // Split mid-header and mid-body: framing state carries across chunks.
  const frames = drive([bytes(wire.slice(0, 9)), bytes(wire.slice(9, 30)), bytes(wire.slice(30))])
  assert.deepEqual(
    frames.map((frame) => (frame.part.kind === "file" ? `${frame.part.path}:${frame.part.mediaType}` : frame.part.kind)),
    ["docs/a.txt:text/plain", "b css:text/css"],
    "paths with spaces survive: the path is the header's tail",
  )
  const first = frames[0]!.part
  assert.ok(first.kind === "file")
  assert.equal(new TextDecoder().decode(first.bytes), body, "content newlines survive: the size is the frame")
})

test("binary bytes with newlines inside ride the size prefix untouched", () => {
  const payload = new Uint8Array([0x0a, 0x00, 0xff, 0x0a, 0x0a])
  const bridge = new FilesBridge()
  const frames: ProcessFrame[] = [
    ...bridge.accept({ kind: "stdout", bytes: bytes(`file ${payload.byteLength} application/octet-stream x.bin\n`) }),
    ...bridge.accept({ kind: "stdout", bytes: payload }),
    ...bridge.accept({ kind: "stdout", bytes: bytes("\n") }),
    ...bridge.finish(),
  ]
  assert.equal(frames.length, 1)
  const part = frames[0]!.part
  assert.ok(part.kind === "file")
  assert.deepEqual([...part.bytes], [...payload])
})

test("a stdout line that is not a header stays the text it plainly is", () => {
  const frames = drive([bytes("warming up\nfile 2 text/plain a.txt\nok\n")])
  assert.deepEqual(
    frames.map((frame) => frame.part.kind),
    ["text", "file"],
  )
})

test("an incomplete file at stream end returns as bytes, never dropped", () => {
  const frames = drive([bytes("file 100 text/plain a.txt\nonly this much")])
  assert.equal(frames.length, 1)
  assert.equal(frames[0]!.part.kind, "bytes", "malformed residue is bytes (§7 totality)")
})

test("stderr stays line-framed diagnostics beside the files", () => {
  const bridge = new FilesBridge()
  const frames = [
    ...bridge.accept({ kind: "stderr", bytes: bytes("skipping .git\n") }),
    ...bridge.accept({ kind: "stdout", bytes: bytes("file 1 text/plain a\nx\n") }),
    ...bridge.finish(),
  ]
  assert.deepEqual(
    frames.map((frame) => `${frame.stream}:${frame.part.kind}`),
    ["stderr:text", "stdout:file"],
  )
})
