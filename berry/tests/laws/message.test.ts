import { test } from "node:test"
import assert from "node:assert/strict"
import { decodeMessage, decodeMessagePart } from "../../core/message.ts"
import { CODEC } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"

const someId = CODEC.blockId({ type: "message", payload: null, provenance: { kind: "machine", data: null }, parents: [] })

test("§3.3 the five roles are stored canon; a sixth is refused", () => {
  for (const role of ["system", "user", "assistant"]) {
    assert.deepEqual(decodeMessage({ role, parts: [] }), { role, parts: [] })
  }
  assert.equal(decodeMessage({ role: "tool_call", tool: "search", input: {}, targets: {} }).role, "tool_call")
  assert.equal(decodeMessage({ role: "tool_result", call: someId, status: "ok" }).role, "tool_result")
  assert.throws(() => decodeMessage({ role: "developer", parts: [] }), (e: unknown) => isFault(e) && e.fault.code === "message_role_invalid")
})

test("§3.5 a part is inline text, inline JSON, or one pinned block reference — nothing else", () => {
  assert.deepEqual(decodeMessagePart({ kind: "text", text: "hi" }, "$"), { kind: "text", text: "hi" })
  assert.deepEqual(decodeMessagePart({ kind: "json", value: null }, "$"), { kind: "json", value: null })
  assert.deepEqual(decodeMessagePart({ kind: "block", block: someId }, "$"), { kind: "block", block: someId })
  for (const bad of [
    { kind: "block", ref: "code/search" },
    { kind: "block", block: "code/search" },
    { kind: "text", text: "hi", extra: 1 },
    { kind: "image", block: someId },
  ]) {
    assert.throws(() => decodeMessagePart(bad, "$"), isFault)
  }
})

test("§14.6 an inadmissible call is unrepresentable without its recorded fault", () => {
  const admitted = decodeMessage({ role: "tool_call", tool: "sys_read", input: {}, targets: { address: someId } })
  assert.equal(admitted.role === "tool_call" && admitted.targets !== null && admitted.targets["address"], someId)
  const inert = decodeMessage({ role: "tool_call", tool: "sys_read", input: {}, targets: null, fault: { code: "address_invalid" } })
  assert.ok(inert.role === "tool_call" && inert.targets === null && inert.fault.code === "address_invalid")
  assert.throws(
    () => decodeMessage({ role: "tool_call", tool: "sys_read", input: {}, targets: null }),
    (e: unknown) => isFault(e) && e.fault.code === "tool_call_invalid",
  )
})

test("§14.6 the inert variant keeps the observed name verbatim; the admitted variant demands the canon", () => {
  const inert = decodeMessage({
    role: "tool_call",
    tool: "Sys_Read!!",
    input: {},
    targets: null,
    fault: { code: "tool_name_invalid" },
  })
  assert.ok(inert.role === "tool_call" && inert.targets === null && inert.tool === "Sys_Read!!")
  assert.throws(
    () => decodeMessage({ role: "tool_call", tool: "Sys_Read", input: {}, targets: {} }),
    (e: unknown) => isFault(e) && e.fault.code === "tool_name_invalid",
  )
  assert.throws(
    () => decodeMessage({ role: "tool_call", tool: "un\u0007scrubbed", input: {}, targets: null, fault: { code: "x" } }),
    (e: unknown) => isFault(e) && e.fault.code === "tool_call_invalid",
  )
})

test("§14.9 core validates the result header; extension fields ride for Machine", () => {
  const ok = decodeMessage({ role: "tool_result", call: someId, status: "ok", ref: { name: "a", block: null } })
  assert.ok(ok.role === "tool_result" && ok.status === "ok")
  assert.deepEqual(ok.extension, { ref: { name: "a", block: null } })
  assert.throws(
    () => decodeMessage({ role: "tool_result", call: someId, status: "ok", fault: { code: "x" } }),
    (e: unknown) => isFault(e) && e.fault.code === "tool_result_invalid",
  )
})

test("§14.9 non-success carries a structured fault; unknown status is refused", () => {
  const failed = decodeMessage({ role: "tool_result", call: someId, status: "cancelled", fault: { code: "interrupted" } })
  assert.ok(failed.role === "tool_result" && failed.status === "cancelled" && failed.fault.code === "interrupted")
  assert.throws(
    () => decodeMessage({ role: "tool_result", call: someId, status: "cancelled" }),
    (e: unknown) => isFault(e) && e.fault.code === "tool_result_invalid",
  )
  assert.throws(
    () => decodeMessage({ role: "tool_result", call: someId, status: "done", extra: 1 }),
    (e: unknown) => isFault(e) && e.fault.code === "tool_result_invalid",
  )
})
