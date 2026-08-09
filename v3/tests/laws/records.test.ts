import { test } from "node:test"
import assert from "node:assert/strict"
import { isFault } from "../../core/fault.ts"
import { blockIdFor } from "../../core/codec.ts"
import { decodeMessage, messageReferencedBlocks, type AdmittedToolCall, type OkResult } from "../../core/message.ts"
import { decodeBlobPayload } from "../../core/blob.ts"
import { encodeProcessId, decodeProcessId, decodeProcessPayload } from "../../core/process.ts"
import { headNameFrom, refNameFrom, toolNameFrom, isSystoolName } from "../../core/names.ts"
import { decodeBlockAddress, readBlockAddress } from "../../core/address.ts"
import { readRefInput, validateRefApplication } from "../../core/ref.ts"
import { readBindInput } from "../../core/binding.ts"

const someId = () =>
  blockIdFor({ type: "message", payload: { role: "user", parts: [] }, provenance: { kind: "t", data: null }, parents: [] })

test("message roles decode canonically and refuse near-miss shapes with teaching detail", () => {
  const content = decodeMessage({ role: "user", parts: [{ kind: "text", text: "hi" }] })
  assert.equal(content.role, "user")
  assert.throws(
    () => decodeMessage({ role: "user", parts: [{ kind: "text", text: "hi" }], extra: 1 }),
    (e: unknown) => isFault(e) && e.fault.code === "message_invalid",
  )
  assert.throws(
    () => decodeMessage({ role: "tool", parts: [] }),
    (e: unknown) => isFault(e) && e.fault.code === "message_invalid",
  )
})

test("a rejected call stores targets: null with its exact admission fault", () => {
  const rejected = decodeMessage({
    role: "tool_call",
    tool: "sys_read",
    input: {},
    targets: null,
    fault: { code: "block_address_invalid" },
  })
  assert.equal(rejected.role, "tool_call")
  if (rejected.role === "tool_call") {
    assert.equal(rejected.targets, null)
  }
})

test("ok results carry the extension opaquely; non-success results admit no state postcondition", () => {
  const call = someId()
  const ok = decodeMessage({ role: "tool_result", call, status: "ok", ref: { name: "a", block: null } })
  assert.equal(ok.role, "tool_result")
  if (ok.role === "tool_result" && ok.status === "ok") {
    assert.deepEqual(Object.keys(ok.extension), ["ref"])
  }
  assert.throws(
    () => decodeMessage({ role: "tool_result", call, status: "fault", fault: { code: "x" }, ref: { name: "a", block: null } }),
    (e: unknown) => isFault(e) && e.fault.code === "message_invalid",
  )
})

test("message codec exposes typed BlockIds in codec order for parent construction", () => {
  const a = someId()
  const refs = messageReferencedBlocks(
    decodeMessage({ role: "assistant", parts: [{ kind: "block", block: a }, { kind: "text", text: "x" }] }),
  )
  assert.deepEqual(refs, [a])
  const call = decodeMessage({ role: "tool_call", tool: "sys_read", input: {}, targets: { at: a } })
  assert.deepEqual(messageReferencedBlocks(call), [a])
})

test("blob payload is exact and size is a non-negative safe integer", () => {
  const blob = `sha256:${"b".repeat(64)}`
  const record = decodeBlobPayload({ blob, mediaType: "image/png", size: 12 })
  assert.equal(record.mediaType, "image/png")
  assert.throws(() => decodeBlobPayload({ blob, mediaType: "image/png", size: -1 }), (e: unknown) => isFault(e))
  assert.throws(() => decodeBlobPayload({ blob, mediaType: "png", size: 1 }), (e: unknown) => isFault(e))
})

test("ProcessId encodes the launching Head and call, and decodes without a store scan", () => {
  const head = headNameFrom("run/abc")
  const call = someId()
  const id = encodeProcessId(head, call)
  const decoded = decodeProcessId(id)
  assert.equal(decoded.head, head)
  assert.equal(decoded.call, call)
  assert.throws(() => decodeProcessId("process:v1:bad"), (e: unknown) => isFault(e) && e.fault.code === "process_id_invalid")
})

test("process payloads decode stdout, exit and lost exactly", () => {
  const id = encodeProcessId(headNameFrom("run/x"), someId())
  const out = decodeProcessPayload({ process: id, event: "stdout", part: { kind: "text", text: "hi" } })
  assert.equal(out.event, "stdout")
  const exit = decodeProcessPayload({ process: id, event: "exit", code: 0, signal: null })
  assert.equal(exit.event, "exit")
  assert.throws(
    () => decodeProcessPayload({ process: id, event: "exit", code: 0, signal: null, extra: 1 }),
    (e: unknown) => isFault(e),
  )
})

