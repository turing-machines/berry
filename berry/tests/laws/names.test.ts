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

test("§11.1 ProcessId parsing is strict, and the tag is a domain word that cannot read as a counter", () => {
  // `p1:` read as an ordinal on a live line — two different daemons both
  // printed `p1:…` and the model concluded "processes dedup"; the tag is
  // a word now, and the ordinal-looking shape is dead.
  for (const bad of ["", "proc:head", "p1:head:sha256:" + "a".repeat(64), "proc::sha256:" + "a".repeat(64), "proc:head:sha256:xyz"]) {
    assert.throws(() => processIdFrom(bad), (e: unknown) => isFault(e) && e.fault.code === "process_id_invalid")
  }
  const minted = processIdFor(headNameFrom("main"), CODEC.blockId({ type: "message", payload: 2, provenance: { kind: "model", data: null }, parents: [] })) as string
  assert.ok(minted.startsWith("proc:"), "the tag is a word")
  assert.ok(!/^p\d/.test(minted), "no leading letter-digit pair to misread as process #N")
})
