import assert from "node:assert/strict"
import { mkdtempSync, openSync, readFileSync, rmSync, writeSync, closeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { SoundFiles } from "../adapters/audio/sound-files.ts"

const recording = `sha256:${"a".repeat(64)}`
const pcm = (samples: number, value: number): Uint8Array => {
  const bytes = new Uint8Array(samples * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < samples; index++) view.setInt16(index * 2, value, true)
  return bytes
}
const samples = (wav: Uint8Array): number[] => {
  const view = new DataView(wav.buffer, wav.byteOffset + 44, wav.byteLength - 44)
  return Array.from({ length: view.byteLength / 2 }, (_, index) => view.getInt16(index * 2, true))
}

test("a lane's sound is kept sample for sample on the capture's clock, silence before its first frame, and a span reads back as a WAV", t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-sound-")); t.after(() => rmSync(directory, { recursive: true, force: true }))
  const sounds = new SoundFiles(directory)
  assert.equal(sounds.has(recording, "system"), false)
  const keeping = sounds.keep(recording, "system", 3)
  keeping.write(pcm(4, 7))
  keeping.write(pcm(20_000, 9))
  keeping.close()
  assert.equal(sounds.has(recording, "system"), true)
  const file = readFileSync(join(directory, "a".repeat(64), "system.wav"))
  assert.equal(file.subarray(0, 4).toString(), "RIFF")
  assert.equal(file.readUInt32LE(40), (3 + 4 + 20_000) * 2, "the close writes the header's size")
  assert.equal(file.readUInt32LE(24), 16_000)
  assert.deepEqual(samples(sounds.read(recording, "system", 0, 9)!), [0, 0, 0, 7, 7, 7, 7, 9, 9], "the lane began at 3 on the capture's clock")
  const tail = sounds.read(recording, "system", 20_000, 30_000)!
  assert.equal(new DataView(tail.buffer, tail.byteOffset).getUint32(40, true), 7 * 2, "a span past the end is cut to what was kept")
  assert.equal(sounds.read(recording, "system", 20_007, 30_000), undefined)
  assert.equal(sounds.read(recording, "microphone", 0, 10), undefined, "a lane that kept nothing reads nothing")
  // One keeping per lane: what was kept is never written over.
  sounds.keep(recording, "system", 0).write(pcm(16_000, 1))
  assert.deepEqual(samples(sounds.read(recording, "system", 3, 5)!), [7, 7])
})

test("sound of a process that died mid-recording reads by the file's length, and nothing outside a recording's lanes is ever a path", t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-sound-")); t.after(() => rmSync(directory, { recursive: true, force: true }))
  const sounds = new SoundFiles(directory)
  const keeping = sounds.keep(recording, "microphone", 0)
  keeping.write(pcm(16_000, 5))
  // No close: the header still says nothing was kept, the file holds a second.
  assert.deepEqual(samples(sounds.read(recording, "microphone", 15_998, 16_010)!), [5, 5])
  for (const [name, source] of [["../../etc/passwd", "microphone"], [recording, "../microphone"], ["sha256:ABC", "microphone"], [recording, "camera"]] as const) {
    assert.equal(sounds.has(name, source), false)
    assert.equal(sounds.read(name, source, 0, 10), undefined)
  }
  const warnings: unknown[] = []
  const refused = new SoundFiles(join(directory, "file-not-directory"), (_event, data) => { warnings.push(data) })
  const fd = openSync(join(directory, "file-not-directory"), "w"); writeSync(fd, "x"); closeSync(fd)
  const nothing = refused.keep(recording, "microphone", 0)
  nothing.write(pcm(32_000, 1))
  nothing.close()
  assert.equal(warnings.length, 1, "a disk that refuses ends the keeping alone, said once")
})
