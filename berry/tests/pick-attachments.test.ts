import assert from "node:assert/strict"
import test from "node:test"
import { ATTACHMENT_BYTES, pickAttachments } from "../clients/app/src/pick-attachments.ts"
import { readPickedFile } from "../clients/app/src/read-picked-file.ts"

test("oversized or unknown selections release every file before reading any bytes", async () => {
  let reads = 0
  const released: string[] = []
  const files = { readFile: async () => { reads++; return new ArrayBuffer(0) }, releaseFile: (uri: string) => { released.push(uri) } }
  for (const assets of [
    [{ uri: "large", name: "large.pdf", size: ATTACHMENT_BYTES + 1 }],
    [{ uri: "unknown", name: "cloud.pdf" }],
    Array.from({ length: 9 }, (_, i) => ({ uri: String(i), name: "small.txt", size: 1 })),
    Array.from({ length: 3 }, (_, i) => ({ uri: String(i), name: "big.pdf", size: ATTACHMENT_BYTES })),
  ]) {
    released.length = 0
    await assert.rejects(pickAttachments(assets, [], files, () => true))
    assert.deepEqual(released, assets.map(asset => asset.uri))
  }
  assert.equal(reads, 0)
})

test("selection reads sequentially, preserves existing attachments and discards work after reset", async () => {
  const held = [{ name: "old.txt", mediaType: "text/plain", data: "YQ==" }]
  const assets = [{ uri: "first", name: "first.txt", size: 1 }, { uri: "second", name: "second.txt", size: 1 }]
  let active = 0, live = true
  const released: string[] = [], read: string[] = []
  const files = {
    readFile: async (uri: string, maximum: number) => {
      assert.equal(++active, 1)
      assert.equal(maximum, ATTACHMENT_BYTES)
      read.push(uri)
      await new Promise<void>(resolve => setImmediate(resolve))
      active--
      return new Uint8Array([97]).buffer
    },
    releaseFile: (uri: string) => { released.push(uri) },
  }
  const result = await pickAttachments(assets, held, files, () => live)
  assert.deepEqual(result.map(file => file.data), ["YQ==", "YQ=="])
  assert.equal(held.length, 1)
  assert.deepEqual(read, ["first", "second"])
  assert.deepEqual(released, read)
  read.length = 0; released.length = 0
  assert.deepEqual(await pickAttachments(assets, held, { ...files, readFile: async (uri, maximum) => {
    const bytes = await files.readFile(uri, maximum); live = false; return bytes
  } }, () => live), [])
  assert.deepEqual(read, ["first"])
  assert.deepEqual(released, ["first", "second"])
})

test("changed files and cumulative draft limits cannot publish a partial selection", async () => {
  const assets = [{ uri: "first", name: "first.txt", size: 1 }, { uri: "second", name: "second.txt", size: 1 }]
  const released: string[] = []
  await assert.rejects(pickAttachments(assets, [], {
    readFile: async uri => new ArrayBuffer(uri === "first" ? 1 : 2), releaseFile: uri => { released.push(uri) },
  }, () => true), /changed/)
  assert.deepEqual(released, ["first", "second"])
  await assert.rejects(pickAttachments(assets, Array.from({ length: 7 }, () => ({ name: "old.txt", mediaType: "text/plain", data: "YQ==" })), {
    readFile: async () => { assert.fail("count must be checked before reading") }, releaseFile: () => {},
  }, () => true), /up to 8/)
})

test("web file reading rejects oversized bytes despite metadata and cancels the stream", async t => {
  let cancelled = false
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(8)); controller.enqueue(new Uint8Array(8)) },
    cancel() { cancelled = true },
  })))
  await assert.rejects(readPickedFile("blob:fixture", 10), /too large/)
  assert.equal(cancelled, true)
})