test("identity constructors validate and the sys_ namespace is reserved", () => {
  assert.throws(() => refNameFrom("/leading"), (e: unknown) => isFault(e))
  assert.throws(() => toolNameFrom("Search"), (e: unknown) => isFault(e))
  assert.ok(isSystoolName(toolNameFrom("sys_read")))
  assert.ok(!isSystoolName(toolNameFrom("read_file")))
})

test("a head name is never a BlockAddress; charitable readings are the enumerated ones only", () => {
  const id = someId()
  assert.deepEqual(decodeBlockAddress({ block: id }), { block: id })
  assert.throws(() => decodeBlockAddress({ head: "main" } as never), (e: unknown) => isFault(e))

  const husk = readBlockAddress({ at: { ref: "code/search" } })
  assert.deepEqual(husk.value, { ref: "code/search" })
  assert.equal(husk.readings.length, 1)

  const bare = readBlockAddress(id.slice("sha256:".length))
  assert.deepEqual(bare.value, { block: id })
  assert.ok(bare.readings.some((r) => r.includes("restored")))

  assert.throws(() => readBlockAddress("main"), (e: unknown) => isFault(e) && e.fault.code === "block_address_invalid")
})

test("sys_ref application validates the exact pair against the call pins", () => {
  const target = someId()
  const call: AdmittedToolCall = {
    role: "tool_call",
    tool: toolNameFrom("sys_ref"),
    input: { name: "code/search", at: { block: target } },
    targets: { at: target },
  }
  const good: OkResult = {
    role: "tool_result",
    call: someId(),
    status: "ok",
    extension: { ref: { name: "code/search", block: target } },
  }
  const record = validateRefApplication(call, good)
  assert.equal(record.block, target)

  const mismatched: OkResult = {
    ...good,
    extension: { ref: { name: "code/search", block: `sha256:${"c".repeat(64)}` } },
  }
  assert.throws(() => validateRefApplication(call, mismatched), (e: unknown) => isFault(e) && e.fault.code === "apply_ref_invalid")
})

test("sys_ref input reads charitably: husked and bare-digest addresses normalize", () => {
  const id = someId()
  const read = readRefInput({ name: "prompt/researcher", at: { at: { block: id } } })
  assert.deepEqual(read.value.at, { block: id })
  assert.ok(read.readings.length > 0)
  const clear = readRefInput({ name: "prompt/researcher", at: null })
  assert.equal(clear.value.at, null)
})

test("sys_bind direct semantics: null clears, at beside null refuses, neither refuses, strings stay strings", () => {
  const clear = readBindInput({ key: "task/current", value: null })
  assert.equal(clear.value.value, null)
  assert.throws(
    () => readBindInput({ key: "task/current", value: null, at: { ref: "x" } }),
    (e: unknown) => isFault(e) && e.fault.code === "sys_bind_input_invalid",
  )
  assert.throws(() => readBindInput({ key: "task/current" }), (e: unknown) => isFault(e))
  const str = readBindInput({ key: "task/current", value: '{"not":"reparsed"}' })
  assert.equal(typeof str.value.value, "string")
  const empty = readBindInput({ key: "task/current", value: "" })
  assert.equal(empty.value.value, "")
  const emptyObj = readBindInput({ key: "task/current", value: {} })
  assert.deepEqual(emptyObj.value.value, {})
})

test("reserved keys lift a value-embedded address to at; the prose is not stored", () => {
  const id = someId()
  const lifted = readBindInput({ key: "prefix/task", value: { at: { block: id }, note: "use this" } })
  assert.deepEqual(lifted.value.at, { block: id })
  assert.equal(lifted.value.value, undefined)
  assert.ok(lifted.readings.some((r) => r.includes("lifted")))

  const inert = readBindInput({ key: "notes/task", value: { at: { block: id } } })
  assert.deepEqual(inert.value.value, { at: { block: id } })
  assert.equal(inert.value.at, undefined)
})

test("tools/* descriptor name equal to the key-derived ToolName drops; a differing name refuses", () => {
  const dropped = readBindInput({ key: "tools/search", value: { name: "search", description: "d", input: {} } })
  assert.deepEqual(dropped.value.value, { description: "d", input: {} })
  assert.throws(
    () => readBindInput({ key: "tools/search", value: { name: "other", description: "d" } }),
    (e: unknown) => isFault(e) && e.fault.code === "sys_bind_input_invalid",
  )
})
