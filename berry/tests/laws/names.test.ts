import { test } from "node:test"
import assert from "node:assert/strict"
import {
  storeKeyFrom,
  blockTypeFrom,
  decodeProcessId,
  headNameFrom,
  isSystoolName,
  processIdFor,
  processIdFrom,
  toolNameFrom,
} from "../../core/names.ts"
import { CODEC } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"

test("§2.5 path names convert only through validating boundary constructors", () => {
  assert.equal(storeKeyFrom("code/search"), "code/search")
  assert.equal(headNameFrom("agents/researcher-1"), "agents/researcher-1")
  assert.equal(storeKeyFrom("prefix/task"), "prefix/task")
  for (const bad of ["", "/lead", "trail/", "a//b", "a b", "a:b"]) {
    assert.throws(() => storeKeyFrom(bad), (e: unknown) => isFault(e) && e.fault.code === "store_key_invalid")
  }
})

test("§14.1 tool names are flat and the sys_ namespace is recognizable", () => {
  assert.equal(toolNameFrom("sys_load"), "sys_load")
  assert.equal(toolNameFrom("search"), "search")
  assert.ok(isSystoolName(toolNameFrom("sys_load")))
  assert.ok(!isSystoolName(toolNameFrom("search")))
  for (const bad of ["", "Search", "1tool", "a/b"]) {
    assert.throws(() => toolNameFrom(bad), (e: unknown) => isFault(e) && e.fault.code === "tool_name_invalid")
  }
  assert.throws(() => blockTypeFrom("Message"), (e: unknown) => isFault(e) && e.fault.code === "block_type_invalid")
})

test("§11.1 ProcessId encodes head and launch call, decodable without a store scan", () => {
  const call = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "model", data: null }, parents: [] })
  const head = headNameFrom("agents/worker")
  const id = processIdFor(head, call)
  assert.deepEqual(decodeProcessId(id), { head, call })
  assert.equal(processIdFrom(id as string), id)
})

test("§11.1 branches sharing the launch call still mint distinct ProcessIds", () => {
  const call = CODEC.blockId({ type: "message", payload: 1, provenance: { kind: "model", data: null }, parents: [] })
  const a = processIdFor(headNameFrom("main"), call)
  const b = processIdFor(headNameFrom("branch"), call)
  assert.notEqual(a, b)
})

test("§11.1 ProcessId parsing is strict", () => {
  for (const bad of ["", "p1:head", "p2:head:sha256:" + "a".repeat(64), "p1::sha256:" + "a".repeat(64), "p1:head:sha256:xyz"]) {
    assert.throws(() => processIdFrom(bad), (e: unknown) => isFault(e) && e.fault.code === "process_id_invalid")
  }
})
