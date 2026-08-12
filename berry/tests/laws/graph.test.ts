import { test } from "node:test"
import assert from "node:assert/strict"
import { checkExposedParents, exposedBlockIds } from "../../core/graph.ts"
import { MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import { CODEC } from "../../core/codec.ts"
import { blockTypeFrom, headNameFrom, processIdFor } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"

const provenance = { kind: "machine", data: null }
const idA = CODEC.blockId({ type: "message", payload: "a", provenance, parents: [] })
const idB = CODEC.blockId({ type: "message", payload: "b", provenance, parents: [] })
const someProcess = processIdFor(headNameFrom("main"), idA)

test("§4.7 message parts, call targets and result pins expose their BlockIds", () => {
  assert.deepEqual(exposedBlockIds(MESSAGE_TYPE, { role: "user", parts: [{ kind: "block", block: idA }] }), [idA])
  assert.deepEqual(
    exposedBlockIds(MESSAGE_TYPE, { role: "tool_call", tool: "sys_load", input: {}, targets: { block: idA, entry: idB } }),
    [idA, idB],
  )
  assert.deepEqual(
    exposedBlockIds(MESSAGE_TYPE, { role: "tool_result", call: idA, status: "ok", store: { key: "notes/x", block: idB } }),
    [idA, idB],
  )
  assert.deepEqual(
    exposedBlockIds(MESSAGE_TYPE, {
      role: "tool_result",
      call: idA,
      status: "fault",
      fault: { code: "x" },
      parts: [{ kind: "block", block: idB }],
    }),
    [idA, idB],
  )
})

test("§4.7 a store record's block exposes; a foreign extension field exposes nothing", () => {
  const foreign = exposedBlockIds(MESSAGE_TYPE, {
    role: "tool_result",
    call: idA,
    status: "ok",
    claimed: { key: "prefix/task", block: idB },
  })
  assert.deepEqual(foreign, [idA])
  const viaBlock = exposedBlockIds(MESSAGE_TYPE, {
    role: "tool_result",
    call: idA,
    status: "ok",
    store: { key: "prefix/task", block: idB },
  })
  assert.deepEqual(viaBlock, [idA, idB])
})

test("§4.7 process output parts expose; blob descriptors and unknown types are inert", () => {
  assert.deepEqual(
    exposedBlockIds(PROCESS_TYPE, { process: someProcess, event: "stdout", part: { kind: "block", block: idB } }),
    [idB],
  )
  assert.deepEqual(exposedBlockIds(blockTypeFrom("custom"), { anything: [idA] }), [])
})

test("§4.7/§11.13 a revival's program pin exposes — self-sufficiency is a graph fact, never an ancestry accident", () => {
  // The pin once rode as a plain string: a revival's closure carried its
  // program only transitively through the anchor chain, the one pin in
  // the machine without a LOCAL reachability guarantee.
  assert.deepEqual(
    exposedBlockIds(PROCESS_TYPE, { process: someProcess, event: "revived", program: idB, args: ["--serve"] }),
    [idB],
  )
  assert.throws(
    () => checkExposedParents(PROCESS_TYPE, { process: someProcess, event: "revived", program: idB, args: [] }, [idA]),
    (e: unknown) => isFault(e) && e.fault.code === "graph_parent_missing",
  )
})

test("§4.7 every exposed ID must be a direct parent", () => {
  const payload = { role: "user", parts: [{ kind: "block", block: idA }] }
  checkExposedParents(MESSAGE_TYPE, payload, [idA, idB])
  assert.throws(
    () => checkExposedParents(MESSAGE_TYPE, payload, [idB]),
    (e: unknown) => isFault(e) && e.fault.code === "graph_parent_missing",
  )
})
