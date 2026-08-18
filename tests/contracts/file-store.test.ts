import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isFault } from "../../core/fault.ts"
import { Block, blockEnvelope, MESSAGE_TYPE } from "../../core/block.ts"
import { CODEC } from "../../core/codec.ts"
import { FileBlobs } from "../../adapters/storage/file-blobs.ts"
import { FileRecords } from "../../adapters/storage/file-records.ts"
import { runRecordStoreSuite } from "./record-store-suite.ts"
import { runBlobStoreSuite } from "./blob-store-suite.ts"

runRecordStoreSuite("file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-store-"))
  const blobs = await FileBlobs.open(join(dir, "blobs"))
  let records = await FileRecords.open(join(dir, "records"), blobs)
  return {
    records,
    blobs,
    reopen: async () => {
      await records.close()
      records = await FileRecords.open(join(dir, "records"), blobs)
      return records
    },
    close: async () => {
      await records.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
})

runBlobStoreSuite("file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-blobs-"))
  return {
    blobs: await FileBlobs.open(dir),
    // §5.3's tamper: rewrite whichever file holds the blob — layout
    // stays the adapter's private detail, so the hook only assumes
    // "some file under the directory changed".
    tamper: async () => {
      for (const name of await readdir(dir)) {
        const path = join(dir, name)
        if ((await stat(path)).isFile()) await writeFile(path, new TextEncoder().encode("altered bytes"))
      }
    },
    close: async () => rm(dir, { recursive: true, force: true }),
  }
})

