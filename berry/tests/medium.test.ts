import assert from "node:assert/strict"
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { FileEpochs, SegmentStore } from "../adapters/file-storage.ts"
import { Address } from "../memory/address.ts"
import { BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { FRAME_HEADER_BYTES, RAW, ZSTD, digestOf, encodeFrame, readFrame, readFrameHeader } from "../memory/frame.ts"
import { Memory } from "../memory/memory.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"

const words = (text: string) => [{ kind: "text" as const, text }]

test("a frame is self-verifying: its CRC refuses a flipped byte, a short read is a torn tail, and the header alone names the entry", () => {
  const body = new TextEncoder().encode('{"body":{"kind":"data"}}')
  const digest = digestOf(Address.derive("block", body))
  const frame = encodeFrame({ domain: "block", encoding: RAW, digest, body })
  assert.equal(frame.length, FRAME_HEADER_BYTES + body.length)
  const read = readFrame(frame, 0)
  assert.ok(read !== undefined)
  assert.deepEqual(read.frame.body, body)
  assert.deepEqual(read.frame.digest, digest)
  assert.equal(read.frame.domain, "block")
  assert.equal(read.next, frame.length)
  assert.deepEqual(readFrameHeader(frame, 0)?.digest, digest)
  assert.equal(readFrame(frame.subarray(0, frame.length - 1), 0), undefined)
  const flipped = frame.slice()
  flipped[flipped.length - 1] = (flipped[flipped.length - 1] as number) ^ 1
  assert.throws(() => readFrame(flipped, 0), /checksum/)
})

test("a segment store answers exact bytes for both domains, rests large blocks compressed, and repeats an append idempotently", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-medium-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const store = new SegmentStore(directory)
  t.after(() => store.close())
  const memory = new Memory(store)
  const small = memory.append(BlockDraft.data(words("small"), "world"))
  const large = memory.append(BlockDraft.data(words("a line that a record repeats, the kind a dictionary knows, ".repeat(20)), "world"))
  const blob = memory.appendBlob(new Uint8Array([1, 2, 3, 4]))
  assert.equal(memory.get(small)?.address.value, small.value)
  assert.equal(memory.get(large)?.address.value, large.value)
  assert.deepEqual(memory.getBlob(blob).bytes(), new Uint8Array([1, 2, 3, 4]))
  assert.equal(memory.append(BlockDraft.data(words("small"), "world")).value, small.value)
  // the segment holds one frame per entry; the large block rests compressed
  const log = readFileSync(join(directory, "segments", "000001.log"))
  let at = 0
  const encodings: number[] = []
  while (at < log.length) {
    const read = readFrame(log, at)
    assert.ok(read !== undefined)
    encodings.push(read.frame.encoding)
    at = read.next
  }
  assert.deepEqual(encodings, [RAW, ZSTD, RAW])
  assert.equal(existsSync(join(directory, "dictionaries", "1")), true)
})

test("a torn tail is cut at open and the entries before it stand; a half-written last frame is cut by its checksum", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-medium-torn-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const first = new SegmentStore(directory)
  const memory = new Memory(first)
  const kept = memory.append(BlockDraft.data(words("kept"), "world"))
  const lost = memory.append(BlockDraft.data(words("lost to the crash"), "world"))
  first.close()
  const path = join(directory, "segments", "000001.log")
  // the crash left the last frame short by a byte
  ftruncateSync(openSync(path, "r+"), statSync(path).size - 1)
  const second = new SegmentStore(directory)
  assert.equal(second.read(kept) !== undefined, true)
  assert.equal(second.read(lost), undefined)
  // and the file was cut to the standing frames, so the next append lands on a clean tail
  const size = statSync(path).size
  const again = new Memory(second).append(BlockDraft.data(words("after the cut"), "world"))
  assert.equal(second.read(again) !== undefined, true)
  assert.equal(statSync(path).size > size, true)
  second.close()
  // a whole header over garbage bytes: the checksum decides, the tail is cut
  const descriptor = openSync(path, "r+")
  const garbage = new Uint8Array(FRAME_HEADER_BYTES + 8).fill(0xaa)
  writeSync(descriptor, garbage, 0, garbage.length, statSync(path).size)
  closeSync(descriptor)
  const third = new SegmentStore(directory)
  assert.equal(third.read(again) !== undefined, true)
  assert.equal(third.read(kept) !== undefined, true)
  third.close()
})

