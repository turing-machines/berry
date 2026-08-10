import { test } from "node:test"
import assert from "node:assert/strict"
import { decodeBlockAddress } from "../../core/address.ts"
import { decodeRefRecord } from "../../core/ref.ts"
import { decodeBindingRecord } from "../../core/binding.ts"
import { decodeBlobRecord, verifyBlobRecordSize } from "../../core/blob.ts"
import { decodeProcessRecord } from "../../core/process.ts"
import { CODEC } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"

const someId = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "machine", data: null }, parents: [] })
const someBlob = CODEC.blobId(new TextEncoder().encode("bytes"))
const someProcess = processIdFor(headNameFrom("main"), someId)

test("§8.1 a BlockAddress is exactly { block } or { ref }", () => {
  assert.deepEqual(decodeBlockAddress({ block: someId }, "$"), { block: someId })
  assert.deepEqual(decodeBlockAddress({ ref: "code/search" }, "$"), { ref: "code/search" })
  for (const bad of [{ head: "main" }, { block: someId, ref: "a" }, someId as string, {}]) {
    assert.throws(() => decodeBlockAddress(bad, "$"), (e: unknown) => isFault(e) && e.fault.code === "address_invalid")
  }
})

test("§8.4 the ref field holds the exact applied name and target; null clears", () => {
  assert.deepEqual(decodeRefRecord({ name: "code/search", block: someId }), { name: "code/search", block: someId })
  assert.deepEqual(decodeRefRecord({ name: "code/search", block: null }), { name: "code/search", block: null })
  for (const bad of [{ name: "code/search" }, { name: "x", block: "bare" }, { name: "x", block: someId, extra: 1 }]) {
    assert.throws(() => decodeRefRecord(bad), isFault)
  }
})

test("§9.1 binding semantics: null clears alone, value and address may stand together, empty is refused", () => {
  assert.deepEqual(decodeBindingRecord({ key: "prefix/task", value: null }), { key: "prefix/task", value: null })
  assert.deepEqual(decodeBindingRecord({ key: "tools/search", value: true, address: { block: someId } }), {
    key: "tools/search",
    value: true,
    address: { block: someId },
  })
  assert.deepEqual(decodeBindingRecord({ key: "a", value: "" }), { key: "a", value: "" })
  assert.deepEqual(decodeBindingRecord({ key: "a", value: {} }), { key: "a", value: {} })
  assert.deepEqual(decodeBindingRecord({ key: "a", address: { ref: "code/x" } }), { key: "a", address: { ref: "code/x" } })
  assert.throws(
    () => decodeBindingRecord({ key: "a", value: null, address: { block: someId } }),
    (e: unknown) => isFault(e) && e.fault.code === "binding_record_invalid",
  )
  assert.throws(() => decodeBindingRecord({ key: "a" }), (e: unknown) => isFault(e) && e.fault.code === "binding_record_invalid")
})

test("§9.1 a stored string value stays itself — the record codec never reparses JSON", () => {
  const stored = decodeBindingRecord({ key: "a", value: '{"looks":"like json"}' })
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
