import assert from "node:assert/strict"
import test from "node:test"
import { packFile, unpackFile } from "../adapters/computer/docker/docker-file-value.ts"
import type { FileValue } from "../world/files.ts"

test("Docker transfers binary trees as independent bounded snapshots", async () => {
  const bytes = Uint8Array.from([0, 255, 10, 128])
  const original: FileValue = { kind: "directory", entries: [{ name: "binary", value: { kind: "file", size: bytes.length, read: () => bytes } }] }
  const tree = unpackFile(await packFile(original))
  assert.equal(tree.kind, "directory")
  if (tree.kind !== "directory") return
  const file = tree.entries[0]!.value
  assert.equal(file.kind, "file")
  if (file.kind !== "file") return
  bytes.fill(0)
  const copy = await file.read()
  copy.fill(0)
  assert.deepEqual(await file.read(), Uint8Array.from([0, 255, 10, 128]))
})

test("Docker transfer refuses malformed trees and oversized files before reading bytes", async () => {
  await assert.rejects(async () => packFile({ kind: "file", size: 16 * 1024 * 1024 + 1, read: () => { assert.fail("oversized file must not be read") } }), /bounds/)
  await assert.rejects(async () => packFile({ kind: "file", size: 2, read: () => new Uint8Array(1) }), /changed/)
  assert.throws(() => unpackFile({ kind: "file", base64: "a===junk" }), /bytes/)
  const file = { kind: "file", base64: "" }
  for (const name of ["", ".", "..", "../escape", "a/b", "a\\b", "a\0b"]) assert.throws(() => unpackFile({ kind: "directory", entries: [{ name, value: file }] }), /name/)
  assert.throws(() => unpackFile({ kind: "directory", entries: [{ name: "a", value: file }, { name: "a", value: file }] }), /name/)
  let tree: unknown = file
  for (let depth = 0; depth < 66; depth++) tree = { kind: "directory", entries: [{ name: "deep", value: tree }] }
  assert.throws(() => unpackFile(tree), /bounds/)
  assert.throws(() => unpackFile({ kind: "directory", entries: Array.from({ length: 10_001 }, (_, i) => ({ name: String(i), value: file })) }), /bounds/)
})
