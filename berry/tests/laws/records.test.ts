import { test } from "node:test"
import assert from "node:assert/strict"
import { decodeStoreRecord } from "../../core/store.ts"
import { decodeBlobRecord, verifyBlobRecordSize } from "../../core/blob.ts"
import { decodeProcessRecord } from "../../core/process.ts"
import { CODEC } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"

const someId = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "machine", data: null }, parents: [] })
const someBlob = CODEC.blobId(new TextEncoder().encode("bytes"))
const someProcess = processIdFor(headNameFrom("main"), someId)

test("§8.3 store semantics: null clears alone, value and block may stand together, empty is refused", () => {
  assert.deepEqual(decodeStoreRecord({ key: "prefix/task", value: null }), { key: "prefix/task", value: null })
  assert.deepEqual(decodeStoreRecord({ key: "tools/search", value: true, block: someId }), {
    key: "tools/search",
    value: true,
    block: someId,
  })
  assert.deepEqual(decodeStoreRecord({ key: "a", value: "" }), { key: "a", value: "" })
  assert.deepEqual(decodeStoreRecord({ key: "a", value: {} }), { key: "a", value: {} })
  assert.deepEqual(decodeStoreRecord({ key: "a", block: someId }), { key: "a", block: someId })
  assert.throws(
    () => decodeStoreRecord({ key: "a", value: null, block: someId }),
    (e: unknown) => isFault(e) && e.fault.code === "store_record_invalid",
  )
  assert.throws(() => decodeStoreRecord({ key: "a" }), (e: unknown) => isFault(e) && e.fault.code === "store_record_invalid")
  assert.throws(() => decodeStoreRecord({ key: "a", block: "bare" }), isFault)
  assert.throws(() => decodeStoreRecord({ key: "a", block: someId, extra: 1 }), isFault)
})

test("§8.3 a stored string value stays itself — the record codec never reparses JSON", () => {
  const stored = decodeStoreRecord({ key: "a", value: '{"looks":"like json"}' })
  assert.equal(stored.value, '{"looks":"like json"}')
})

test("§3.7 the blob descriptor claims, the bytes decide", () => {
  const record = decodeBlobRecord({ blob: someBlob, mediaType: "text/plain", size: 5 })
  verifyBlobRecordSize(record, 5)
  assert.throws(() => verifyBlobRecordSize(record, 6), (e: unknown) => isFault(e) && e.fault.code === "blob_size_mismatch")
  for (const bad of [
    { blob: someBlob, mediaType: "", size: 5 },
    { blob: someBlob, mediaType: "text/plain", size: -1 },
    { blob: someBlob, mediaType: "text/plain", size: 1.5 },
  ]) {
    assert.throws(() => decodeBlobRecord(bad), (e: unknown) => isFault(e) && e.fault.code === "blob_record_invalid")
  }
  assert.throws(
    () => decodeBlobRecord({ blob: "bare", mediaType: "text/plain", size: 5 }),
    (e: unknown) => isFault(e) && e.fault.code === "blob_id_invalid",
  )
})

test("§3.8 a process record has no message role and exactly three event shapes", () => {
  assert.deepEqual(decodeProcessRecord({ process: someProcess, event: "stdout", part: { kind: "text", text: "hi" } }), {
    process: someProcess,
    event: "stdout",
    part: { kind: "text", text: "hi" },
  })
  assert.deepEqual(decodeProcessRecord({ process: someProcess, event: "exit", code: 0, signal: null }), {
    process: someProcess,
    event: "exit",
    code: 0,
    signal: null,
  })
  assert.deepEqual(decodeProcessRecord({ process: someProcess, event: "lost" }), { process: someProcess, event: "lost" })
  for (const bad of [
    { process: someProcess, event: "stdout", part: { kind: "text", text: "x" }, role: "user" },
    { process: someProcess, event: "exit", code: 0 },
    { process: someProcess, event: "started" },
    { process: "notaprocess", event: "lost" },
  ]) {
    assert.throws(() => decodeProcessRecord(bad), isFault)
  }
})