test("segments seal at the cap with a sidecar index, lookup crosses segments, and a missing index is rebuilt from headers", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-medium-seal-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const store = new SegmentStore(directory, { segmentBytes: 2_000 })
  const memory = new Memory(store)
  const addresses: Address[] = []
  for (let at = 0; at < 40; at += 1) addresses.push(memory.append(BlockDraft.data(words(`entry ${at} ${"x".repeat(80)}`), "world")))
  store.close()
  const segments = readFileSync(join(directory, "segments", "000001.idx")).length > 0
  assert.equal(segments, true)
  assert.equal(existsSync(join(directory, "segments", "000002.log")), true)
  const reopened = new SegmentStore(directory, { segmentBytes: 2_000 })
  for (const address of addresses) assert.equal(new Memory(reopened).get(address)?.address.value, address.value)
  reopened.close()
  // the index is a cache: remove one and the segment still answers, and the index stands again
  rmSync(join(directory, "segments", "000001.idx"))
  const rebuilt = new SegmentStore(directory, { segmentBytes: 2_000 })
  for (const address of addresses) assert.equal(new Memory(rebuilt).get(address)?.address.value, address.value)
  assert.equal(existsSync(join(directory, "segments", "000001.idx")), true)
  rebuilt.close()
})

test("the head lives in two slots: a torn slot loses one write, never the head; the higher counter wins", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-medium-head-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const epochs = new FileEpochs(directory, () => "installation", () => "epoch-one")
  assert.equal(epochs.read(), undefined)
  const memory = new Memory(epochs)
  const first = memory.append(BlockDraft.data(words("first"), "world"))
  const second = memory.append(BlockDraft.data(words("second"), "world"))
  epochs.write(first)
  epochs.write(second)
  assert.equal(epochs.read()?.value, second.value)
  epochs.close()
  // the slot the newest write landed in is torn: the previous head stands
  const path = join(directory, "epochs", "epoch-one", "head")
  const descriptor = openSync(path, "r+")
  writeSync(descriptor, new Uint8Array([0xff]), 0, 1, 0)
  closeSync(descriptor)
  const reopened = new FileEpochs(directory, () => "must-not-replace", () => "must-not-mint")
  assert.equal(reopened.read()?.value, first.value)
  reopened.write(second)
  assert.equal(reopened.read()?.value, second.value)
  reopened.close()
})

test("a retired layout refuses out loud instead of reading nothing", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-medium-retired-"))
  t.after(() => rmSync(directory, { recursive: true }))
  mkdirSync(join(directory, "memory"), { recursive: true })
  assert.throws(() => new FileEpochs(directory, () => "installation", () => "epoch-one"), /retired/)
})

test("a bundle is the same frames behind a pragma and its roots, and a compressed frame has no place in it", () => {
  const source = volatileMemory()
  const blob = source.appendBlob(new Uint8Array([7, 8, 9]))
  const descriptor = source.append(BlockDraft.bytes("application/octet-stream", 3, [{ leaf: blob, size: 3 }], "world"))
  const root = source.append(BlockDraft.data([{ kind: "block", block: descriptor }], "world"))
  const encoded = Bundle.export(source, [root]).encode()
  assert.equal(new TextDecoder().decode(encoded.subarray(0, 8)), "BERRYBND")
  // root count, one root as a multihash, then frames
  assert.equal(new DataView(encoded.buffer, encoded.byteOffset + 9, 4).getUint32(0), 1)
  assert.deepEqual(encoded.subarray(13, 15), new Uint8Array([0x12, 0x20]))
  assert.deepEqual(encoded.subarray(15, 47), digestOf(root))
  const frames: number[] = []
  let at = 47
  while (at < encoded.length) {
    const read = readFrame(encoded, at)
    assert.ok(read !== undefined)
    frames.push(read.frame.encoding)
    at = read.next
  }
  assert.deepEqual(frames, [RAW, RAW, RAW])
  const target = volatileMemory()
  Bundle.decode(encoded).import(target)
  assert.deepEqual(target.getBlob(blob).bytes(), new Uint8Array([7, 8, 9]))
  const forged = encoded.slice()
  forged[47 + 9] = ZSTD
  assert.throws(() => Bundle.decode(forged), /checksum|raw/)
})
