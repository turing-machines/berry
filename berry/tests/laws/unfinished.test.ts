import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, mintedHeadName } from "../../core/names.ts"
import type { HeadName } from "../../core/names.ts"
import type { HeadState } from "../../core/head.ts"
import { decodeMessage } from "../../core/message.ts"
import { closeWithTerminals, resumesAtRestart, terminalFor, unfinishedCalls } from "../../machine/unfinished.ts"

const model = { kind: "model", data: null }
const machine = { kind: "machine", data: { op: "test" } }
const main = headNameFrom("main")
const cause = { code: "head_closed", detail: { head: main } }

class Graph {
  private readonly table = new Map<string, Block>()
  private readonly headTable = new Map<string, HeadState>()

  add(payload: JsonValue, parents: readonly BlockId[], provenance: JsonValue = machine): Block {
    const block = Block.create({ type: MESSAGE_TYPE, payload, provenance: provenance as never, parents })
    this.table.set(block.id, block)
    return block
  }

  head(name: HeadName, tip: BlockId): HeadState {
    const state: HeadState = { name, tip, epoch: 0, status: "open", inputQueue: [] }
    this.headTable.set(name, state)
    return state
  }

  read = (id: BlockId): Block | undefined => this.table.get(id)
  heads = (name: HeadName): HeadState | undefined => this.headTable.get(name)
}

const user = (text: string): JsonValue => ({ role: "user", parts: [{ kind: "text", text }] })
const assistant = (text: string): JsonValue => ({ role: "assistant", parts: [{ kind: "text", text }] })
const callPayload = (tool: string, input: JsonValue, targets: JsonValue): JsonValue => ({ role: "tool_call", tool, input, targets })

test("§14.15 the reader collects the batch's unsettled tail in emission order and stops at the pass output", () => {
  const g = new Graph()
  const root = g.add(user("id"), [])
  const older = g.add(callPayload("sys_bind", { key: "memory/old", value: 1 }, {}), [root.id], model)
  const olderResult = g.add({ role: "tool_result", call: older.id, status: "ok", binding: { key: "memory/old", value: 1 } }, [older.id])
  const out = g.add(assistant("next pass"), [olderResult.id], model)
  const call1 = g.add(callPayload("sys_bind", { key: "memory/a", value: 1 }, {}), [out.id], model)
  const call2 = g.add(callPayload("sys_bind", { key: "memory/b", value: 2 }, {}), [call1.id], model)
  const r1 = g.add({ role: "tool_result", call: call1.id, status: "ok", binding: { key: "memory/a", value: 1 } }, [call2.id, call1.id])

  assert.deepEqual(unfinishedCalls(g.read, r1.id).map((b) => b.id), [call2.id])
  assert.deepEqual(unfinishedCalls(g.read, call2.id).map((b) => b.id), [call1.id, call2.id])
  assert.deepEqual(unfinishedCalls(g.read, out.id), []) // the pass output ends the walk; older batches are settled by induction
})

test("§6.7 close is one commit: terminal results chain from the tip, the status closes, the call stays exposed", () => {
  const g = new Graph()
  const root = g.add(user("id"), [])
  const inert = g.add(
    { role: "tool_call", tool: "nope", input: {}, targets: null, fault: { code: "tool_ungranted", detail: { tool: "nope" } } },
    [root.id],
    model,
  )
  const internal = g.add(callPayload("sys_bind", { key: "memory/a", value: 1 }, {}), [inert.id], model)
  const state = g.head(main, internal.id)

  const closure = closeWithTerminals(g.read, g.heads, state, cause)
  assert.equal(closure.blocks.length, 2)
  const [first, second] = closure.blocks
  assert.ok(first !== undefined && second !== undefined)
  const m1 = decodeMessage(first.payload)
  assert.ok(m1.role === "tool_result" && m1.status === "fault" && m1.call === inert.id)
  assert.equal(m1.status === "fault" ? m1.fault.code : "", "tool_ungranted") // §14.6: the recorded fault, forever
  const m2 = decodeMessage(second.payload)
  assert.ok(m2.role === "tool_result" && m2.status === "cancelled" && m2.call === internal.id)
  assert.deepEqual(first.parents, [internal.id, inert.id]) // chained from tip, invoking call exposed (§4.7)
  assert.deepEqual(second.parents, [first.id, internal.id])
  const change = closure.changes[0]
  assert.ok(change !== undefined)
  assert.equal(change.status, "closed")
  assert.equal(change.tip, second.id) // the tip advances through the terminals
  assert.equal(change.dequeued, 0) // queued inputs stay readable, never processed
})

