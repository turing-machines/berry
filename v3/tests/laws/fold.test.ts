import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import type { BlockId } from "../../core/codec.ts"
import { foldBindingView } from "../../core/binding-view.ts"
import { bindingKeyFrom } from "../../core/names.ts"
import { TestStore, assistantText, userText } from "../helpers/blocks.ts"

const bindPair = (
  store: TestStore,
  tip: BlockId,
  key: string,
  body: Readonly<{ value?: JsonValue; at?: JsonValue; pin?: BlockId }>,
): BlockId => {
  const input: { [k: string]: JsonValue } = { key }
  if ("value" in body && body.value !== undefined) input["value"] = body.value
  if (body.at !== undefined) input["at"] = body.at
  const targets: { [k: string]: JsonValue } = body.pin !== undefined ? { at: body.pin } : {}
  const call = store.message({ role: "tool_call", tool: "sys_bind", input, targets }, tip)
  const binding: { [k: string]: JsonValue } = { key }
  if ("value" in body && body.value !== undefined) binding["value"] = body.value
  if (body.at !== undefined) binding["at"] = body.at
  const result = store.message({ role: "tool_result", call: call.id, status: "ok", binding }, call.id)
  return result.id
}

test("later binding results shadow earlier ones; null removes a key", async () => {
  const store = new TestStore()
  const root = store.message(userText("root"))
  let tip = bindPair(store, root.id, "task/current", { value: "one" })
  tip = bindPair(store, tip, "task/current", { value: "two" })
  tip = bindPair(store, tip, "other/key", { value: 5 })
  tip = bindPair(store, tip, "other/key", { value: null })

  const view = await foldBindingView(store.get, tip)
  assert.equal(view.get(bindingKeyFrom("task/current"))?.value, "two")
  assert.equal(view.has(bindingKeyFrom("other/key")), false)
})

test("a field named binding on a non-sys_bind result is inert", async () => {
  const store = new TestStore()
  const root = store.message(userText("root"))
  const call = store.message(
    { role: "tool_call", tool: "other_tool", input: { key: "task/current", value: "x" }, targets: {} },
    root.id,
  )
  const result = store.message(
    { role: "tool_result", call: call.id, status: "ok", binding: { key: "task/current", value: "x" } },
    call.id,
  )
  const view = await foldBindingView(store.get, result.id)
  assert.equal(view.size, 0)
})

test("merge parents never import bindings: a result whose call is off-path stays inert", async () => {
  const store = new TestStore()
  const root = store.message(userText("root"))

  // A sys_bind pair on a side trajectory.
  const sideRoot = store.message(userText("side"))
  const sideTip = bindPair(store, sideRoot.id, "task/side", { value: "imported" })

  // The main trajectory merges the side tip as an additional parent, and even
  // carries a result block whose call lives only on the side trajectory.
  const merge = store.message(assistantText("merged"), root.id, [sideTip])
  const view = await foldBindingView(store.get, merge.id)
  assert.equal(view.size, 0)
})

test("a fault result changes no BindingView", async () => {
  const store = new TestStore()
  const root = store.message(userText("root"))
  const call = store.message(
    { role: "tool_call", tool: "sys_bind", input: { key: "task/current", value: "x" }, targets: {} },
    root.id,
  )
  const result = store.message(
    { role: "tool_result", call: call.id, status: "fault", fault: { code: "denied" } },
    call.id,
  )
  const view = await foldBindingView(store.get, result.id)
  assert.equal(view.size, 0)
})