test("§5.13 the record line names the store's LIFE — stable across reopen, fresh with a fresh directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-store-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    const line = records.line
    assert.ok(line !== "")
    await records.close()
    const reopened = await FileRecords.open(join(dir, "records"), blobs)
    assert.equal(reopened.line, line) // a restart continues the same line
    await reopened.close()
    await rm(join(dir, "records"), { recursive: true, force: true })
    const fresh = await FileRecords.open(join(dir, "records"), blobs)
    assert.notEqual(fresh.line, line) // a wiped store is a fresh line
    await fresh.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.3 bytes that no longer hash to the requested id are a storage fault, distinct from missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-blobs-"))
  try {
    const blobs = await FileBlobs.open(dir)
    const id = await blobs.put(new TextEncoder().encode("honest bytes"))
    const stored = await readdir(dir)
    assert.equal(stored.length, 1) // layout stays private; the one file is the one blob
    await writeFile(join(dir, stored[0]!), new TextEncoder().encode("altered bytes")) // same length, different content
    await assert.rejects(
      () => blobs.get(id),
      (e: unknown) => isFault(e) && e.fault.code === "storage_corrupt",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.10 one process owns a records directory: a live claim refuses, a dead or foreign claim is taken over", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-lock-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    // a second open of the live directory refuses before it can interleave
    // the log; the refusal names the owner's pid alone — layout stays
    // private, so no resolved path and no raw claim bytes leak (§5.10)
    await assert.rejects(
      () => FileRecords.open(join(dir, "records"), blobs),
      (e: unknown) =>
        isFault(e) &&
        e.fault.code === "storage_locked" &&
        (e.fault.detail as { pid?: number }).pid === process.pid &&
        !JSON.stringify(e.fault.detail).includes(dir),
    )
    await records.close()
    // after a clean close the claim is gone
    const again = await FileRecords.open(join(dir, "records"), blobs)
    await again.close()
    // a crash's residue: a claim naming a dead process is taken over
    await writeFile(join(dir, "records", "lock"), JSON.stringify({ pid: 2 ** 30, dir: join(dir, "records") }))
    const after = await FileRecords.open(join(dir, "records"), blobs)
    await after.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.1 a torn log tail truncates at open: the next acked commit lands on a clean line, never merged onto the tear", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-tear-"))
  const message = (text: string) =>
    Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text }] },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    const first = message("first")
    const torn = message("torn")
    await records.commit({ blocks: [first], headChanges: [] })
    await records.commit({ blocks: [torn], headChanges: [] })
    await records.close()
    // the crash window: the final line's tail never reached the disk
    const logPath = join(dir, "records", "log.ndjson")
    await truncate(logPath, (await stat(logPath)).size - 3)
    // reopen replays the durable prefix — the torn commit never finished
    const reopened = await FileRecords.open(join(dir, "records"), blobs)
    const replayed = await reopened.snapshot()
    assert.ok(replayed.block(first.id) !== undefined)
    assert.equal(replayed.block(torn.id), undefined)
    // the next acked commit must not merge onto the torn tail and brick the log
    const second = message("second")
    await reopened.commit({ blocks: [second], headChanges: [] })
    await reopened.close()
    const again = await FileRecords.open(join(dir, "records"), blobs)
    const at = await again.snapshot()
    assert.ok(at.block(first.id) !== undefined)
    assert.ok(at.block(second.id) !== undefined)
    await again.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§2.2 replay re-decides identity: tampered block content in the log refuses at open with block_id_mismatch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-tamper-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    const honest = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "honest words" }] },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    await records.commit({ blocks: [honest], headChanges: [] })
    await records.close()
    // the attack window: the payload changes on disk, the id line stays —
    // a replay that trusted the stored id would serve altered history
    const logPath = join(dir, "records", "log.ndjson")
    const log = await readFile(logPath, "utf8")
    const tampered = log.replace("honest words", "altered words")
    assert.notEqual(tampered, log)
    await writeFile(logPath, tampered)
    await assert.rejects(
      () => FileRecords.open(join(dir, "records"), blobs),
      (e: unknown) => isFault(e) && e.fault.code === "block_id_mismatch",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.10 a blob read failure other than absence surfaces as storage_failed naming the errno — never as missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-blobs-"))
  try {
    const blobs = await FileBlobs.open(dir)
    const id = await blobs.put(new TextEncoder().encode("bytes a directory will shadow"))
    const stored = await readdir(dir)
    assert.equal(stored.length, 1)
    // replace the blob file with a directory: the read now fails, not-ENOENT
    await rm(join(dir, stored[0]!))
    await mkdir(join(dir, stored[0]!))
    await assert.rejects(
      () => blobs.get(id),
      (e: unknown) =>
        isFault(e) &&
        e.fault.code === "storage_failed" &&
        /^E[A-Z]+$/.test(String((e.fault.detail as { cause?: string }).cause)), // detail caps to the errno code alone
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.3 a records read failure other than absence is storage_failed at open — never a fresh line or an empty replay", async () => {
  // EISDIR is a deterministic non-ENOENT failure on every platform: a
  // directory standing where the log (or line) file belongs. The old
  // catch-all read absence into EVERY error — a transient EIO minted a
  // fresh line id (a store-identity change, §5.13) or replayed an
  // empty model over a populated log and then appended onto it.
  const dir = await mkdtemp(join(tmpdir(), "berry-store-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    await mkdir(join(dir, "records"), { recursive: true })
    await mkdir(join(dir, "records", "log.ndjson"))
    await assert.rejects(
      FileRecords.open(join(dir, "records"), blobs),
      (e: unknown) => isFault(e) && e.fault.code === "storage_failed" && String((e.fault.detail as { cause?: string }).cause) === "EISDIR",
      "a failed log read is a storage fault, never an empty store",
    )
    // The failed open released its claim (acquire/release symmetry) —
    // no lock cleanup here; a leaked claim would answer storage_locked
    // and mask the true fault.
    await rm(join(dir, "records", "log.ndjson"), { recursive: true, force: true })
    await rm(join(dir, "records", "line"), { recursive: true, force: true })
    await mkdir(join(dir, "records", "line"))
    await assert.rejects(
      FileRecords.open(join(dir, "records"), blobs),
      (e: unknown) => isFault(e) && e.fault.code === "storage_failed",
      "a failed line read is a storage fault, never a fresh line id",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.1 a failed log write poisons the instance: no optimistic retry can double-append under one fence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-poison-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    const block = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "first" }] },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    await records.commit({ blocks: [block], headChanges: [] })
    // sever the handle beneath the store: the next write fails mid-flight
    await records.close()
    const second = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "second" }] },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    await assert.rejects(
      () => records.commit({ blocks: [second], headChanges: [] }),
      (e: unknown) => isFault(e) && e.fault.code === "storage_failed",
    )
    // poisoned: every later commit answers the same fault instead of appending
    await assert.rejects(
      () => records.commit({ blocks: [second], headChanges: [] }),
      (e: unknown) => isFault(e) && e.fault.code === "storage_failed",
    )
    // the reopen replay is the truth: the first commit stands, nothing doubled
    const reopened = await FileRecords.open(join(dir, "records"), blobs)
    const at = await reopened.snapshot()
    assert.ok(at.block(block.id) !== undefined)
    assert.equal(at.block(second.id), undefined)
    await reopened.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§2.4 the log line rides the ONE canonical serializer — no second framing of durable bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-canon-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    const block = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "one framing" }] },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    await records.commit({ blocks: [block], headChanges: [] })
    await records.close()
    const log = await readFile(join(dir, "records", "log.ndjson"), "utf8")
    const line = log.split("\n").filter((l) => l !== "").at(-1)
    assert.equal(line, CODEC.text({ blocks: [blockEnvelope(block)], headChanges: [] }))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
