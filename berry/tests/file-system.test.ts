import assert from "node:assert/strict"
import { mkdtemp, writeFile, rename, readdir, rm, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { FileIo } from "../adapters/resources/file-io.ts"

test("native byte reads yield to the event loop and reject a replaced snapshot", async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-native-files-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const data = new Uint8Array(8 * 1024 * 1024).fill(91)
  await writeFile(join(root, "large.bin"), data)
  const files = new FileSystem({ root })
  const observed = await files.read("large.bin")
  assert.ok(observed?.kind === "file")
  let finished = false
  const reading = Promise.resolve(observed.read()).then(value => { finished = true; return value })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(finished, false, "native I/O must not run synchronously behind a Promise")
  assert.deepEqual(await reading, data)
  await writeFile(join(root, "replacement"), data)
  await rename(join(root, "replacement"), join(root, "large.bin"))
  await assert.rejects(async () => observed.read(), /changed before reading/, "equal length is not equal file identity")
  const grown = await files.read("large.bin")
  assert.ok(grown?.kind === "file")
  await writeFile(join(root, "large.bin"), new Uint8Array(data.length + 1))
  await assert.rejects(async () => grown.read(), /changed before reading/)
})

test("pending writes preserve the old file, independent staging and invisible temporary state", async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-staged-files-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, "one.txt"), "old")
  const first = new FileSystem({ root })
  const second = new FileSystem({ root })
  let entered!: () => void
  const waiting = new Promise<void>(resolve => { entered = resolve })
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  const writing = first.write("one.txt", { kind: "file", size: 3, read: async () => {
    entered(); await released; return new TextEncoder().encode("new")
  } })
  await waiting
  try {
    const old = await second.read("one.txt")
    assert.ok(old?.kind === "file")
    assert.equal(new TextDecoder().decode(await old.read()), "old")
    await second.write("two.txt", { kind: "file", size: 2, read: async () => new TextEncoder().encode("ok") })
    assert.deepEqual((await second.survey(20)).files.map(file => file.path), ["one.txt", "two.txt"])
  } finally { release() }
  await writing
  const fresh = await first.read("one.txt")
  assert.ok(fresh?.kind === "file")
  assert.equal(new TextDecoder().decode(await fresh.read()), "new")
  await assert.rejects(first.write("one.txt", { kind: "file", size: 3, read: async () => { throw new Error("source failed") } }), /source failed/)
  assert.deepEqual((await readdir(root)).sort(), ["one.txt", "two.txt"], "only owned staging is removed on success or failure")
  assert.equal(new TextDecoder().decode(await fresh.read()), "new")
})

test("native directory traversal is bounded before publication and surveys report partial observations", async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-bounded-files-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await Promise.all(["a", "b", "c"].map(name => writeFile(join(root, name), name)))
  const files = new FileSystem({ root, limits: { entries: 2, depth: 2 } })
  await assert.rejects(files.read("."), /entries bound/)
  const survey = await files.survey(2)
  assert.equal(survey.partial, true)
  assert.equal(survey.files.length, 2)
  await mkdir(join(root, "deep", "one", "two", "three"), { recursive: true })
  const deep = new FileSystem({ root, limits: { entries: 20, depth: 2 } })
  await assert.rejects(deep.read("deep"), /depth bound/)
  assert.equal((await deep.survey(20)).partial, true)
})

test("a shared single-slot admission permits lazy copies and keeps observations available", async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-copy-files-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, "source"), "copy bytes")
  const io = new FileIo({ transfers: 1, bytes: 16, waitMs: 200 })
  const source = new FileSystem({ root, io }), destination = new FileSystem({ root, io })
  const file = await source.read("source")
  assert.ok(file?.kind === "file")
  await destination.write("target", file)
  const copy = await destination.read("target")
  assert.ok(copy?.kind === "file")
  assert.equal(new TextDecoder().decode(await copy.read()), "copy bytes")
  await destination.write("same-owner", copy)
  await writeFile(join(root, "large"), new Uint8Array(17))
  const large = await source.read("large")
  assert.ok(large?.kind === "file")
  await assert.rejects(async () => large.read(), /byte bound/)
  let read = false
  await assert.rejects(destination.write("oversized", { kind: "file", size: 17, read: () => { read = true; return new Uint8Array(17) } }), /byte bound/)
  assert.equal(read, false, "refuse an oversized source before asking it to allocate")
  assert.ok(await source.stat("source"))
})
