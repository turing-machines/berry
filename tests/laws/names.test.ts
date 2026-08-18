import { test } from "node:test"
import assert from "node:assert/strict"
import {
  mapKeyFrom,
  blockTypeFrom,
  decodeProcessId,
  headNameFrom,
  isCalleeHeadName,
  isSystoolName,
  mintedHeadName,
  processIdFor,
  processIdFrom,
  spawnNameFrom,
  toolNameFrom,
} from "../../core/names.ts"
import { CODEC } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"

test("§2.5 path names convert only through validating boundary constructors", () => {
  assert.equal(mapKeyFrom("code/search"), "code/search")
  assert.equal(headNameFrom("agents/researcher-1"), "agents/researcher-1")
  assert.equal(mapKeyFrom("notes/task"), "notes/task")
  for (const bad of ["", "/lead", "trail/", "a//b", "a b", "a:b"]) {
    assert.throws(() => mapKeyFrom(bad), (e: unknown) => isFault(e) && e.fault.code === "store_key_invalid")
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

test("§6.6 a spoken birth name never wears a minted namespace — call/ and run/ are the machine's", () => {
  // A child named into call/ would be a head the scheduler lawfully
  // never runs (§14.11's wake gate); a run/ claim would wear a minted
  // identity it was never issued. One constructor guards every door.
  for (const reserved of ["call/x", "run/x", "call/deep/path", "run/abc-2"]) {
    assert.throws(() => spawnNameFrom(reserved), (e: unknown) => isFault(e) && e.fault.code === "head_name_reserved")
  }
  assert.equal(spawnNameFrom("workers/video") as string, "workers/video")
  assert.equal(spawnNameFrom("caller") as string, "caller")
  // The predicate the wake gate reads agrees with the mint.
  const call = CODEC.blockId({ type: "message", payload: 3, provenance: { kind: "model", data: null }, parents: [] })
  assert.ok(isCalleeHeadName(mintedHeadName("call", call)))
  assert.ok(!isCalleeHeadName(mintedHeadName("run", call)))
  assert.ok(!isCalleeHeadName(headNameFrom("main")))
})