test("§14.12 an unfinished Model-callee call cancels and its callee closes recursively in the same closure", () => {
  const g = new Graph()
  const branchProv = { kind: "machine", data: { op: "branch" } }
  const root = g.add(user("id"), [])
  const prompt = g.add({ role: "system", parts: [{ kind: "text", text: "You echo." }] }, [])
  const call = g.add(callPayload("echo", { word: "hi" }, { implementation: prompt.id }), [root.id], model)
  const state = g.head(main, call.id)
  const setupCall = g.add(callPayload("sys_bind", { key: "prefix/entry", address: { block: prompt.id } }, { address: prompt.id }), [call.id], branchProv)
  const setupResult = g.add(
    { role: "tool_result", call: setupCall.id, status: "ok", binding: { key: "prefix/entry", address: { block: prompt.id } } },
    [setupCall.id, prompt.id],
    branchProv,
  )
  const calleeCall = g.add(callPayload("sys_spawn", { address: prompt.id }, { address: prompt.id }), [setupResult.id], model)
  const callee = g.head(mintedHeadName("call", call.id), calleeCall.id)

  const closure = closeWithTerminals(g.read, g.heads, state, cause)
  const caller = decodeMessage((closure.blocks[0] as Block).payload)
  assert.ok(caller.role === "tool_result" && caller.status === "cancelled")
  // the callee's own unfinished sys_spawn terminalizes indeterminate inside its nested closure
  const nested = closure.blocks.find((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" && m.call === calleeCall.id
  })
  assert.ok(nested !== undefined)
  const nestedMessage = decodeMessage(nested.payload)
  assert.ok(nestedMessage.role === "tool_result" && nestedMessage.status === "indeterminate")
  const calleeClose = closure.changes.find((c) => c.name === callee.name)
  assert.ok(calleeClose !== undefined && calleeClose.status === "closed")
  assert.equal(calleeClose.tip, nested.id)
})

test("§11.13 the terminal table: a Computer-routed user call and a boundary systool settle indeterminate", () => {
  const g = new Graph()
  const root = g.add(user("id"), [])
  const program = g.add({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] }, [])
  const computerCall = g.add(callPayload("run", {}, { implementation: program.id }), [root.id], model)
  const execCall = g.add(callPayload("sys_spawn", { address: program.id }, { address: program.id }), [computerCall.id], model)

  const t1 = terminalFor(g.read, g.heads, computerCall, cause)
  assert.ok(isJsonObject(t1.payload) && t1.payload["status"] === "indeterminate")
  const t2 = terminalFor(g.read, g.heads, execCall, cause)
  assert.ok(isJsonObject(t2.payload) && t2.payload["status"] === "indeterminate")
})

test("§14.15c only an internal systool resumes at restart", () => {
  const g = new Graph()
  const prompt = g.add({ role: "system", parts: [{ kind: "text", text: "You echo." }] }, [])
  const admitted = (tool: string, targets: JsonValue): ReturnType<typeof decodeMessage> =>
    decodeMessage(callPayload(tool, {}, targets))
  const toolCall = (m: ReturnType<typeof decodeMessage>) => {
    assert.ok(m.role === "tool_call")
    return m
  }
  assert.equal(resumesAtRestart(toolCall(admitted("sys_bind", {}))), true)
  assert.equal(resumesAtRestart(toolCall(admitted("sys_send", { address: prompt.id }))), true)
  assert.equal(resumesAtRestart(toolCall(admitted("sys_spawn", { address: prompt.id }))), false) // §14.15d
  assert.equal(resumesAtRestart(toolCall(admitted("echo", { implementation: prompt.id }))), false) // §11.13/§14.12
  const inert = decodeMessage({
    role: "tool_call",
    tool: "nope",
    input: {},
    targets: null,
    fault: { code: "tool_ungranted", detail: {} },
  })
  assert.equal(resumesAtRestart(toolCall(inert)), false) // §14.6
})
